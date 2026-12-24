//! The HTTP API (Contract, `/v1`). One router serves the unix socket and, when enabled,
//! HTTPS. Every request needs a bearer token, the socket included. Errors carry a fixed
//! kind; nothing from a request is echoed or logged.
use crate::auth::{self, Origin, Scope};
use crate::channels_api;
use crate::core::Hub;
use crate::history;
use crate::jobs::{self, Change, Job, JobState, RunState, Schedule};
use crate::runner::{self, Reason};
use crate::scheduler;
use axum::body::Bytes;
use axum::extract::{Extension, Path, Query, Request, State};
use axum::http::{header::AUTHORIZATION, HeaderMap, StatusCode};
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

pub struct ApiErr(pub(crate) StatusCode, pub(crate) String);

impl ApiErr {
    pub(crate) fn new(c: StatusCode, kind: &str) -> ApiErr {
        ApiErr(c, kind.to_string())
    }
}

impl IntoResponse for ApiErr {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

pub(crate) type Res = Result<Json<Value>, ApiErr>;

pub(crate) fn bad(kind: &str) -> ApiErr {
    ApiErr::new(StatusCode::BAD_REQUEST, kind)
}

pub(crate) fn internal() -> ApiErr {
    ApiErr::new(StatusCode::INTERNAL_SERVER_ERROR, "internal")
}

/// Every body goes through here, so a malformed one is always a 400 of the same shape.
pub(crate) fn parse<T: DeserializeOwned>(b: &Bytes) -> Result<T, ApiErr> {
    serde_json::from_slice(b).map_err(|_| bad("invalid-body"))
}

/// Set by the listener: only the local socket accepts a job token (ADR 0002).
#[derive(Clone, Copy)]
struct Local(bool);

pub fn router(hub: Arc<Hub>, local: bool) -> Router {
    let owner = Router::new()
        .route("/v1/history/delete", post(history_delete))
        .route("/v1/jobs/{n}/approve", post(approve))
        .route("/v1/jobs/{n}/enable", post(enable))
        .route("/v1/jobs/{n}/change/approve", post(approve_change))
        .route("/v1/jobs/{n}/change", delete(dismiss_change))
        .route("/v1/agents", get(list_agents).post(add_agent))
        .route("/v1/agents/{slug}", delete(revoke_agent))
        .route("/v1/jobs/{n}/disable", post(disable))
        .route("/v1/jobs/{n}", delete(remove))
        .route("/v1/config", get(get_config).put(put_config))
        .route("/v1/secrets/{key}", put(put_secret))
        .route("/v1/channels", get(channels_api::list))
        .route("/v1/channels/{name}", put(channels_api::put).delete(channels_api::remove))
        .route("/v1/channels/{name}/test", post(channels_api::test))
        .route("/v1/sources", get(channels_api::sources))
        .route("/v1/sources/{source}/{channel}", put(channels_api::set_source))
        .route("/v1/tokens/rotate", post(rotate))
        .route_layer(from_fn(require_owner));
    Router::new()
        .route("/v1/status", get(status))
        .route("/v1/notify", post(notify))
        .route("/v1/history", get(history_after))
        .route("/v1/jobs", get(list_jobs).post(add_job))
        .route("/v1/jobs/{n}", put(edit_job))
        .route("/v1/jobs/{n}/log", get(job_log))
        .route("/v1/jobs/{n}/run", post(run_job))
        .route("/v1/jobs/{n}/stop", post(stop_job))
        .merge(owner)
        .layer(axum::extract::DefaultBodyLimit::max(256 * 1024))
        .layer(from_fn_with_state(hub.clone(), authenticate))
        .layer(Extension(Local(local)))
        .with_state(hub)
}

async fn authenticate(State(hub): State<Arc<Hub>>, Extension(Local(local)): Extension<Local>, mut req: Request, next: Next) -> Response {
    let tok = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    let found = tok.and_then(|t| {
        let sec = hub.secrets.read().unwrap();
        let scope = auth::scope_of(&sec, t).or_else(|| {
            if !local {
                return None;
            }
            let name = hub.job_tokens.lock().unwrap().get(&auth::hash(t)).cloned()?;
            Some(Scope::Job { name })
        })?;
        let o = origin(req.headers(), &scope, &sec);
        Some((scope, o))
    });
    match found {
        Some((s, o)) => {
            if matches!(s, Scope::Job { .. }) && !(req.method() == axum::http::Method::POST && req.uri().path() == "/v1/notify") {
                return ApiErr::new(StatusCode::FORBIDDEN, "forbidden").into_response();
            }
            req.extensions_mut().insert(s);
            req.extensions_mut().insert(o);
            next.run(req).await
        }
        None => ApiErr::new(StatusCode::UNAUTHORIZED, "unauthorized").into_response(),
    }
}

fn is_uuid(v: &str) -> bool {
    v.len() == 36
        && v.char_indices().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { c == '-' } else { c.is_ascii_hexdigit() })
}

/// Added by for this request. The app comes from the token only; every reported part that
/// fails its check is dropped (ADR 0002). Header values that are not visible ASCII are dropped too.
fn origin(h: &HeaderMap, scope: &Scope, sec: &crate::secrets::Secrets) -> Origin {
    let get = |k: &str, max: usize, ok: &dyn Fn(&str) -> bool| {
        h.get(k)
            .and_then(|v| v.to_str().ok())
            .filter(|v| !v.is_empty() && v.chars().count() <= max && v.chars().all(|c| !c.is_control()) && ok(v))
            .map(String::from)
    };
    let (app, app_name) = match scope {
        Scope::Owner => ("owner".to_string(), "Owner".to_string()),
        Scope::Agent { app } => (app.clone(), auth::app_name(sec, app)),
        Scope::Job { name } => (format!("job.{name}"), format!("Job {name}")),
    };
    Origin {
        app,
        app_name,
        session: get("lydra-session", 36, &is_uuid),
        entrypoint: get("lydra-entrypoint", 32, &|_| true),
        cwd: get("lydra-cwd", 512, &|v| v.starts_with('/')),
        model: get("lydra-model", 40, &|_| true),
        client: get("lydra-client", 64, &|_| true),
    }
}

async fn require_owner(Extension(s): Extension<Scope>, req: Request, next: Next) -> Response {
    if s.is_owner() {
        next.run(req).await
    } else {
        ApiErr::new(StatusCode::FORBIDDEN, "owner-only").into_response()
    }
}

async fn status(State(hub): State<Arc<Hub>>, Extension(scope): Extension<Scope>) -> Res {
    Ok(Json(json!({
        "host": hub.host,
        // The window shows owner actions only when its token can do them.
        "scope": if scope.is_owner() { "owner" } else { "agent" },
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
    #[serde(default)]
    details: Option<String>,
    #[serde(default)]
    level: Option<String>,
}

pub use crate::routes::valid_source;

async fn notify(State(hub): State<Arc<Hub>>, Extension(scope): Extension<Scope>, Extension(o): Extension<Origin>, body: Bytes) -> Res {
    let r: NotifyReq = parse(&body)?;
    // `job.<name>` keys hold a job's channel settings (ADR 0004): only that job may declare its own.
    let own_job = matches!(&scope, Scope::Job { name } if r.source == format!("job.{name}"));
    if r.source.starts_with("job.") && !own_job {
        return Err(bad("job-source-needs-job-token"));
    }
    let max = |s: &str, n: usize| s.chars().count() <= n;
    if !valid_source(&r.source)
        || !max(&r.title, 200)
        || !max(&r.message, 4000)
        || r.open_path.as_deref().is_some_and(|p| !max(p, 1024))
        || r.details.as_deref().is_some_and(|d| !max(d, 20000))
        || r.level.as_deref().is_some_and(|l| !history::LEVELS.contains(&l))
    {
        return Err(bad("invalid-notification"));
    }
    let e = hub
        .notify(&r.source, &r.title, &r.message, r.open_path, r.details, r.level, None, Some(o))
        .await
        .map_err(|_| internal())?;
    Ok(Json(serde_json::to_value(e).map_err(|_| internal())?))
}

#[derive(Deserialize)]
struct DeleteReq {
    ids: Vec<String>,
}

async fn history_delete(State(hub): State<Arc<Hub>>, body: Bytes) -> Res {
    let r: DeleteReq = parse(&body)?;
    if !(1..=2000).contains(&r.ids.len()) || r.ids.iter().any(|i| history::parse_id(i).is_none()) {
        return Err(bad("invalid-ids"));
    }
    let ids = r.ids.into_iter().collect();
    let n = hub.delete_notes(&ids).map_err(|_| internal())?;
    Ok(Json(json!({ "removed": n })))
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
fn job_json(j: &Job, scope: &Scope) -> Value {
    let mut v = json!(j);
    if !scope.is_owner() {
        if let Some(env) = v["env"].as_object_mut() {
            env.values_mut().for_each(|x| *x = json!("***"));
        }
    }
    v
}

async fn list_jobs(State(hub): State<Arc<Hub>>, Extension(scope): Extension<Scope>) -> Res {
    let v: Vec<Value> = Job::list(&hub.store)
        .into_iter()
        .map(|(j, spec_hash)| {
            let run = RunState::load(&hub.store, &j.name);
            let running = hub.runs.running(&j.name);
            let change = Change::load(&hub.store, &j.name).map(|(c, hash)| {
                json!({ "job": job_json(&c.job, &scope), "addedBy": c.added_by, "created": c.created, "hash": hash })
            });
            json!({ "job": job_json(&j, &scope), "specHash": spec_hash, "change": change, "run": run, "running": running })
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
    Extension(origin): Extension<Origin>,
    body: Bytes,
) -> Res {
    let b: NewJob = parse(&body)?;
    let owner = scope.is_owner();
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
        added_by: Some(origin),
        changed_by: None,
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
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && !dir.join("job.json").exists() => {
                // A change left in the folder belongs to the old job, never to this one.
                Change::remove(&hub.store, &job.name).map_err(|_| internal())?;
            }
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
            let _ = h.notify("lydrad", "New job waiting for approval", &msg, None, None, None, None, None).await;
        });
    }
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from).unwrap_or_default();
    let warning = jobs::protected_warning(&job, &home);
    let mut out = json!({ "job": job_json(&job, &scope) });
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
    if !runner::start(&hub, job, true) {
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

fn conflict(kind: &str) -> ApiErr {
    ApiErr::new(StatusCode::CONFLICT, kind)
}

/// Turns a disabled job back on. A pending job goes through `approve`, which binds to the spec
/// the owner reviewed.
async fn enable(State(hub): State<Arc<Hub>>, Path(n): Path<String>) -> Res {
    let _g = hub.jobs.lock().unwrap();
    let job = load(&hub, &n)?;
    if job.state == JobState::Pending {
        return Err(conflict("pending"));
    }
    turn_on(&hub, job)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApproveReq {
    spec_hash: String,
}

/// Approves the spec the owner reviewed: the hash is checked under the same lock as every
/// job write, so an edit between review and approve gets a 409 (ADR 0002).
async fn approve(State(hub): State<Arc<Hub>>, Path(n): Path<String>, body: Bytes) -> Res {
    let r: ApproveReq = parse(&body)?;
    let _g = hub.jobs.lock().unwrap();
    let (job, hash) = Job::load_hashed(&hub.store, &n).ok_or_else(|| ApiErr::new(StatusCode::NOT_FOUND, "no-such-job"))?;
    if hash != r.spec_hash {
        return Err(conflict("changed"));
    }
    turn_on(&hub, job)
}

/// A timeout or env edit keeps `nextRunAt`; only a new schedule counts from now.
/// Call with `hub.jobs` held.
fn rearm_if_moved(hub: &Hub, cur: &Job, next: &Job) {
    if next.state == JobState::Enabled && next.schedule != cur.schedule {
        scheduler::arm(hub, next);
    }
}

/// Call with `hub.jobs` held.
fn turn_on(hub: &Hub, mut job: Job) -> Res {
    job.state = JobState::Enabled;
    job.save(&hub.store).map_err(|_| internal())?;
    // Count from now, so a job off for a week does not fire the moment it is enabled.
    scheduler::arm(hub, &job);
    Ok(Json(json!({ "job": job })))
}

/// `PUT /v1/jobs/{n}`: a patch. Agents never see env values, so the server merges.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct JobPatch {
    schedule: Option<Schedule>,
    cmd: Option<Vec<String>>,
    /// An empty string clears it.
    cwd: Option<String>,
    env: Option<BTreeMap<String, String>>,
    env_remove: Option<Vec<String>>,
    timeout_secs: Option<u64>,
}

impl JobPatch {
    fn is_empty(&self) -> bool {
        self.schedule.is_none()
            && self.cmd.is_none()
            && self.cwd.is_none()
            && self.env.is_none()
            && self.env_remove.is_none()
            && self.timeout_secs.is_none()
    }

    fn apply(self, cur: &Job) -> Job {
        let mut j = cur.clone();
        if let Some(s) = self.schedule {
            j.schedule = s;
        }
        if let Some(c) = self.cmd {
            j.cmd = c;
        }
        if let Some(c) = self.cwd {
            j.cwd = (!c.is_empty()).then_some(c);
        }
        for k in self.env_remove.unwrap_or_default() {
            j.env.remove(&k);
        }
        j.env.extend(self.env.unwrap_or_default());
        if let Some(t) = self.timeout_secs {
            j.timeout_secs = t;
        }
        j
    }
}

/// An owner edit, or an agent edit on a pending job, writes `job.json`. An agent edit on an
/// approved job writes only `change.json`; the approved spec keeps running (ADR 0002).
async fn edit_job(
    State(hub): State<Arc<Hub>>,
    Extension(scope): Extension<Scope>,
    Extension(origin): Extension<Origin>,
    Path(n): Path<String>,
    body: Bytes,
) -> Res {
    let p: JobPatch = parse(&body)?;
    if p.is_empty() {
        return Err(bad("empty-edit"));
    }
    let (applied, job) = {
        // Load, state check and write under one guard: an approve cannot slip in between.
        let _g = hub.jobs.lock().unwrap();
        let (cur, base) = Job::load_hashed(&hub.store, &n).ok_or_else(|| ApiErr::new(StatusCode::NOT_FOUND, "no-such-job"))?;
        let next = p.apply(&cur);
        next.validate().map_err(|m| ApiErr(StatusCode::BAD_REQUEST, m))?;
        if scope.is_owner() || cur.state == JobState::Pending {
            let mut next = next;
            if !scope.is_owner() {
                next.added_by = Some(origin.clone());
            } else {
                next.changed_by = Some(origin.clone());
            }
            next.save(&hub.store).map_err(|_| internal())?;
            if scope.is_owner() {
                // The change was built on the old spec.
                Change::remove(&hub.store, &n).map_err(|_| internal())?;
            }
            rearm_if_moved(&hub, &cur, &next);
            (true, next)
        } else {
            let c = Change { v: 1, job: next, added_by: Some(origin.clone()), base_hash: base, created: auth::now() };
            c.save(&hub.store).map_err(|_| internal())?;
            (false, c.job)
        }
    };
    if !applied {
        let msg = format!("{} asks to change {}. Open Jobs in Lydra to review it.", origin.app_name, job.name);
        let h = hub.clone();
        tokio::spawn(async move {
            let _ = h.notify("lydrad", "Change waiting for approval", &msg, None, None, None, None, None).await;
        });
    }
    let result = match (applied, job.state) {
        (false, _) => "waiting",
        (true, JobState::Pending) => "pending",
        (true, _) => "applied",
    };
    Ok(Json(json!({ "result": result, "job": job_json(&job, &scope) })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangeReq {
    change_hash: String,
}

/// Copies the reviewed change into `job.json`, keeping the job's state. Both the change and
/// the spec it was made from must still be the ones the owner saw; only Turn off or Enable may
/// have touched the spec since.
async fn approve_change(State(hub): State<Arc<Hub>>, Path(n): Path<String>, body: Bytes) -> Res {
    let r: ChangeReq = parse(&body)?;
    let job = {
        let _g = hub.jobs.lock().unwrap();
        let (cur, spec) = Job::load_hashed(&hub.store, &n).ok_or_else(|| ApiErr::new(StatusCode::NOT_FOUND, "no-such-job"))?;
        let (c, hash) = Change::load(&hub.store, &n).ok_or_else(|| ApiErr::new(StatusCode::NOT_FOUND, "no-change"))?;
        if hash != r.change_hash || (spec != c.base_hash && cur.hash_in_other_state().as_ref() != Some(&c.base_hash)) {
            return Err(conflict("changed"));
        }
        let job = Job { name: cur.name.clone(), state: cur.state, created_by: cur.created_by.clone(), added_by: cur.added_by.clone(), changed_by: c.added_by.clone(), ..c.job };
        job.save(&hub.store).map_err(|_| internal())?;
        Change::remove(&hub.store, &n).map_err(|_| internal())?;
        rearm_if_moved(&hub, &cur, &job);
        job
    };
    Ok(Json(json!({ "job": job })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DismissQ {
    change_hash: Option<String>,
}

/// `changeHash` is in the query because an older lydrad ignores it there. Without it, any
/// waiting change goes.
async fn dismiss_change(State(hub): State<Arc<Hub>>, Path(n): Path<String>, Query(q): Query<DismissQ>) -> Res {
    let _g = hub.jobs.lock().unwrap();
    load(&hub, &n)?;
    if let Some(seen) = q.change_hash {
        // A file that does not load is not what the owner saw either.
        let now = Change::load(&hub.store, &n).map(|(_, hash)| hash);
        if now.as_ref() != Some(&seen) && Change::exists(&hub.store, &n) {
            return Err(conflict("changed"));
        }
    }
    if !Change::remove(&hub.store, &n).map_err(|_| internal())? {
        return Err(ApiErr::new(StatusCode::NOT_FOUND, "no-change"));
    }
    Ok(Json(json!({ "dismissed": true })))
}

/// The agent apps with a token. No hashes.
async fn list_agents(State(hub): State<Arc<Hub>>) -> Res {
    let s = hub.secrets.read().unwrap();
    let mut v: Vec<Value> = s
        .tokens
        .agents
        .iter()
        .map(|(slug, t)| json!({ "slug": slug, "name": t.name, "created": t.created }))
        .collect();
    if s.tokens.agent.is_some() {
        v.push(json!({ "slug": auth::LEGACY, "name": auth::LEGACY_NAME, "legacy": true }));
    }
    Ok(Json(json!(v)))
}

#[derive(Deserialize)]
struct NewAgent {
    name: String,
    #[serde(default)]
    slug: Option<String>,
}

/// A slug from a display name: lowercase letters and digits, other runs become one `-`.
fn slug_of(name: &str) -> String {
    let mut s = String::new();
    for c in name.trim().to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            s.push(c);
        } else if !s.is_empty() && !s.ends_with('-') {
            s.push('-');
        }
    }
    s.trim_end_matches('-').chars().take(40).collect::<String>().trim_end_matches('-').to_string()
}

/// Issues a token for a new agent app. The token comes back once, for a remote setup.
async fn add_agent(State(hub): State<Arc<Hub>>, body: Bytes) -> Res {
    let b: NewAgent = parse(&body)?;
    let name = b.name.trim().to_string();
    let slug = b.slug.unwrap_or_else(|| slug_of(&name));
    if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
        return Err(bad("invalid-name"));
    }
    if !jobs::valid_name(&slug) || slug == auth::LEGACY || slug == "owner" {
        return Err(bad("invalid-slug"));
    }
    let mut s = hub.secrets.write().unwrap();
    if s.tokens.agents.contains_key(&slug) {
        return Err(conflict("exists"));
    }
    let token = auth::issue(&hub.store, &mut s, &slug, &name).map_err(|_| internal())?;
    Ok(Json(json!({ "slug": slug, "name": name, "token": token })))
}

/// Stops an app's token at once. Revoking `legacy` deletes `agent.token`; the owner token stays.
async fn revoke_agent(State(hub): State<Arc<Hub>>, Path(slug): Path<String>) -> Res {
    let mut s = hub.secrets.write().unwrap();
    if !auth::revoke(&hub.store, &mut s, &slug).map_err(|_| internal())? {
        return Err(ApiErr::new(StatusCode::NOT_FOUND, "no-such-app"));
    }
    Ok(Json(json!({ "revoked": slug })))
}

async fn disable(State(hub): State<Arc<Hub>>, Path(n): Path<String>) -> Res {
    let _g = hub.jobs.lock().unwrap();
    let mut job = load(&hub, &n)?;
    // Else disable and enable would turn a job on that nobody approved.
    if job.state == JobState::Pending {
        return Err(conflict("pending"));
    }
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
    // The folder goes first. A failed config save then leaves only settings for a job that no longer exists,
    // which the Sources page lists as orphans and can remove. The reverse order could leave a job with no settings.
    std::fs::remove_dir_all(hub.store.job_dir(&n)).map_err(|_| internal())?;
    crate::channels_api::write_config(&hub, |c| {
        c.sources.remove(&format!("job.{n}"));
        Ok(())
    })?;
    Ok(Json(json!({ "removed": true })))
}

async fn get_config(State(hub): State<Arc<Hub>>) -> Res {
    let c = hub.config.read().unwrap().clone();
    Ok(Json(serde_json::to_value(c).map_err(|_| internal())?))
}

/// `PUT /v1/config` writes `remote` and `tz` only. Channels and sources have their own
/// endpoints, so one view cannot overwrite another's edits.
#[derive(Deserialize)]
struct ConfigPatch {
    remote: crate::config::Remote,
    tz: Option<String>,
}

async fn put_config(State(hub): State<Arc<Hub>>, body: Bytes) -> Res {
    let p: ConfigPatch = parse(&body)?;
    if p.remote.port == 0 {
        return Err(bad("invalid-config"));
    }
    let c = {
        let mut cur = hub.config.write().unwrap();
        let mut c = cur.clone();
        (c.remote, c.tz) = (p.remote, p.tz);
        c.save(&hub.store.config()).map_err(|_| internal())?;
        *cur = c.clone();
        c
    };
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
    let r = auth::rotate(&hub.store, &mut s).map_err(|_| internal())?;
    Ok(Json(json!({ "owner": r.owner, "agent": r.agent, "apps": r.apps })))
}

/// Serves the router on the unix socket (mode 600; the store folder is 700 too).
pub async fn serve_unix(hub: Arc<Hub>, mut stop: tokio::sync::watch::Receiver<bool>) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let path = hub.store.socket();
    // We hold lydrad.lock, so a socket file left here is stale.
    let _ = std::fs::remove_file(&path);
    let l = tokio::net::UnixListener::bind(&path)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    axum::serve(l, router(hub, true))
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
    let app = router(hub, false);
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
    use crate::config::Config;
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
        let hub = Hub::new(store, "t".into(), Config::default(), sec);
        let app = router(hub.clone(), true);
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

        let owner = std::fs::read_to_string(d.path().join("owner.token")).unwrap();
        let call = |m: &str, path: &str, tok: &str, body: Value| {
            let req = Request::builder()
                .method(m)
                .uri(path)
                .header(AUTHORIZATION, format!("Bearer {tok}"))
                .body(Body::from(body.to_string()))
                .unwrap();
            let app = app.clone();
            async move { app.oneshot(req).await.unwrap().status() }
        };
        // The owner-only routes this release adds.
        for (m, p) in [
            ("GET", "/v1/agents"),
            ("POST", "/v1/agents"),
            ("DELETE", "/v1/agents/legacy"),
            ("POST", "/v1/jobs/j/change/approve"),
            ("DELETE", "/v1/jobs/j/change"),
        ] {
            assert_eq!(call(m, p, &agent, json!({})).await, StatusCode::FORBIDDEN, "{m} {p}");
        }
        // An agent edit on an approved job leaves job.json alone and writes change.json.
        let job = json!({ "name": "j", "schedule": { "every": "1h" }, "cmd": ["/bin/true"], "state": "enabled" });
        assert_eq!(call("POST", "/v1/jobs", &owner, job).await, StatusCode::OK);
        let spec = std::fs::read(d.path().join("jobs/j/job.json")).unwrap();
        let edit = json!({ "timeoutSecs": 18000 });
        assert_eq!(call("PUT", "/v1/jobs/j", &agent, edit).await, StatusCode::OK);
        assert_eq!(std::fs::read(d.path().join("jobs/j/job.json")).unwrap(), spec);
        assert!(d.path().join("jobs/j/change.json").exists());
        // An approve with a hash the owner did not review is refused.
        let stale = json!({ "specHash": "0".repeat(64) });
        assert_eq!(call("POST", "/v1/jobs/j/approve", &owner, stale).await, StatusCode::CONFLICT);
        let stale = json!({ "changeHash": "0".repeat(64) });
        assert_eq!(call("POST", "/v1/jobs/j/change/approve", &owner, stale).await, StatusCode::CONFLICT);
        // A job token reaches notify (an empty body is a 400 after auth), nothing else, and dies with its run.
        let jt = "job-token";
        hub.job_tokens.lock().unwrap().insert(auth::hash(jt), "j".into());
        assert_eq!(call("POST", "/v1/notify", jt, json!({})).await, StatusCode::BAD_REQUEST);
        assert_eq!(call("GET", "/v1/jobs", jt, json!({})).await, StatusCode::FORBIDDEN);
        // The remote listener never accepts it.
        let remote = router(hub.clone(), false);
        let req = Request::post("/v1/notify").header(AUTHORIZATION, format!("Bearer {jt}")).body(Body::from("{}")).unwrap();
        assert_eq!(remote.oneshot(req).await.unwrap().status(), StatusCode::UNAUTHORIZED);
        hub.job_tokens.lock().unwrap().clear();
        assert_eq!(call("POST", "/v1/notify", jt, json!({})).await, StatusCode::UNAUTHORIZED);
    }

    /// A hub on a temporary folder and a caller that answers status and body.
    #[allow(clippy::type_complexity)]
    fn fixture() -> (tempfile::TempDir, Arc<Hub>, impl AsyncFn(&str, &str, bool, Value) -> (StatusCode, Value)) {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().to_path_buf()).unwrap();
        let mut sec = Secrets::default();
        auth::ensure(&store, &mut sec).unwrap();
        let agent = std::fs::read_to_string(store.agent_token()).unwrap();
        let owner = std::fs::read_to_string(d.path().join("owner.token")).unwrap();
        let hub = Hub::new(store, "t".into(), Config::default(), sec);
        let app = router(hub.clone(), true);
        let call = async move |m: &str, path: &str, as_owner: bool, body: Value| {
            let tok = if as_owner { &owner } else { &agent };
            let req = Request::builder().method(m).uri(path).header(AUTHORIZATION, format!("Bearer {tok}")).body(Body::from(body.to_string())).unwrap();
            let res = app.clone().oneshot(req).await.unwrap();
            let st = res.status();
            let b = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
            (st, serde_json::from_slice(&b).unwrap_or(Value::Null))
        };
        (d, hub, call)
    }

    fn job_body() -> Value {
        json!({ "name": "j", "schedule": { "every": "1h" }, "cmd": ["/bin/true"], "state": "enabled" })
    }

    #[tokio::test]
    async fn the_owner_decides_only_on_what_they_saw() {
        let (d, hub, call) = fixture();
        call("POST", "/v1/jobs", true, job_body()).await;
        for (before, after, state) in [("disable", None, JobState::Disabled), ("disable", Some("enable"), JobState::Enabled)] {
            let cmd = json!(["/bin/echo", before, after.unwrap_or("off")]);
            call("PUT", "/v1/jobs/j", false, json!({ "cmd": cmd })).await;
            let h = json!({ "changeHash": Change::load(&hub.store, "j").unwrap().1 });
            call("POST", "/v1/jobs/j/disable", true, json!({})).await;
            if let Some(a) = after {
                call("POST", &format!("/v1/jobs/j/{a}"), true, json!({})).await;
            }
            assert_eq!(call("POST", "/v1/jobs/j/change/approve", true, h).await.0, StatusCode::OK);
            let j = Job::load(&hub.store, "j").unwrap();
            assert_eq!((json!(j.cmd), j.state), (cmd, state));
        }
        // Another field changed after the review: still refused, state toggle or not.
        call("PUT", "/v1/jobs/j", false, json!({ "cmd": ["/bin/false"] })).await;
        let h = json!({ "changeHash": Change::load(&hub.store, "j").unwrap().1 });
        let mut j = Job::load(&hub.store, "j").unwrap();
        (j.timeout_secs, j.state) = (5, JobState::Disabled);
        j.save(&hub.store).unwrap();
        let (st, b) = call("POST", "/v1/jobs/j/change/approve", true, h).await;
        assert_eq!((st, &b["error"]), (StatusCode::CONFLICT, &json!("changed")));

        // Dismiss removes only the change on screen.
        call("PUT", "/v1/jobs/j", false, json!({ "timeoutSecs": 5 })).await;
        let old = Change::load(&hub.store, "j").unwrap().1;
        call("PUT", "/v1/jobs/j", false, json!({ "timeoutSecs": 6 })).await;
        let (st, b) = call("DELETE", &format!("/v1/jobs/j/change?changeHash={old}"), true, json!({})).await;
        assert_eq!((st, &b["error"]), (StatusCode::CONFLICT, &json!("changed")));
        let new = Change::load(&hub.store, "j").unwrap().1;
        assert_eq!(call("DELETE", &format!("/v1/jobs/j/change?changeHash={new}"), true, json!({})).await.0, StatusCode::OK);
        // A client without the hash works as before.
        call("PUT", "/v1/jobs/j", false, json!({ "timeoutSecs": 7 })).await;
        assert_eq!(call("DELETE", "/v1/jobs/j/change", true, json!({})).await.0, StatusCode::OK);
        assert!(Change::load(&hub.store, "j").is_none());

        // Hidden characters: refused, but not the marks that Persian and emoji names need.
        for (field, v) in [("env", json!({ "A\nB": "1" })), ("cwd", json!("/tmp/a\u{202e}b")), ("cwd", json!("/tmp/a\u{200b}"))] {
            let mut body = job_body();
            body[field] = v;
            assert_eq!(call("POST", "/v1/jobs", true, body).await.0, StatusCode::BAD_REQUEST, "add {field}");
        }
        assert_eq!(call("PUT", "/v1/jobs/j", true, json!({ "cwd": "/tmp/پروژه\u{200c}ها" })).await.0, StatusCode::OK);
        let (st, _) = call("PUT", "/v1/jobs/j", true, json!({ "env": { "A\nB": "1" } })).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        // A job stored before the check: it runs, can be edited into a valid one and removed.
        let cwd = d.path().join("a\u{200b}b");
        std::fs::create_dir(&cwd).unwrap();
        let mut j = Job::load(&hub.store, "j").unwrap();
        j.state = JobState::Enabled;
        j.cwd = Some(cwd.to_str().unwrap().into());
        j.env.insert("A\nB".into(), "1".into());
        j.save(&hub.store).unwrap();
        assert_eq!(call("POST", "/v1/jobs/j/run", true, json!({})).await.0, StatusCode::OK);
        let fix = json!({ "cwd": "", "envRemove": ["A\nB"] });
        assert_eq!(call("PUT", "/v1/jobs/j", true, fix).await.0, StatusCode::OK);
        assert_eq!(call("DELETE", "/v1/jobs/j", true, json!({})).await.0, StatusCode::OK);
        // Off and on is no way around the approval.
        call("POST", "/v1/jobs", false, json!({ "name": "p", "schedule": { "every": "1h" }, "cmd": ["/bin/true"] })).await;
        assert_eq!(call("POST", "/v1/jobs/p/disable", true, json!({})).await.0, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn a_channel_write_never_replaces_or_revives_another() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().to_path_buf()).unwrap();
        let mut sec = Secrets::default();
        auth::ensure(&store, &mut sec).unwrap();
        let owner = std::fs::read_to_string(d.path().join("owner.token")).unwrap();
        let hub = Hub::new(store, "t".into(), Config::default(), sec);
        let app = router(hub.clone(), true);
        let put = |body: Value| {
            let req = Request::put("/v1/channels/phone").header(AUTHORIZATION, format!("Bearer {owner}")).body(Body::from(body.to_string())).unwrap();
            let app = app.clone();
            async move { app.oneshot(req).await.unwrap().status() }
        };
        assert_eq!(put(json!({ "kind": "telegram", "expect": "there", "level": "error" })).await, StatusCode::NOT_FOUND);
        assert!(hub.config.read().unwrap().channels.is_empty());
        assert_eq!(put(json!({ "kind": "telegram", "expect": "new", "chatId": "1", "secret": "first" })).await, StatusCode::OK);
        assert_eq!(put(json!({ "kind": "telegram", "expect": "new", "chatId": "2", "secret": "second" })).await, StatusCode::CONFLICT);
        assert_eq!(hub.config.read().unwrap().channels["phone"].chat_id.as_deref(), Some("1"));
        assert_eq!(hub.secrets.read().unwrap().get("channel.phone"), Some("first"));
        assert_eq!(put(json!({ "kind": "telegram", "expect": "there", "level": "error" })).await, StatusCode::OK);
    }
}
