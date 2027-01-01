//! Setup through an agent (ADR 0002): the app tells the hub which settings exist, an agent asks for new values, and
//! only the owner's approval here applies them. A setting is added in the file of its group, under `setup/`.
mod app;
mod channels;
#[cfg(unix)]
mod review;
mod sync;

use crate::choices::CHOICES;
use crate::hub_view::{client_msg, local_client as owner, Op as HubOp};
use crate::state::AppState;
use crate::{commands, settings, tray_icon};
use hub::client::ClientErr;
use hub::setup_api::Changes;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_autostart::ManagerExt as _;

const CHANGED: &str = "The request changed. Check it again.";
const NOT_CLOSED: &str = "The settings are applied, but the request could not be closed. Dismiss it.";
const PARTLY: &str = "Some of it is already applied. Approve again, or change it in Lydra.";

/// One answer at a time: two approvals would undo each other. No publish runs while it is held.
static ANSWERING: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());
/// A change waits to be published.
static DIRTY: AtomicBool = AtomicBool::new(false);
/// The last list the hub took.
static SENT: tauri::async_runtime::Mutex<Option<String>> = tauri::async_runtime::Mutex::const_new(None);

fn option(id: &str, name: &str) -> Value {
    json!({ "id": id, "name": name })
}

/// The choices of `list` in `choices.json`, in its order.
fn named(list: &str) -> Vec<Value> {
    CHOICES[list].as_object().into_iter().flatten().filter_map(|(id, name)| Some(option(id, name.as_str()?))).collect()
}

/// One published setting. `more`: what its kind needs.
fn field(key: String, group: &str, label: &str, kind: &str, value: Value, help: &str, more: Value) -> Value {
    let mut f = json!({ "key": key, "group": group, "label": label, "kind": kind, "value": value, "help": help, "locked": null });
    if let (Some(f), Value::Object(more)) = (f.as_object_mut(), more) {
        f.extend(more);
    }
    f
}

/// A 409 here means the request was replaced.
fn hub_msg(e: &ClientErr) -> String {
    match e {
        ClientErr::Status(409, _) => CHANGED.into(),
        e => client_msg(e),
    }
}

/// How the close went. After an approval the settings are already applied: a 409 only says that a newer request waits.
fn closed(approved: bool, sent: Result<(), ClientErr>) -> Result<(), String> {
    match sent {
        Ok(()) => Ok(()),
        Err(ClientErr::Status(409, _)) if approved => Ok(()),
        Err(_) if approved => Err(NOT_CLOSED.into()),
        Err(e) => Err(hub_msg(&e)),
    }
}

#[tauri::command]
pub async fn setup_view() -> Result<Value, String> {
    owner()?.setup_show().await.map_err(|e| hub_msg(&e))
}

/// `seen`: the current values of the asked keys, as the window showed them.
#[tauri::command]
pub async fn setup_act(app: AppHandle, act: String, hash: String, seen: Changes) -> Result<(), String> {
    let _one = ANSWERING.lock().await;
    let result = match act.as_str() {
        "approve" => "approved",
        "dismiss" => "dismissed",
        _ => return Err("Choose approve or dismiss.".into()),
    };
    let hub = owner()?;
    let shown = hub.setup_show().await.map_err(|e| hub_msg(&e))?;
    if shown["waiting"]["hash"] != hash.as_str() {
        return Err(CHANGED.into());
    }
    let approved = result == "approved";
    if approved {
        let changes = serde_json::from_value(shown["waiting"]["changes"].clone()).map_err(|_| CHANGED)?;
        if let Err(e) = apply(&app, &changes, &seen).await {
            // So the window shows the current values.
            publish_all(&app).await;
            return Err(e);
        }
    }
    let sent = hub.post("/v1/setup/close", json!({ "hash": hash, "result": result })).await.map(drop);
    if approved {
        publish_all(&app).await;
    }
    closed(approved, sent)
}

/// The groups to read.
#[derive(Clone, Copy)]
struct Want {
    app: bool,
    sync: bool,
    channels: bool,
    review: bool,
    band: bool,
}

impl Want {
    const ALL: Want = Want { app: true, sync: true, channels: true, review: true, band: true };

    fn of(changes: &Changes) -> Want {
        let any = |prefix: &str| changes.keys().any(|k| k.starts_with(prefix));
        Want { app: any("app."), sync: any("sync."), channels: any("channels."), review: any("review."), band: any("band.") }
    }
}

/// What can be set now. A group that cannot be read leaves out its own settings only.
#[derive(Default)]
struct Now {
    fields: Vec<Value>,
    steps: Vec<String>,
    /// This computer's channels as the hub lists them.
    channels: Vec<Value>,
    /// The parts that did not answer, as an error names them.
    unread: Vec<&'static str>,
    #[cfg(unix)]
    view: Value,
    #[cfg(unix)]
    codex: Option<Vec<Value>>,
}

const ACCOUNTS: &str = "its accounts";
const CHANNELS: &str = "its channels";
const REVIEW: &str = "Retro";
#[cfg(unix)]
const BAND: &str = "band.enabled";

/// `view`: the review's view, when the caller just read it.
async fn read(handle: &AppHandle, want: Want, view: Option<Value>) -> Now {
    let mut now = Now::default();
    let state = handle.state::<AppState>();
    let mut s = state.settings.lock().unwrap().clone();
    if want.app {
        settings::reconcile(&mut s, handle.autolaunch().is_enabled().ok());
        now.fields = app::fields(&s, std::env::consts::OS, settings::login_available(cfg!(debug_assertions)), &tray_icon::STYLES.map(|(id, _)| id));
    }
    if want.sync {
        // The window's own names: it reads the frame files and the process table.
        let app = handle.clone();
        let (rows, error) = tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().status())
            .await
            .unwrap_or_else(|e| (vec![], Some(e.to_string())));
        if error.is_some() {
            now.unread.push(ACCOUNTS);
        }
        let members: Vec<sync::Member> = rows
            .iter()
            .filter(|a| a.kind == crate::claude::accounts::AccountKind::Claude)
            .map(|a| sync::Member { id: a.id.clone(), who: a.shown_name().into(), group: a.group.clone() })
            .collect();
        now.fields.extend(sync::fields(&members, &s, crate::sync::OS_SYNC));
    }
    if want.channels {
        let listed = crate::hub_view::hub(handle.clone(), HubOp::Channels { host: None }).await;
        match listed.ok().and_then(|v| v["channels"].as_array().cloned()) {
            Some(list) => {
                now.fields.extend(channels::fields(&list));
                if list.is_empty() {
                    now.steps.push("Add a channel in Channels.".to_string());
                }
                now.channels = list;
            }
            None => now.unread.push(CHANNELS),
        }
    }
    #[cfg(not(unix))]
    let _ = (view, want.review, want.band);
    #[cfg(unix)]
    if want.band {
        // Not offered while Claude Code is not here or does not answer.
        if let Some(on) = crate::tools::band(handle).await {
            now.fields.push(field(BAND.into(), "Lydra Band", "Lydra Band", "bool", json!(on),
                "Shows usage limits, cost and tests above the message box in Claude Code. Lydra installs it and keeps it up to date.", json!({})));
        }
    }
    #[cfg(unix)]
    if want.review {
        use crate::tools;
        let view = match view {
            Some(v) => Some(v),
            // An error: a development build without scratch folders.
            None => tools::run(handle, tools::Op::View).await.ok(),
        };
        if view.as_ref().is_none_or(review::unanswered) {
            now.unread.push(REVIEW);
        }
        if let Some(view) = view {
            now.codex = tools::codex_models(handle).await;
            let chatgpt_in = tools::codex_signed_in(handle).await == Some(true);
            let (more, what) = review::fields(&view, now.codex.as_deref(), chatgpt_in);
            now.fields.extend(more);
            now.steps.extend(what);
            now.view = view;
        }
    }
    now
}

fn value<'a>(fields: &'a [Value], key: &str) -> Option<&'a Value> {
    fields.iter().find(|f| f["key"] == key).map(|f| &f["value"])
}

/// True when what the owner saw is not what holds now: a current value, a setting that is gone, or who shares a
/// group the request touches.
fn moved(fields: &[Value], changes: &Changes, seen: &Changes) -> bool {
    let mut want = sync::context(fields, changes);
    for key in changes.keys() {
        let Some(now) = value(fields, key) else { return true };
        want.insert(key.clone(), now.clone());
    }
    want != *seen
}

/// `error`, and a word that part of the request holds now: a step before it wrote, or an asked value is current.
fn partly(fields: &[Value], changes: &Changes, done: usize, error: String) -> String {
    if done > 0 || changes.iter().any(|(k, v)| value(fields, k) == Some(v)) {
        format!("{error} {PARTLY}")
    } else {
        error
    }
}

/// One call of the window.
enum Step {
    Settings(settings::SettingsPatch),
    Environments(String, bool),
    Moves(Vec<(String, Option<String>)>),
    Channel(String, Value),
    #[cfg(unix)]
    Band(bool),
    #[cfg(unix)]
    Review(crate::tools::Op),
}

/// From what holds now, the request and what the owner saw: the calls that make the asked values true, or why not.
/// All of it is checked here, before the first write; the review's script checks the folders in its one write.
/// The order: app, sync, channels, and the review last, because it is the one that can fail outside Lydra. Every
/// value is absolute, so a second try is harmless.
fn plan(now: &Now, changes: &Changes, seen: &Changes) -> Result<Vec<Step>, String> {
    let want = Want::of(changes);
    for (asked, part) in [(want.sync, ACCOUNTS), (want.channels, CHANNELS), (want.review, REVIEW)] {
        if asked && now.unread.contains(&part) {
            return Err(format!("Lydra could not read {part}. Try again."));
        }
    }
    if moved(&now.fields, changes, seen) {
        return Err(CHANGED.into());
    }
    hub::setup_api::check(&now.fields, changes)?;
    let group = |prefix: &str| changes.iter().filter(|(k, _)| k.starts_with(prefix)).map(|(k, v)| (k.clone(), v.clone())).collect::<Changes>();
    let mut steps: Vec<Step> = app::patch(&group("app."))?.map(Step::Settings).into_iter().collect();
    steps.extend(sync::steps(&group("sync."))?);
    steps.extend(channels::steps(&now.channels, &group("channels."))?);
    let known = ["app.", "sync.", "channels."];
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut rest: Changes = changes.iter().filter(|(k, _)| !known.iter().any(|p| k.starts_with(p))).map(|(k, v)| (k.clone(), v.clone())).collect();
    #[cfg(unix)]
    if let Some(on) = rest.remove(BAND) {
        steps.push(Step::Band(on == true));
    }
    if !rest.is_empty() {
        #[cfg(unix)]
        {
            review::one_on(&now.fields, &rest)?;
            review::pair(&now.fields, &rest, now.codex.as_deref())?;
            steps.extend(review::ops(&now.view, &rest)?.into_iter().map(Step::Review));
        }
        #[cfg(not(unix))]
        return Err("Lydra Band and Retro work on macOS and Linux only.".into());
    }
    Ok(steps)
}

/// A call that takes a file lock or reads the process table stays off the async threads.
async fn blocking<T: Send + 'static>(app: &AppHandle, call: impl FnOnce(AppHandle) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || call(app)).await.map_err(|e| e.to_string())?
}

async fn run(app: &AppHandle, step: Step) -> Result<(), String> {
    match step {
        Step::Settings(patch) => {
            let asked = patch.open_at_login;
            let saved = blocking(app, |app| commands::update_settings(app.clone(), app.state(), patch)).await?;
            // The system can refuse the login item; the command only logs that.
            if asked.is_some_and(|on| on != saved.open_at_login) {
                return Err("Lydra could not change Open at login.".into());
            }
        }
        Step::Environments(group, on) => blocking(app, move |app| commands::set_group_environments(app.clone(), app.state(), group, on)).await?,
        Step::Moves(moves) => {
            blocking(app, move |app| commands::move_accounts(&app, &app.state(), &moves)).await?;
        }
        Step::Channel(name, body) => {
            crate::hub_view::hub(app.clone(), HubOp::PutChannel { host: None, name, body }).await?;
        }
        #[cfg(unix)]
        Step::Band(on) => crate::tools::set_band(app, on).await?,
        #[cfg(unix)]
        Step::Review(op) => {
            crate::tools::run(app, op).await?;
        }
    }
    Ok(())
}

async fn apply(app: &AppHandle, changes: &Changes, seen: &Changes) -> Result<(), String> {
    let want = Want::of(changes);
    let now = read(app, want, None).await;
    for (done, step) in plan(&now, changes, seen)?.into_iter().enumerate() {
        if let Err(e) = run(app, step).await {
            return Err(partly(&read(app, want, None).await.fields, changes, done, e));
        }
    }
    Ok(())
}

/// Sends the list to the local hub when it differs from the last one sent. False when there is something to try
/// again.
async fn send(app: &AppHandle, view: Option<Value>) -> bool {
    static FAILED: AtomicBool = AtomicBool::new(false);
    // Held over the read too, so an older reading never follows a newer one.
    let mut sent = SENT.lock().await;
    let now = read(app, Want::ALL, view).await;
    let answered = now.unread.is_empty();
    let body = json!({ "fields": now.fields, "steps": now.steps });
    let text = body.to_string();
    if sent.as_ref() == Some(&text) {
        return answered;
    }
    let done = match owner() {
        Ok(hub) => hub.put("/v1/setup", body).await.map(drop).map_err(|e| hub_msg(&e)),
        Err(e) => Err(e),
    };
    match done {
        Ok(()) => {
            *sent = Some(text);
            FAILED.store(false, Ordering::Relaxed);
            answered
        }
        Err(e) => {
            if !FAILED.swap(true, Ordering::Relaxed) {
                app.state::<AppState>().log(&format!("setup publish: {e}"));
            }
            false
        }
    }
}

/// The one publish of an approval, for all the changes it made.
async fn publish_all(app: &AppHandle) {
    DIRTY.store(false, Ordering::SeqCst);
    send(app, None).await;
}

/// After the window read the review. An approval that runs publishes at its end.
#[cfg(unix)]
pub async fn publish(app: &AppHandle, view: Value) {
    if ANSWERING.try_lock().is_ok() {
        send(app, Some(view)).await;
    }
}

/// After the window changed a setting, an account, a group or a channel. Calls that wait are one publish.
pub fn changed(app: &AppHandle) {
    if DIRTY.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        drop(ANSWERING.lock().await);
        if DIRTY.swap(false, Ordering::SeqCst) {
            send(&app, None).await;
        }
    });
}

/// When the local hub started, by its uptime. None while it does not answer.
async fn hub_started() -> Option<i64> {
    let up = owner().ok()?.status().await.ok()?["uptime"].as_i64()?;
    Some(crate::state::now_ms() / 1000 - up)
}

/// Publishes whenever the local hub starts to answer or was replaced: at start, after it is turned on, after an
/// update restarts it.
pub fn watch_hub(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let (mut seen, mut tries) = (None::<i64>, 0);
        loop {
            let started = hub_started().await;
            // A few seconds of rounding are the same hub.
            if started.is_some_and(|now| seen.is_none_or(|then| (now - then).abs() > 5)) {
                *SENT.lock().await = None;
                tries = 5;
            }
            seen = started;
            if started.is_some() && tries > 0 {
                drop(ANSWERING.lock().await);
                tries = if send(&app, None).await { 0 } else { tries - 1 };
            }
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
    });
}
