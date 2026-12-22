//! The one API client of the hub: CLI, MCP and the window all call it.
//! Local hosts use the unix socket; remote hosts use HTTPS pinned to a certificate fingerprint.
//! Errors carry a kind only, never the token or reqwest's error text (it holds the URL).
use crate::hosts::{self, Host};
use crate::store::Store;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, Error as TlsError, SignatureScheme};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug)]
pub enum ClientErr {
    /// Local lydrad is not running.
    Down,
    /// The remote certificate does not match the pinned fingerprint.
    Pin,
    /// HTTP status and the `error` kind of the body.
    Status(u16, String),
    /// A network failure kind (`timeout`, `connect`, `body`, `request`).
    Net(String),
    /// The call was refused before any request: a bad name, id or job spec.
    Invalid(&'static str),
}

impl fmt::Display for ClientErr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ClientErr::Down => write!(f, "lydrad is not running (start the Lydra app, or check the Docker container)"),
            ClientErr::Pin => write!(f, "the host's certificate fingerprint changed. If you replaced the host or its cert, run `lydra host remove NAME` and add it again; otherwise do not trust it"),
            ClientErr::Status(401, _) => write!(f, "the token was refused"),
            ClientErr::Status(403, _) => write!(f, "owner only: do this in the Lydra window"),
            ClientErr::Status(404, k) if k == "no-such-job" => write!(f, "no such job"),
            ClientErr::Status(409, k) if k == "not-enabled" => {
                write!(f, "the job is pending approval or disabled: approve it in the Lydra window")
            }
            ClientErr::Status(400, k) if k == "job-source-needs-job-token" => {
                write!(f, "a job. source needs the job's own token: run this inside the job, or pick another --source")
            }
            ClientErr::Status(c, k) => write!(f, "{c} {k}"),
            ClientErr::Net(k) => write!(f, "network error: {k}"),
            ClientErr::Invalid(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for ClientErr {}

/// Accepts the end-entity cert when its SHA-256 equals `expected` (hostname and chain are not
/// checked: the pin is the trust). With `expected` unset it accepts any cert and records it.
#[derive(Debug)]
struct Pin {
    expected: Option<String>,
    seen: Mutex<Option<String>>,
    miss: Arc<AtomicBool>,
    algs: rustls::crypto::WebPkiSupportedAlgorithms,
}

pub fn normalise(fp: &str) -> String {
    fp.replace(':', "").to_ascii_uppercase()
}

impl ServerCertVerifier for Pin {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, TlsError> {
        let fp = crate::tls::fingerprint_of(end_entity.as_ref());
        *self.seen.lock().unwrap() = Some(fp.clone());
        match &self.expected {
            Some(e) if normalise(e) != normalise(&fp) => {
                self.miss.store(true, Ordering::SeqCst);
                Err(TlsError::General("fingerprint mismatch".into()))
            }
            _ => Ok(ServerCertVerified::assertion()),
        }
    }
    fn verify_tls12_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, TlsError> {
        rustls::crypto::verify_tls12_signature(m, c, d, &self.algs)
    }
    fn verify_tls13_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, TlsError> {
        rustls::crypto::verify_tls13_signature(m, c, d, &self.algs)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algs.supported_schemes()
    }
}

fn pinned_http(expected: Option<String>) -> Result<(reqwest::Client, Arc<Pin>), ClientErr> {
    crate::tls::init();
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let pin = Arc::new(Pin {
        expected,
        seen: Mutex::new(None),
        miss: Arc::new(AtomicBool::new(false)),
        algs: provider.signature_verification_algorithms,
    });
    let cfg = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|_| ClientErr::Net("tls".into()))?
        .dangerous()
        .with_custom_certificate_verifier(pin.clone())
        .with_no_client_auth();
    // https_only: a hand-edited hosts.json with http:// must not send the token in clear.
    let http = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .https_only(true)
        // Machines sit on the LAN or a VPN. reqwest takes the macOS system proxy but not its exceptions list, so the proxy got LAN addresses.
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .tls_backend_preconfigured(cfg)
        .build()
        .map_err(|_| ClientErr::Net("client".into()))?;
    Ok((http, pin))
}

pub struct Client {
    http: reqwest::Client,
    base: String,
    token: String,
    local: bool,
    pin: Option<Arc<Pin>>,
    /// Caller context headers (`Lydra-Session` and the rest). Only claims: the hub takes the app from the token.
    ctx: Vec<(&'static str, String)>,
}

/// Which local token file a client presents.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Who {
    Owner,
    /// The legacy `agent.token`.
    Legacy,
    /// `agents/<slug>.token`.
    App(String),
    /// A Lydra job run: the per-run token from `LYDRA_JOB_TOKEN` (never printed or logged).
    Job(String),
}

/// What the caller reports about itself (Added by). Each part is a claim.
#[derive(Debug, Clone, Default)]
pub struct Context {
    pub session: Option<String>,
    pub entrypoint: Option<String>,
    pub cwd: Option<String>,
    pub model: Option<String>,
    pub client: Option<String>,
}

impl Context {
    /// From this process: only `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_ENTRYPOINT`, the cwd and
    /// the model claim. Never any other variable (ADR 0002).
    pub fn from_env(model: Option<String>) -> Context {
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
        Context {
            session: var("CLAUDE_CODE_SESSION_ID"),
            entrypoint: var("CLAUDE_CODE_ENTRYPOINT"),
            cwd: std::env::current_dir().ok().and_then(|p| p.to_str().map(String::from)),
            model: model.or_else(|| var("LYDRA_MODEL")),
            client: None,
        }
    }

    fn headers(&self) -> Vec<(&'static str, String)> {
        [
            ("lydra-session", &self.session),
            ("lydra-entrypoint", &self.entrypoint),
            ("lydra-cwd", &self.cwd),
            ("lydra-model", &self.model),
            ("lydra-client", &self.client),
        ]
        .into_iter()
        .filter_map(|(k, v)| Some((k, v.clone()?)))
        .filter(|(_, v)| !v.is_empty() && !v.chars().any(char::is_control))
        .collect()
    }
}

fn read_token(p: &std::path::Path) -> Result<String, ClientErr> {
    match std::fs::read_to_string(p) {
        Ok(t) => Ok(t.trim().to_string()),
        // No token file means lydrad never started on this store.
        Err(_) => Err(ClientErr::Down),
    }
}

fn kind_of(e: reqwest::Error) -> &'static str {
    let e = e.without_url();
    if e.is_timeout() {
        "timeout"
    } else if e.is_connect() {
        "connect"
    } else if e.is_body() || e.is_decode() {
        "body"
    } else {
        "request"
    }
}

impl Client {
    pub fn local(store: &Store, who: &Who) -> Result<Client, ClientErr> {
        let token = match who {
            Who::Job(t) => t.clone(),
            Who::Owner => read_token(&store.owner_token())?,
            // A missing agent.token is "no identity", not "lydrad is down": the socket may be fine.
            Who::Legacy => std::fs::read_to_string(store.agent_token())
                .map(|t| t.trim().to_string())
                .map_err(|_| ClientErr::Invalid("no Lydra identity: run it as a Lydra job, or pass --app <app>"))?,
            // A named app never falls back to another token.
            Who::App(slug) => std::fs::read_to_string(store.app_token(slug))
                .map(|t| t.trim().to_string())
                .map_err(|_| ClientErr::Invalid("no token for this agent app: add it in Lydra, Settings, Agent apps"))?,
        };
        crate::tls::init();
        let http = reqwest::Client::builder()
            .timeout(TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .unix_socket(store.socket())
            .build()
            .map_err(|_| ClientErr::Net("client".into()))?;
        Ok(Client { http, base: "http://lydrad".into(), token, local: true, pin: None, ctx: vec![] })
    }

    pub fn remote(h: &Host) -> Result<Client, ClientErr> {
        let (http, pin) = pinned_http(Some(h.fingerprint.clone()))?;
        Ok(Client { http, base: h.url.trim_end_matches('/').to_string(), token: h.token.clone(), local: false, pin: Some(pin), ctx: vec![] })
    }

    pub fn with_context(mut self, c: &Context) -> Client {
        self.ctx = c.headers();
        self
    }

    fn net(&self, e: reqwest::Error) -> ClientErr {
        if self.pin.as_ref().is_some_and(|p| p.miss.load(Ordering::SeqCst)) {
            return ClientErr::Pin;
        }
        let k = kind_of(e);
        if self.local && k == "connect" {
            ClientErr::Down
        } else {
            ClientErr::Net(k.into())
        }
    }

    async fn call(&self, m: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, ClientErr> {
        let mut req = self.http.request(m, format!("{}{path}", self.base)).bearer_auth(&self.token);
        for (k, v) in &self.ctx {
            req = req.header(*k, v);
        }
        if let Some(b) = body {
            req = req.header("content-type", "application/json").body(b.to_string());
        }
        let resp = req.send().await.map_err(|e| self.net(e))?;
        let st = resp.status();
        let bytes = resp.bytes().await.map_err(|e| self.net(e))?;
        let v: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if st.is_success() {
            return Ok(v);
        }
        let kind = v.get("error").and_then(Value::as_str).unwrap_or("error").to_string();
        Err(ClientErr::Status(st.as_u16(), kind))
    }

    pub async fn get(&self, path: &str) -> Result<Value, ClientErr> {
        self.call(reqwest::Method::GET, path, None).await
    }
    pub async fn post(&self, path: &str, body: Value) -> Result<Value, ClientErr> {
        self.call(reqwest::Method::POST, path, Some(body)).await
    }
    pub async fn put(&self, path: &str, body: Value) -> Result<Value, ClientErr> {
        self.call(reqwest::Method::PUT, path, Some(body)).await
    }
    pub async fn delete(&self, path: &str) -> Result<Value, ClientErr> {
        self.call(reqwest::Method::DELETE, path, None).await
    }

    pub async fn status(&self) -> Result<Value, ClientErr> {
        self.get("/v1/status").await
    }
    pub async fn notify(&self, source: &str, title: &str, message: &str, open_path: Option<&str>, details: Option<&str>, level: Option<&str>) -> Result<Value, ClientErr> {
        self.post("/v1/notify", json!({ "source": source, "title": title, "message": message, "open_path": open_path, "details": details, "level": level })).await
    }
    pub async fn delete_notes(&self, ids: &[String]) -> Result<Value, ClientErr> {
        self.post("/v1/history/delete", json!({ "ids": ids })).await
    }
    pub async fn job_add(&self, spec: &JobSpec) -> Result<Value, ClientErr> {
        spec.validate()?;
        self.post("/v1/jobs", spec.to_body()).await
    }
    pub async fn job_edit(&self, name: &str, patch: &JobPatch) -> Result<Value, ClientErr> {
        let body = patch.to_body();
        if body.as_object().is_none_or(|o| o.is_empty()) {
            return Err(ClientErr::Invalid("nothing to change: give at least one field"));
        }
        self.put(&format!("/v1/jobs/{}", seg(name)?), body).await
    }
    pub async fn job_list(&self) -> Result<Value, ClientErr> {
        self.get("/v1/jobs").await
    }
    pub async fn job_run(&self, name: &str) -> Result<Value, ClientErr> {
        self.post(&format!("/v1/jobs/{}/run", seg(name)?), json!({})).await
    }
    pub async fn job_stop(&self, name: &str) -> Result<Value, ClientErr> {
        self.post(&format!("/v1/jobs/{}/stop", seg(name)?), json!({})).await
    }
    pub async fn job_log(&self, name: &str, tail: Option<usize>) -> Result<Value, ClientErr> {
        let q = tail.map(|t| format!("?tail={t}")).unwrap_or_default();
        self.get(&format!("/v1/jobs/{}/log{q}", seg(name)?)).await
    }
    pub async fn job_remove(&self, name: &str) -> Result<Value, ClientErr> {
        self.delete(&format!("/v1/jobs/{}", seg(name)?)).await
    }
    pub async fn history_after(&self, after: Option<&str>) -> Result<Value, ClientErr> {
        let q = match after {
            Some(a) if valid_history_id(a) => format!("?after={a}"),
            Some(_) => return Err(ClientErr::Invalid("invalid history id")),
            None => String::new(),
        };
        self.get(&format!("/v1/history{q}")).await
    }
}

/// History ids are refused, not encoded, when outside this charset.
pub fn valid_history_id(a: &str) -> bool {
    !a.is_empty() && a.len() <= 64 && a.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

/// A job name in a path. Names are `[a-z0-9-]`, so nothing needs encoding.
pub fn seg(name: &str) -> Result<&str, ClientErr> {
    if crate::jobs::valid_name(name) {
        Ok(name)
    } else {
        Err(ClientErr::Invalid("invalid job name: use a-z, 0-9 and -"))
    }
}

/// One job body for the CLI and MCP. The server validates every value again.
#[derive(Default)]
pub struct JobSpec {
    pub name: String,
    pub every: Option<String>,
    pub at: Vec<String>,
    pub weekdays: Vec<u8>,
    pub cmd: Vec<String>,
    pub cwd: Option<String>,
    pub env: BTreeMap<String, String>,
    pub timeout_secs: Option<u64>,
}

impl JobSpec {
    /// Exactly one of `every` and `at`; weekdays only with `at`; a command.
    pub fn validate(&self) -> Result<(), ClientErr> {
        if self.cmd.is_empty() {
            return Err(ClientErr::Invalid("cmd: give a program"));
        }
        match (self.every.is_some(), self.at.is_empty()) {
            (true, false) | (false, true) => Err(ClientErr::Invalid("give exactly one of every and at")),
            (true, true) if !self.weekdays.is_empty() => Err(ClientErr::Invalid("weekdays only go with at")),
            _ => Ok(()),
        }
    }

    /// The `POST /v1/jobs` body. Unset fields are left out.
    pub fn to_body(&self) -> Value {
        let mut schedule = Map::new();
        if let Some(e) = &self.every {
            schedule.insert("every".into(), json!(e));
        }
        if !self.at.is_empty() {
            schedule.insert("at".into(), json!(self.at));
        }
        if !self.weekdays.is_empty() {
            schedule.insert("weekdays".into(), json!(self.weekdays));
        }
        let mut b = json!({ "name": self.name, "schedule": schedule, "cmd": self.cmd });
        if let Some(c) = &self.cwd {
            b["cwd"] = json!(c);
        }
        if !self.env.is_empty() {
            b["env"] = json!(self.env);
        }
        if let Some(t) = self.timeout_secs {
            b["timeoutSecs"] = json!(t);
        }
        b
    }
}

/// One job edit for the CLI and MCP. Unset fields stay as they are; the server merges.
#[derive(Default)]
pub struct JobPatch {
    pub every: Option<String>,
    pub at: Vec<String>,
    pub weekdays: Vec<u8>,
    pub cmd: Vec<String>,
    pub cwd: Option<String>,
    pub env: BTreeMap<String, String>,
    pub env_remove: Vec<String>,
    pub timeout_secs: Option<u64>,
}

impl JobPatch {
    /// The `PUT /v1/jobs/{n}` body. A new schedule replaces the old one whole.
    pub fn to_body(&self) -> Value {
        let mut b = Map::new();
        if self.every.is_some() || !self.at.is_empty() {
            let s = JobSpec { every: self.every.clone(), at: self.at.clone(), weekdays: self.weekdays.clone(), ..Default::default() };
            b.insert("schedule".into(), s.to_body()["schedule"].clone());
        }
        if !self.cmd.is_empty() {
            b.insert("cmd".into(), json!(self.cmd));
        }
        if let Some(c) = &self.cwd {
            b.insert("cwd".into(), json!(c));
        }
        if !self.env.is_empty() {
            b.insert("env".into(), json!(self.env));
        }
        if !self.env_remove.is_empty() {
            b.insert("envRemove".into(), json!(self.env_remove));
        }
        if let Some(t) = self.timeout_secs {
            b.insert("timeoutSecs".into(), json!(t));
        }
        Value::Object(b)
    }
}

/// The local agent app token: `--app`, then `LYDRA_APP`, then the Claude app's entrypoint when
/// its token file exists, then the legacy `agent.token`. `get` reads an environment variable.
pub fn local_app(store: &Store, app: Option<String>, get: &dyn Fn(&str) -> Option<String>) -> Result<Who, ClientErr> {
    let named = app.or_else(|| get("LYDRA_APP").filter(|v| !v.is_empty()));
    if let Some(slug) = named {
        if !crate::jobs::valid_name(&slug) {
            return Err(ClientErr::Invalid("invalid app: use a-z, 0-9 and -"));
        }
        return Ok(Who::App(slug));
    }
    // shortcut: only `claude-desktop` was seen in the field (2026-12-20); map other entrypoints once their values are checked.
    if get("CLAUDE_CODE_ENTRYPOINT").as_deref() == Some("claude-desktop") && store.app_token("claude-app").exists() {
        return Ok(Who::App("claude-app".into()));
    }
    Ok(Who::Legacy)
}

/// None is the local host with `who`'s token; Some(name) is a saved remote host with its stored token.
pub fn resolve(store: &Store, host: Option<&str>, who: &Who, ctx: &Context) -> Result<Client, String> {
    let Some(name) = host else {
        return Client::local(store, who).map(|c| c.with_context(ctx)).map_err(|e| e.to_string());
    };
    let all = hosts::load()?;
    match all.iter().find(|h| h.name == name) {
        Some(h) => Client::remote(h).map(|c| c.with_context(ctx)).map_err(|e| e.to_string()),
        None => {
            let names: Vec<&str> = all.iter().map(|h| h.name.as_str()).collect();
            Err(format!("no host named {name}. Known hosts: {}", if names.is_empty() { "none".into() } else { names.join(", ") }))
        }
    }
}

/// Connects to `url` accepting any certificate and reads its fingerprint. It sends no token:
/// a 401 is fine, the fingerprint comes from the handshake. The host name is read only from a 200.
pub async fn fetch_fingerprint(url: &str) -> Result<(String, Option<String>), ClientErr> {
    let (http, pin) = pinned_http(None)?;
    let resp = http.get(format!("{}/v1/status", url.trim_end_matches('/'))).send().await.map_err(|e| ClientErr::Net(kind_of(e).into()))?;
    let fp = pin.seen.lock().unwrap().clone().ok_or(ClientErr::Net("tls".into()))?;
    let name = if resp.status().is_success() {
        let v: Value = resp.bytes().await.ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
        v["host"].as_str().map(String::from)
    } else {
        None
    };
    Ok((fp, name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    /// The token leaks if a wrong pin still lets a request out: the server must read nothing.
    #[tokio::test]
    async fn wrong_pin_sends_no_request() {
        crate::tls::init();
        let d = tempfile::tempdir().unwrap();
        let (cert, key) = crate::tls::load_or_create(d.path()).unwrap();
        let cfg = tokio_rustls::rustls::ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(vec![cert], key)
            .unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(cfg));
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (sock, _) = l.accept().await.unwrap();
            let Ok(mut tls) = acceptor.accept(sock).await else { return 0 };
            let mut b = [0u8; 1];
            tls.read(&mut b).await.unwrap_or(0)
        });
        let h = Host { name: "t".into(), url: format!("https://127.0.0.1:{port}"), fingerprint: "00:11".into(), token: "t".into() };
        let r = Client::remote(&h).unwrap().status().await;
        assert!(matches!(r, Err(ClientErr::Pin)));
        assert_eq!(server.await.unwrap(), 0, "the server received request bytes");
    }
}
