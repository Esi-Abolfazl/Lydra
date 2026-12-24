//! The window's view of the hub: this Mac's lydrad (owner token) and the saved remote hosts (their own tokens),
//! through `hub::client`. Only lydrad writes the hub store; this module only calls the API (ADR 0002).
//! One `hub` command takes a named operation, so the hub client is compiled out in one place on Windows.
#[cfg(target_os = "macos")]
use crate::state::AppState;
use serde::Deserialize;
use serde_json::Value;
#[cfg(target_os = "macos")]
use tauri::Manager;
use tauri::AppHandle;

/// The settings key of this Mac's lydrad. Host names are `[a-z0-9-]`, so it never collides.
#[cfg(target_os = "macos")]
pub const LOCAL: &str = ".";

// No `Debug`: the variants carry tokens and secret values.
#[derive(Deserialize)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Op {
    /// The saved hosts, this Mac first, with no call to any of them.
    Machines,
    /// One host's status, so a sleeping host holds up no other.
    MachineStatus { host: Option<String> },
    /// Notifications after `after` (all when unset), newest last.
    History { host: Option<String>, after: Option<String> },
    Jobs { host: Option<String> },
    /// `approve`, `enable`, `disable`, `run`, `stop` or `remove`. `approve` carries the spec hash the owner reviewed.
    JobAct { host: Option<String>, name: String, act: String, spec_hash: Option<String> },
    /// An owner edit: a `PUT /v1/jobs/{n}` patch. It applies at once and drops a waiting change.
    EditJob { host: Option<String>, name: String, patch: Value },
    /// `approve` or `dismiss` a pending change, with the change hash the owner reviewed.
    ChangeAct { host: Option<String>, name: String, act: String, change_hash: Option<String> },
    /// Agent apps with a token on `host`.
    Agents { host: Option<String> },
    AddAgent { host: Option<String>, name: String, slug: Option<String> },
    RevokeAgent { host: Option<String>, slug: String },
    /// This Mac only: creates the app's token when missing, then returns its MCP setup text.
    AgentSetup { slug: String, name: String },
    JobLog { host: Option<String>, name: String },
    Config { host: Option<String> },
    Channels { host: Option<String> },
    /// Creates or updates one channel. `body` may carry a write-only `secret`.
    PutChannel { host: Option<String>, name: String, body: Value },
    DeleteChannel { host: Option<String>, name: String },
    TestChannel { host: Option<String>, name: String },
    /// `key` is listed even when that machine has not seen it yet.
    Sources { host: Option<String>, key: Option<String> },
    /// `state` is `on`, `off` or `default`.
    SetSource { host: Option<String>, source: String, channel: String, state: String },
    /// Reads a new host's certificate fingerprint. Sends no token.
    ProbeHost { url: String },
    /// `replace` swaps the saved entry of that name, only after the machine took the new token.
    AddHost { name: String, url: String, token: String, fingerprint: String, #[serde(default)] replace: bool },
    RemoveHost { name: String },
    /// Marks every notification up to `id` read on `host`.
    MarkRead { host: Option<String>, id: String },
    /// Marks one notification read without moving the watermark.
    MarkNoteRead { host: Option<String>, id: String },
    /// Deletes notifications on `host`. Returns `{"removed": n}`.
    DeleteNotes { host: Option<String>, ids: Vec<String> },
    /// Adopted launchd jobs: the picked labels, their details and the labels that can be picked.
    Adopted,
    SetAdopted { labels: Vec<String> },
    AdoptedAct { label: String, act: String },
    AdoptedLog { label: String },
    Sessions,
    StopSession { pid: u32, start: f64 },
    InstallDaemon,
    /// Reveals a local notification's `open_path` in Finder. Absolute paths only. It never opens or runs the file.
    OpenPath { path: String },
}

#[tauri::command]
pub async fn hub(app: AppHandle, op: Op) -> Result<Value, String> {
    #[cfg(target_os = "macos")]
    {
        imp::run(&app, op).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, op);
        Err("The background hub runs on macOS only.".into())
    }
}

#[cfg(target_os = "macos")]
fn settings_key(host: &Option<String>) -> String {
    host.clone().unwrap_or_else(|| LOCAL.into())
}

#[cfg(target_os = "macos")]
mod imp {
    use super::*;
    use hub::client::{Client, ClientErr};
    use hub::hosts;
    use hub::store::{self, Store};
    use serde_json::json;
    use std::time::Duration;

    /// The window waits this long for one host; the client's own timeout is longer, for the CLI.
    const STATUS_WAIT: Duration = Duration::from_secs(5);
    /// The API version this window speaks.
    const API: u64 = 1;

    fn local_store() -> Result<Store, String> {
        let root = store::root(std::env::consts::OS, &|k| std::env::var(k).ok())?;
        Store::new(root).map_err(|e| e.to_string())
    }

    fn client(host: &Option<String>) -> Result<Client, String> {
        match host {
            None => Client::local(&local_store()?, &hub::client::Who::Owner).map_err(|e| msg(&e)),
            Some(name) => {
                let all = hosts::load()?;
                let h = all.iter().find(|h| &h.name == name).ok_or_else(|| format!("No machine named {name}."))?;
                Client::remote(h).map_err(|e| msg(&e))
            }
        }
    }

    /// Window wording for a client error. The CLI keeps its own (`ClientErr` Display).
    fn msg(e: &ClientErr) -> String {
        match e {
            ClientErr::Down => "The background hub isn't running.".into(),
            ClientErr::Pin => "The machine presented a different certificate. Lydra stopped talking to it.".into(),
            ClientErr::Status(401, _) => "The machine refused this token.".into(),
            ClientErr::Status(403, _) => "This needs the machine's owner token.".into(),
            ClientErr::Status(409, k) if k == "not-enabled" => "Approve or enable the job first.".into(),
            ClientErr::Status(409, k) if k == "already-running" => "The job is already running.".into(),
            ClientErr::Status(409, k) if k == "not-running" => "The job is not running.".into(),
            ClientErr::Status(409, k) if k == "changed" => "This job changed. Check it again.".into(),
            ClientErr::Status(409, k) if k == "pending" => "Approve the job first.".into(),
            ClientErr::Status(400, k) if k == "invalid-name" => "Use 1 to 40 characters.".into(),
            ClientErr::Status(400, k) if k == "invalid-slug" => "Use at least one letter or digit in the name.".into(),
            ClientErr::Status(404, k) if k == "no-change" => "This change is gone.".into(),
            ClientErr::Status(404, k) if k == "no-such-app" => "That app has no token.".into(),
            ClientErr::Status(404, _) => "This job no longer exists.".into(),
            ClientErr::Status(c, k) => format!("The machine answered with an error ({c}, {k})."),
            ClientErr::Net(k) if k == "timeout" => "The machine did not answer in time.".into(),
            ClientErr::Net(_) => "Could not reach the machine.".into(),
            ClientErr::Invalid(m) => m.to_string(),
        }
    }

    /// One host's status line. `state`: online, down, offline, pin, refused, mismatch or error.
    async fn machine(name: Option<String>, url: Option<String>, fingerprint: Option<String>) -> Value {
        let base = json!({ "name": name, "url": url, "fingerprint": fingerprint });
        let c = match client(&name) {
            Ok(c) => c,
            Err(e) => return merge(base, json!({ "state": if name.is_none() { "down" } else { "error" }, "error": e })),
        };
        let r = tokio::time::timeout(STATUS_WAIT, c.status()).await;
        let st = match r {
            Err(_) => return merge(base, json!({ "state": "offline", "error": "The machine did not answer in time." })),
            Ok(Ok(v)) => v,
            Ok(Err(e)) => {
                let state = match &e {
                    ClientErr::Down => "down",
                    ClientErr::Pin => "pin",
                    ClientErr::Status(401, _) => "refused",
                    ClientErr::Net(_) => "offline",
                    _ => "error",
                };
                return merge(base, json!({ "state": state, "error": msg(&e) }));
            }
        };
        let api = st["apiVersion"].as_u64().unwrap_or(0);
        merge(
            base,
            json!({
                "state": if api == API { "online" } else { "mismatch" },
                "version": st["version"],
                "apiVersion": api,
                "uptime": st["uptime"],
                "owner": st["scope"] == "owner",
            }),
        )
    }

    fn merge(mut a: Value, b: Value) -> Value {
        if let (Some(a), Value::Object(b)) = (a.as_object_mut(), b) {
            a.extend(b);
        }
        a
    }

    fn adopted_labels(app: &AppHandle) -> Vec<String> {
        app.state::<AppState>().settings.lock().unwrap().adopted_labels.clone()
    }

    fn agents_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
        Ok(app.path().home_dir().map_err(|_| "no home folder")?.join("Library/LaunchAgents"))
    }

    pub async fn run(app: &AppHandle, op: Op) -> Result<Value, String> {
        let e = |e: ClientErr| msg(&e);
        // lydrad older than the channel endpoints answers 404 with no error code.
        // Channel names and source ids use `valid_source`, which allows dots and underscores.
        let key = |k: &str| {
            if hub::api::valid_source(k) && k != "." && k != ".." { Ok(()) } else { Err("Lydra can't use this name.".to_string()) }
        };
        let rule = |k: &str| if hub::routes::valid_key(k) && k != "." && k != ".." { Ok(()) } else { Err("Lydra can't use this name.".to_string()) };
        let chan = |x: ClientErr| match x {
            ClientErr::Status(404, k) if k == "no-such-channel" => "This channel no longer exists.".to_string(),
            ClientErr::Status(404, k) if k == "error" => "Update lydrad on this machine to manage channels.".to_string(),
            ClientErr::Status(409, k) if k == "channel-exists" => "A channel with that name already exists.".to_string(),
            ClientErr::Status(400, k) if k == "kind-fixed" => "You can't change a channel's kind. Add a new channel instead.".to_string(),
            ClientErr::Status(400, k) if k == "unsupported-kind" => "This machine can't use that kind of channel.".to_string(),
            ClientErr::Status(400, k) if k == "invalid-url" => "Use an http:// or https:// address.".to_string(),
            x => msg(&x),
        };
        // A lydrad older than 0.3.0 has no edit or change routes: 405, or 404 with no error code.
        let edit = |e: ClientErr| match e {
            ClientErr::Status(405, _) => "Update lydrad on this machine to 0.3.0 to edit jobs.".to_string(),
            ClientErr::Status(404, k) if k == "error" => "Update lydrad on this machine to 0.3.0 to edit jobs.".to_string(),
            e => msg(&e),
        };
        match op {
            Op::Machines => {
                let mut out = vec![json!({ "name": null, "url": null, "fingerprint": null })];
                // A list that cannot be read is said beside This Mac, which never depends on it.
                let hosts_error = match hosts::load() {
                    Ok(list) => {
                        out.extend(list.into_iter().map(|h| json!({ "name": h.name, "url": h.url, "fingerprint": h.fingerprint })));
                        None
                    }
                    Err(e) => Some(e.to_string()),
                };
                let state = app.state::<AppState>();
                let (last_read, read_ids) = {
                    let s = state.settings.lock().unwrap();
                    (s.last_read.clone(), s.read_ids.clone())
                };
                Ok(json!({ "machines": out, "lastRead": last_read, "readIds": read_ids, "daemon": crate::daemon::status(), "hostsError": hosts_error }))
            }
            Op::MachineStatus { host: None } => Ok(machine(None, None, None).await),
            Op::MachineStatus { host: Some(name) } => {
                let h = hosts::load()?.into_iter().find(|h| h.name == name).ok_or_else(|| format!("No machine named {name}."))?;
                Ok(machine(Some(h.name), Some(h.url), Some(h.fingerprint)).await)
            }
            Op::History { host, after } => client(&host)?.history_after(after.as_deref()).await.map_err(e),
            Op::Jobs { host } => client(&host)?.job_list().await.map_err(e),
            Op::JobAct { host, name, act, spec_hash } => {
                let c = client(&host)?;
                hub::client::seg(&name).map_err(e)?;
                let path = |a: &str| format!("/v1/jobs/{name}/{a}");
                match act.as_str() {
                    "approve" => {
                        let h = spec_hash.ok_or("Update lydrad on this machine to 0.3.0 to approve jobs.")?;
                        c.post(&path("approve"), json!({ "specHash": h })).await.map_err(e)
                    }
                    "enable" | "disable" | "run" | "stop" => c.post(&path(&act), json!({})).await.map_err(e),
                    "remove" => c.job_remove(&name).await.map_err(e),
                    _ => Err("Lydra doesn't know this action.".into()),
                }
            }
            Op::EditJob { host, name, patch } => {
                hub::client::seg(&name).map_err(e)?;
                client(&host)?.put(&format!("/v1/jobs/{name}"), patch).await.map_err(edit)
            }
            Op::ChangeAct { host, name, act, change_hash } => {
                hub::client::seg(&name).map_err(e)?;
                let c = client(&host)?;
                match act.as_str() {
                    "approve" => {
                        let h = change_hash.ok_or("Reload the job and approve again.")?;
                        c.post(&format!("/v1/jobs/{name}/change/approve"), json!({ "changeHash": h })).await.map_err(edit)
                    }
                    "dismiss" => {
                        // A hash is hex, so the query needs no encoding. An older lydrad ignores it.
                        let q = change_hash.map(|h| format!("?changeHash={h}")).unwrap_or_default();
                        c.delete(&format!("/v1/jobs/{name}/change{q}")).await.map_err(edit)
                    }
                    _ => Err("Lydra doesn't know this action.".into()),
                }
            }
            Op::Agents { host } => client(&host)?.get("/v1/agents").await.map_err(e),
            Op::AddAgent { host, name, slug } => {
                // The token in the reply is for a remote setup; the window never shows or keeps it.
                let mut r = client(&host)?.post("/v1/agents", json!({ "name": name, "slug": slug })).await.map_err(|x| match x {
                    ClientErr::Status(409, k) if k == "exists" => "An app with this name is already on the list.".to_string(),
                    x => msg(&x),
                })?;
                if let Some(o) = r.as_object_mut() {
                    o.remove("token");
                }
                Ok(r)
            }
            Op::RevokeAgent { host, slug } => {
                if !hub::jobs::valid_name(&slug) {
                    return Err("Choose an app from the list.".into());
                }
                client(&host)?.delete(&format!("/v1/agents/{slug}")).await.map_err(e)
            }
            Op::AgentSetup { slug, name } => {
                if !hub::jobs::valid_name(&slug) {
                    return Err("Choose an app from the list.".into());
                }
                let c = client(&None)?;
                match c.post("/v1/agents", json!({ "name": name, "slug": slug })).await {
                    Ok(_) | Err(ClientErr::Status(409, _)) => {}
                    Err(x) => return Err(msg(&x)),
                }
                let home = app.path().home_dir().map_err(|_| "no home folder")?;
                Ok(json!(hub::setup::agent_setup(&hub::setup::cli_path(&home), &slug)))
            }
            Op::JobLog { host, name } => client(&host)?.job_log(&name, Some(20)).await.map_err(e),
            Op::Config { host } => client(&host)?.get("/v1/config").await.map_err(e),
            Op::Channels { host } => client(&host)?.get("/v1/channels").await.map_err(chan),
            Op::PutChannel { host, name, body } => {
                key(&name)?;
                client(&host)?.put(&format!("/v1/channels/{name}"), body).await.map_err(chan)
            }
            Op::DeleteChannel { host, name } => {
                key(&name)?;
                client(&host)?.delete(&format!("/v1/channels/{name}")).await.map_err(chan)
            }
            Op::TestChannel { host, name } => {
                key(&name)?;
                client(&host)?.post(&format!("/v1/channels/{name}/test"), json!({})).await.map_err(chan)
            }
            Op::Sources { host, key: k } => {
                let q = match k {
                    Some(k) => { rule(&k)?; format!("?key={k}") }
                    None => String::new(),
                };
                client(&host)?.get(&format!("/v1/sources{q}")).await.map_err(chan)
            }
            Op::SetSource { host, source, channel, state } => {
                rule(&source)?;
                key(&channel)?;
                client(&host)?.put(&format!("/v1/sources/{source}/{channel}"), json!({ "state": state })).await.map_err(chan)
            }
            Op::ProbeHost { url } => {
                if !url.starts_with("https://") {
                    return Err("Use an https:// address.".into());
                }
                let (fp, name) = hub::client::fetch_fingerprint(&url).await.map_err(|_| {
                    format!("Could not reach {url}. Check the address and that lydrad runs there.")
                })?;
                Ok(json!({ "fingerprint": fp, "host": name }))
            }
            Op::AddHost { name, url, token, fingerprint, replace } => {
                let h = hosts::Host { name: name.clone(), url, fingerprint, token: token.trim().to_string() };
                hosts::validate(&h)?;
                if !replace && hosts::load()?.iter().any(|x| x.name == name) {
                    return Err(format!("A machine named {name} already exists."));
                }
                // The token goes out only through the client pinned to the fingerprint the user confirmed.
                match Client::remote(&h).map_err(e)?.status().await {
                    Ok(_) => {}
                    Err(ClientErr::Pin) => {
                        return Err("This fingerprint does not match the machine. Nothing was saved.".into())
                    }
                    Err(x) => return Err(msg(&x)),
                }
                hosts::add(h)?;
                Ok(json!({ "added": name }))
            }
            Op::RemoveHost { name } => {
                hosts::remove(&name)?;
                let state = app.state::<AppState>();
                state.edit_settings(|s| {
                    s.last_read.remove(&name);
                    s.read_ids.remove(&name);
                })?;
                Ok(json!({}))
            }
            Op::MarkRead { host, id } => {
                if !hub::client::valid_history_id(&id) {
                    return Err("invalid notification id".into());
                }
                let state = app.state::<AppState>();
                state.edit_settings(|s| {
                    // IDs sort by time: never move the watermark back.
                    let k = settings_key(&host);
                    if s.last_read.get(&k).is_none_or(|old| *old < id) {
                        s.last_read.insert(k.clone(), id.clone());
                    }
                    let w = s.last_read.get(&k).cloned().unwrap_or_default();
                    if let Some(v) = s.read_ids.get_mut(&k) {
                        v.retain(|i| *i > w);
                        if v.is_empty() {
                            s.read_ids.remove(&k);
                        }
                    }
                })?;
                Ok(json!({}))
            }
            Op::MarkNoteRead { host, id } => {
                if !hub::client::valid_history_id(&id) {
                    return Err("invalid notification id".into());
                }
                let k = settings_key(&host);
                let state = app.state::<AppState>();
                state.edit_settings(|s| {
                    let above = s.last_read.get(&k).is_none_or(|w| *w < id);
                    let v = s.read_ids.entry(k.clone()).or_default();
                    if above && !v.contains(&id) {
                        v.push(id);
                    }
                    if v.is_empty() {
                        s.read_ids.remove(&k);
                    }
                })?;
                Ok(json!({}))
            }
            Op::DeleteNotes { host, ids } => {
                let r = client(&host)?.delete_notes(&ids).await.map_err(|x| match x {
                    ClientErr::Status(404, _) => "Update Lydra on that machine to delete notifications.".to_string(),
                    x => msg(&x),
                })?;
                if let (Some(name), Ok(here)) = (&host, client(&None)) {
                    // The copies this Mac relayed go too. Best effort: the notification itself is gone, and the window never lists a copy.
                    let all = here.history_after(None).await.unwrap_or_default();
                    let copies: Vec<String> = all.as_array().into_iter().flatten()
                        .filter(|e| e["via"]["host"] == name.as_str() && ids.iter().any(|i| e["via"]["id"] == i.as_str()))
                        .filter_map(|e| Some(e["id"].as_str()?.to_string()))
                        .collect();
                    if !copies.is_empty() {
                        let _ = here.delete_notes(&copies).await;
                    }
                }
                let k = settings_key(&host);
                let state = app.state::<AppState>();
                state.edit_settings(|s| {
                    if let Some(v) = s.read_ids.get_mut(&k) {
                        v.retain(|i| !ids.contains(i));
                        if v.is_empty() {
                            s.read_ids.remove(&k);
                        }
                    }
                })?;
                Ok(r)
            }
            Op::Adopted => {
                let dir = agents_dir(app)?;
                let labels = adopted_labels(app);
                let (cands, items) = tauri::async_runtime::spawn_blocking(move || {
                    (crate::adopt::candidates(&dir), crate::adopt::describe(&dir, &labels))
                })
                .await
                .map_err(|e| e.to_string())?;
                Ok(json!({ "candidates": cands, "items": items }))
            }
            Op::SetAdopted { labels } => {
                let dir = agents_dir(app)?;
                let known = tauri::async_runtime::spawn_blocking(move || crate::adopt::candidates(&dir))
                    .await
                    .map_err(|e| e.to_string())?;
                if let Some(bad) = crate::adopt::refused(&labels, &adopted_labels(app), &known) {
                    return Err(format!("{bad} is not a launchd job Lydra can adopt."));
                }
                let state = app.state::<AppState>();
                state.edit_settings(|s| s.adopted_labels = labels)?;
                Ok(json!({}))
            }
            Op::AdoptedAct { label, act } => {
                let labels = adopted_labels(app);
                match act.as_str() {
                    "run" => crate::adopt::run(&label, &labels)?,
                    "stop" => crate::adopt::stop(&label, &labels)?,
                    _ => return Err("Lydra doesn't know this action.".into()),
                }
                Ok(json!({}))
            }
            Op::AdoptedLog { label } => {
                let labels = adopted_labels(app);
                if !labels.contains(&label) {
                    return Err("That job is not adopted.".into());
                }
                let dir = agents_dir(app)?;
                let home = app.path().home_dir().map_err(|_| "no home folder")?;
                let a = crate::adopt::describe(&dir, &[label]).pop().ok_or("not found")?;
                Ok(json!({ "lines": crate::adopt::log_tail(&a, &home, 20)? }))
            }
            Op::Sessions => {
                let state = app.state::<AppState>();
                let accounts = state.accounts().unwrap_or_default();
                let root = state.default_root.clone();
                let r = tauri::async_runtime::spawn_blocking(move || {
                    crate::claude::sessions::live_sessions(&crate::claude::process::SysinfoSource, &accounts, &root)
                })
                .await
                .map_err(|e| e.to_string())?;
                // A detection error is shown as "unknown", never as "no sessions".
                r.map(|v| json!(v)).map_err(|_| "unknown".to_string())
            }
            Op::StopSession { pid, start } => {
                crate::system_ops::stop_session(pid, start)?;
                Ok(json!({}))
            }
            Op::OpenPath { path } => {
                // `-R` only reveals: an agent-supplied path must never launch an app or script. An absolute
                // path cannot be read as an option. Finder does the work, so Lydra reads nothing itself.
                if !path.starts_with('/') {
                    return Err("Only a full path can be shown.".into());
                }
                let home = app.path().home_dir().map_err(|_| "no home folder")?;
                if hub::jobs::is_protected(std::path::Path::new(&path), &home) {
                    return Err("This file is in a protected folder. Open it from Finder.".into());
                }
                let ok = std::process::Command::new("/usr/bin/open").arg("-R").arg(&path).status().is_ok_and(|s| s.success());
                ok.then(|| json!({})).ok_or_else(|| "Could not show it in Finder.".to_string())
            }
            Op::InstallDaemon => {
                let state = app.state::<AppState>();
                Ok(json!(crate::daemon::ensure(&|m| state.log(m))))
            }
        }
    }
}
