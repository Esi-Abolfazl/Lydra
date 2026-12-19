//! The HTTP API (Contract, `/v1`). One router serves the unix socket and, when enabled,
//! HTTPS. Every request needs a bearer token, the socket included. Errors carry a fixed
//! kind; nothing from a request is echoed or logged.
use crate::auth::{self, Scope};
use crate::config::Config;
use crate::core::Hub;
use crate::history;
use crate::jobs::{self, Job, JobState, RunState, Schedule};
use crate::runner::{self, Reason};
use crate::scheduler;
use axum::body::Bytes;
use axum::extract::{Extension, Path, Query, Request, State};
use axum::http::{header::AUTHORIZATION, StatusCode};
use axum::middleware::{from_fn, from_fn_with_state, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

pub struct ApiErr(StatusCode, String);

impl ApiErr {
    fn new(c: StatusCode, kind: &str) -> ApiErr {
        ApiErr(c, kind.to_string())
    }
}

impl IntoResponse for ApiErr {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

type Res = Result<Json<Value>, ApiErr>;

fn bad(kind: &str) -> ApiErr {
    ApiErr::new(StatusCode::BAD_REQUEST, kind)
}

fn internal() -> ApiErr {
    ApiErr::new(StatusCode::INTERNAL_SERVER_ERROR, "internal")
}

/// Every body goes through here, so a malformed one is always a 400 of the same shape.
fn parse<T: DeserializeOwned>(b: &Bytes) -> Result<T, ApiErr> {
    serde_json::from_slice(b).map_err(|_| bad("invalid-body"))
}

pub fn router(hub: Arc<Hub>) -> Router {
    let owner = Router::new()
        .route("/v1/jobs/{n}/approve", post(enable))
        .route("/v1/jobs/{n}/enable", post(enable))
        .route("/v1/jobs/{n}/disable", post(disable))
        .route("/v1/jobs/{n}", delete(remove))
        .route("/v1/config", get(get_config).put(put_config))
        .route("/v1/secrets/{key}", put(put_secret))
        .route("/v1/tokens/rotate", post(rotate))
        .route_layer(from_fn(require_owner));
    Router::new()
        .route("/v1/status", get(status))
        .route("/v1/notify", post(notify))
        .route("/v1/history", get(history_after))
        .route("/v1/jobs", get(list_jobs).post(add_job))
        .route("/v1/jobs/{n}/log", get(job_log))
        .route("/v1/jobs/{n}/run", post(run_job))
        .route("/v1/jobs/{n}/stop", post(stop_job))
        .merge(owner)
        .layer(axum::extract::DefaultBodyLimit::max(256 * 1024))
        .layer(from_fn_with_state(hub.clone(), authenticate))
        .with_state(hub)
}

async fn authenticate(State(hub): State<Arc<Hub>>, mut req: Request, next: Next) -> Response {
    let tok = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    let scope = tok.and_then(|t| auth::scope_of(&hub.secrets.read().unwrap(), t));
    match scope {
        Some(s) => {
            req.extensions_mut().insert(s);
            next.run(req).await
        }
        None => ApiErr::new(StatusCode::UNAUTHORIZED, "unauthorized").into_response(),
    }
}

async fn require_owner(Extension(s): Extension<Scope>, req: Request, next: Next) -> Response {
    if s == Scope::Owner {
        next.run(req).await
    } else {
        ApiErr::new(StatusCode::FORBIDDEN, "owner-only").into_response()
    }
}

async fn status(State(hub): State<Arc<Hub>>, Extension(scope): Extension<Scope>) -> Res {
    Ok(Json(json!({
        "host": hub.host,
        // The window shows owner actions only when its token can do them.
        "scope": if scope == Scope::Owner { "owner" } else { "agent" },
        "version": crate::VERSION,
        "apiVersion": 1,
        "uptime": hub.started.elapsed().as_secs(),
    })))
}

#[derive(Deserialize)]
struct NotifyReq {
    source: String,
    title: String,
    #[serde(default)]
    message: String,
    #[serde(default)]
    open_path: Option<String>,
}

pub fn valid_source(s: &str) -> bool {
    (1..=100).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'.' | b'_' | b'-'))
}

async fn notify(State(hub): State<Arc<Hub>>, body: Bytes) -> Res {
    let r: NotifyReq = parse(&body)?;
    let max = |s: &str, n: usize| s.chars().count() <= n;
    if !valid_source(&r.source)
        || !max(&r.title, 200)
        || !max(&r.message, 4000)
        || r.open_path.as_deref().is_some_and(|p| !max(p, 1024))
    {
        return Err(bad("invalid-notification"));
    }
    let e = hub
        .notify(&r.source, &r.title, &r.message, r.open_path)
        .await
        .map_err(|_| internal())?;
    Ok(Json(serde_json::to_value(e).map_err(|_| internal())?))
}

#[derive(Deserialize)]
struct HistQ {
    after: Option<String>,
}

async fn history_after(State(hub): State<Arc<Hub>>, Query(q): Query<HistQ>) -> Res {
    let v = history::read_after(&hub.store.history(), q.after.as_deref(), hub.history_bound()).map_err(|_| internal())?;
    Ok(Json(json!(v)))
}

/// A job as JSON. The agent token sees env keys only: values can hold secrets.
fn job_json(j: &Job, scope: Scope) -> Value {
    let mut v = json!(j);
    if scope == Scope::Agent {
        if let Some(env) = v["env"].as_object_mut() {
            env.values_mut().for_each(|x| *x = json!("***"));
        }
    }
    v
}

async fn list_jobs(State(hub): State<Arc<Hub>>, Extension(scope): Extension<Scope>) -> Res {
    let v: Vec<Value> = Job::list(&hub.store)
        .into_iter()
        .map(|j| {
            let run = RunState::load(&hub.store, &j.name);
            let running = hub.runs.running(&j.name);
            json!({ "job": job_json(&j, scope), "run": run, "running": running })
        })
        .collect();
    Ok(Json(json!(v)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewJob {
    name: String,
    schedule: Schedule,
    cmd: Vec<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
    timeout_secs: Option<u64>,
    state: Option<JobState>,
}

async fn add_job(
    State(hub): State<Arc<Hub>>,
    Extension(scope): Extension<Scope>,
    body: Bytes,
) -> Res {
    let b: NewJob = parse(&body)?;
    let owner = scope == Scope::Owner;
    let job = Job {
        v: 1,
        name: b.name,
        schedule: b.schedule,
        cmd: b.cmd,
        cwd: b.cwd,
        env: b.env,
        timeout_secs: b.timeout_secs.unwrap_or(jobs::DEFAULT_TIMEOUT),
        // The gate (ADR 0002): only an owner token may create a job that can run.
        state: if owner { b.state.unwrap_or(JobState::Pending) } else { JobState::Pending },
        created_by: if owner { "owner" } else { "agent" }.into(),
    };
    job.validate().map_err(|m| ApiErr(StatusCode::BAD_REQUEST, m))?;
    std::fs::create_dir_all(hub.store.jobs_dir()).map_err(|_| internal())?;
    {
        // Same lock as removal and `runner::start`. A folder without job.json is a
        // leftover of a failed add or remove, so the name counts as free.
        let _g = hub.jobs.lock().unwrap();
        let dir = hub.store.job_dir(&job.name);
        match std::fs::create_dir(&dir) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && !dir.join("job.json").exists() => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                return Err(ApiErr::new(StatusCode::CONFLICT, "exists"))
            }
            Err(_) => return Err(internal()),
        }
        if job.save(&hub.store).is_err() {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(internal());
        }
    }
    if job.state == JobState::Enabled {
        scheduler::arm(&hub, &job);
    } else if job.state == JobState::Pending {
        // The owner learns about a pending job without opening the window (journey 2).
        let msg = format!("{} added {}. Open Jobs in Lydra to review it.", if owner { "A client" } else { "An agent" }, job.name);
        let h = hub.clone();
        tokio::spawn(async move {
            let _ = h.notify("lydrad", "New job waiting for approval", &msg, None).await;
        });
    }
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from).unwrap_or_default();
    let warning = jobs::protected_warning(&job, &home);
    let mut out = json!({ "job": job_json(&job, scope) });
    if let Some(w) = warning {
        out["warning"] = json!(w);
    }
    Ok(Json(out))
}

fn load(hub: &Hub, name: &str) -> Result<Job, ApiErr> {
    Job::load(&hub.store, name).ok_or_else(|| ApiErr::new(StatusCode::NOT_FOUND, "no-such-job"))
}

#[derive(Deserialize)]
struct LogQ {
    tail: Option<usize>,
}

async fn job_log(State(hub): State<Arc<Hub>>, Path(n): Path<String>, Query(q): Query<LogQ>) -> Res {
    load(&hub, &n)?;
    let tail = q.tail.unwrap_or(200).min(2000);
    let p = hub.store.job_dir(&n).join("run.log");
    let mut old = p.clone().into_os_string();
    old.push(".1");
    let read = |p: &std::path::Path| std::fs::read_to_string(p).unwrap_or_default();
    let all = format!("{}{}", read(old.as_ref()), read(&p));
    let lines: Vec<&str> = all.lines().collect();
    Ok(Json(json!({ "lines": &lines[lines.len().saturating_sub(tail)..] })))
}

async fn run_job(State(hub): State<Arc<Hub>>, Path(n): Path<String>) -> Res {
    let job = load(&hub, &n)?;
    // A pending job never runs, not even by hand: approval is the gate.
    if job.state != JobState::Enabled {
        return Err(ApiErr::new(StatusCode::CONFLICT, "not-enabled"));
    }
    if !runner::start(&hub, job) {
        return Err(ApiErr::new(StatusCode::CONFLICT, "already-running"));
    }
    Ok(Json(json!({ "started": true })))
}

async fn stop_job(State(hub): State<Arc<Hub>>, Path(n): Path<String>) -> Res {
    load(&hub, &n)?;
    if !hub.runs.stop(&n, Reason::User) {
        return Err(ApiErr::new(StatusCode::CONFLICT, "not-running"));
    }
    Ok(Json(json!({ "stopping": true })))
}

async fn enable(State(hub): State<Arc<Hub>>, Path(n): Path<String>) -> Res {
    let _g = hub.jobs.lock().unwrap();
    let mut job = load(&hub, &n)?;
    job.state = JobState::Enabled;
    job.save(&hub.store).map_err(|_| internal())?;
    // Count from now, so a job off for a week does not fire the moment it is enabled.
    scheduler::arm(&hub, &job);
    Ok(Json(json!({ "job": job })))
}

async fn disable(State(hub): State<Arc<Hub>>, Path(n): Path<String>) -> Res {
    let _g = hub.jobs.lock().unwrap();
    let mut job = load(&hub, &n)?;
    job.state = JobState::Disabled;
    job.save(&hub.store).map_err(|_| internal())?;
    Ok(Json(json!({ "job": job })))
}

async fn remove(State(hub): State<Arc<Hub>>, Path(n): Path<String>) -> Res {
    load(&hub, &n)?;
    hub.runs.stop(&n, Reason::User);
    for _ in 0..150 {
        if !hub.runs.running(&n) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // `runner::start` takes this lock too, so no run can begin between the check and the delete.
    let _g = hub.jobs.lock().unwrap();
    if hub.runs.running(&n) {
        return Err(ApiErr::new(StatusCode::CONFLICT, "still-running"));
    }
    std::fs::remove_dir_all(hub.store.job_dir(&n)).map_err(|_| internal())?;
    Ok(Json(json!({ "removed": true })))
}

async fn get_config(State(hub): State<Arc<Hub>>) -> Res {
    let c = hub.config.read().unwrap().clone();
    Ok(Json(serde_json::to_value(c).map_err(|_| internal())?))
}

async fn put_config(State(hub): State<Arc<Hub>>, body: Bytes) -> Res {
    let c: Config = parse(&body)?;
    if c.remote.port == 0 || !c.channels.keys().all(|k| valid_source(k)) {
        return Err(bad("invalid-config"));
    }
    {
        let mut cur = hub.config.write().unwrap();
        c.save(&hub.store.config()).map_err(|_| internal())?;
        *cur = c.clone();
    }
    hub.remote.send_if_modified(|r| {
        let changed = *r != c.remote;
        if changed {
            *r = c.remote.clone();
        }
        changed
    });
    Ok(Json(serde_json::to_value(c).map_err(|_| internal())?))
}

#[derive(Deserialize)]
struct SecretBody {
    value: String,
}

/// Write-only: a secret never comes back from the API. An empty value removes it.
async fn put_secret(State(hub): State<Arc<Hub>>, Path(key): Path<String>, body: Bytes) -> Result<StatusCode, ApiErr> {
    let b: SecretBody = parse(&body)?;
    if !valid_source(&key) {
        return Err(bad("invalid-key"));
    }
    let mut s = hub.secrets.write().unwrap();
    if b.value.is_empty() {
        s.values.remove(&key);
    } else {
        s.set(&key, &b.value);
    }
    s.save(&hub.store.secrets()).map_err(|_| internal())?;
    Ok(StatusCode::NO_CONTENT)
}

async fn rotate(State(hub): State<Arc<Hub>>) -> Res {
    let mut s = hub.secrets.write().unwrap();
    let (agent, owner) = auth::rotate(&hub.store, &mut s).map_err(|_| internal())?;
    Ok(Json(json!({ "agent": agent, "owner": owner })))
}

/// Serves the router on the unix socket (mode 600; the store folder is 700 too).
pub async fn serve_unix(hub: Arc<Hub>, mut stop: tokio::sync::watch::Receiver<bool>) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let path = hub.store.socket();
    // We hold lydrad.lock, so a socket file left here is stale.
    let _ = std::fs::remove_file(&path);
    let l = tokio::net::UnixListener::bind(&path)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    axum::serve(l, router(hub))
        .with_graceful_shutdown(async move {
            let _ = stop.wait_for(|v| *v).await;
        })
        .await
}

/// Serves the router over TLS with the self-signed cert in `tls/`. Clients pin its fingerprint.
/// Runs until its task is aborted (see `daemon::remote`), which also drops every live connection.
pub async fn serve_tls(hub: Arc<Hub>, port: u16) -> std::io::Result<()> {
    use hyper_util::rt::{TokioIo, TokioTimer};
    use hyper_util::service::TowerToHyperService;
    let (cert, key) = crate::tls::load_or_create(&hub.store.tls_dir())?;
    let cfg = tokio_rustls::rustls::ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(vec![cert], key)
        .map_err(|_| std::io::Error::other("tls config"))?;
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(cfg));
    let l = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    let app = router(hub);
    let slots = Arc::new(tokio::sync::Semaphore::new(256));
    // Dropped with this future: aborts the open connections.
    let mut conns = tokio::task::JoinSet::new();
    loop {
        let (sock, _) = tokio::select! {
            r = l.accept() => match r {
                Ok(c) => c,
                Err(_) => {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                }
            },
            Some(_) = conns.join_next(), if !conns.is_empty() => continue,
        };
        let Ok(permit) = slots.clone().try_acquire_owned() else { continue };
        let (acceptor, app) = (acceptor.clone(), app.clone());
        conns.spawn(async move {
            let _permit = permit;
            let Ok(Ok(tls)) = tokio::time::timeout(Duration::from_secs(10), acceptor.accept(sock)).await else {
                return;
            };
            let conn = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(10))
                .serve_connection(TokioIo::new(tls), TowerToHyperService::new(app));
            let _ = tokio::time::timeout(Duration::from_secs(600), conn).await;
        });
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::secrets::Secrets;
    use crate::store::Store;
    use axum::body::Body;
    use tower::ServiceExt;

    #[tokio::test]
    async fn missing_token_is_401_and_agent_on_owner_route_is_403() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().to_path_buf()).unwrap();
        let mut sec = Secrets::default();
        auth::ensure(&store, &mut sec).unwrap();
        let agent = std::fs::read_to_string(store.agent_token()).unwrap();
        let app = router(Hub::new(store, "t".into(), Config::default(), sec));
        let code = |tok: Option<&str>| {
            let mut r = Request::post("/v1/tokens/rotate");
            if let Some(t) = tok {
                r = r.header(AUTHORIZATION, format!("Bearer {t}"));
            }
            let req = r.body(Body::empty()).unwrap();
            let app = app.clone();
            async move { app.oneshot(req).await.unwrap().status() }
        };
        assert_eq!(code(None).await, StatusCode::UNAUTHORIZED);
        assert_eq!(code(Some("wrong")).await, StatusCode::UNAUTHORIZED);
        assert_eq!(code(Some(&agent)).await, StatusCode::FORBIDDEN);
    }
}
