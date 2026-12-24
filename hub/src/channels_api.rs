//! Owner endpoints for channels and per-source exceptions (ADR 0004). Each write changes one
//! channel or one exception, so two views never overwrite each other.
use crate::api::{bad, internal, parse, valid_source, ApiErr, Res};
use crate::channels;
use crate::config::{differs, Channel, Config, Kind, MinLevel, Reach, Toggle};
use crate::core::Hub;
use crate::history::{self, Entry};
use crate::jobs::{Job, JobState};
use crate::routes;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::ops::Bound;
use std::sync::Arc;

#[derive(Serialize, Deserialize, Clone)]
struct TestResult {
    at: String,
    ok: bool,
    error: Option<String>,
}

fn load_tests(hub: &Hub) -> BTreeMap<String, TestResult> {
    std::fs::read_to_string(hub.store.channel_tests()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

// shortcut: a full parse of history.jsonl per request. The file is capped at 1 MB (history::MAX_BYTES),
// so this reads at most that; upgrade to an in-memory last-delivery index if the cap grows.
fn history_all(hub: &Hub) -> Vec<Entry> {
    history::read_after(&hub.store.history(), None, Bound::Unbounded).unwrap_or_default()
}

/// Clone, change, save, then swap in: a failed save leaves the running config as it was.
pub(crate) fn write_config(hub: &Hub, f: impl FnOnce(&mut Config) -> Result<(), ApiErr>) -> Result<Config, ApiErr> {
    let mut cur = hub.config.write().unwrap();
    let mut c = cur.clone();
    f(&mut c)?;
    c.normalize();
    c.save(&hub.store.config()).map_err(|_| internal())?;
    *cur = c.clone();
    Ok(c)
}

fn kind_name(k: Kind) -> &'static str {
    match k {
        Kind::Desktop => "desktop",
        Kind::Telegram => "telegram",
        Kind::Webhook => "webhook",
    }
}

fn supported(k: Kind) -> bool {
    k != Kind::Desktop || cfg!(target_os = "macos")
}

fn channel_json(hub: &Hub, name: &str, ch: &Channel, tests: &BTreeMap<String, TestResult>, hist: &[Entry]) -> Value {
    // The newest entry that actually tried this channel; a level skip is not a delivery.
    let last = hist
        .iter()
        .rev()
        .find_map(|e| e.delivered.get(name).filter(|v| !v.starts_with("skipped:level")).map(|v| (e, v)))
        .map(|(e, v)| json!({ "at": e.ts, "ok": v == "ok", "error": v.strip_prefix("error:") }));
    let mut v = json!(ch);
    v["name"] = json!(name);
    v["secret"] = json!(hub.secrets.read().unwrap().get(&format!("channel.{name}")).is_some());
    v["lastTest"] = json!(tests.get(name));
    v["lastDelivery"] = json!(last);
    // Every source with a stored exception for this channel, inactive ones too: removing the channel drops them all.
    let stored: Vec<String> = hub.config.read().unwrap().sources.iter().filter(|(_, m)| m.contains_key(name)).map(|(k, _)| k.clone()).collect();
    v["storedFor"] = json!(stored);
    v
}

/// `GET /v1/channels`: the channels, and which kinds this host can create.
pub async fn list(State(hub): State<Arc<Hub>>) -> Res {
    let cfg = hub.config.read().unwrap().clone();
    let (tests, hist) = (load_tests(&hub), history_all(&hub));
    let channels: Vec<Value> = cfg.channels.iter().map(|(n, c)| channel_json(&hub, n, c, &tests, &hist)).collect();
    let kinds: Vec<&str> = [Kind::Desktop, Kind::Telegram, Kind::Webhook].into_iter().filter(|k| supported(*k)).map(kind_name).collect();
    Ok(Json(json!({ "channels": channels, "kinds": kinds })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Expect {
    New,
    There,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PutChannel {
    kind: Kind,
    /// `new` refuses a channel that exists, `there` one that is gone. Absent allows both.
    expect: Option<Expect>,
    default: Option<Reach>,
    level: Option<MinLevel>,
    /// An empty string clears the field; absent keeps it.
    chat_id: Option<String>,
    url: Option<String>,
    /// Write-only, saved as `channel.<name>`. An empty string removes it; absent keeps it.
    secret: Option<String>,
}

/// `PUT /v1/channels/{name}`: creates the channel, or updates the fields sent. The kind is fixed after create.
pub async fn put(State(hub): State<Arc<Hub>>, Path(name): Path<String>, body: Bytes) -> Res {
    let b: PutChannel = parse(&body)?;
    let opt = |s: &Option<String>, max: usize| s.as_ref().is_none_or(|v| v.chars().count() <= max && !v.chars().any(char::is_control));
    if !valid_source(&name) || name.len() > 40 || !opt(&b.chat_id, 100) || !opt(&b.url, 2048) || !opt(&b.secret, 512) {
        return Err(bad("invalid-channel"));
    }
    if b.url.as_deref().is_some_and(|u| !u.is_empty() && !u.starts_with("http://") && !u.starts_with("https://")) {
        return Err(bad("invalid-url"));
    }
    let keep_or = |new: Option<String>, old: Option<String>| match new {
        Some(v) if v.is_empty() => None,
        Some(v) => Some(v),
        None => old,
    };
    // Config first, then secrets, always in this order.
    write_config(&hub, |c| {
        match c.channels.get_mut(&name) {
            Some(_) if matches!(b.expect, Some(Expect::New)) => return Err(ApiErr::new(StatusCode::CONFLICT, "channel-exists")),
            None if matches!(b.expect, Some(Expect::There)) => return Err(ApiErr::new(StatusCode::NOT_FOUND, "no-such-channel")),
            Some(ch) => {
                if ch.kind != b.kind {
                    return Err(bad("kind-fixed"));
                }
                ch.default = b.default.unwrap_or(ch.default);
                ch.level = b.level.unwrap_or(ch.level);
                ch.chat_id = keep_or(b.chat_id.clone(), ch.chat_id.take());
                ch.url = keep_or(b.url.clone(), ch.url.take());
            }
            None => {
                if !supported(b.kind) {
                    return Err(bad("unsupported-kind"));
                }
                let ch = Channel {
                    kind: b.kind,
                    default: b.default.unwrap_or_default(),
                    level: b.level.unwrap_or_default(),
                    chat_id: keep_or(b.chat_id.clone(), None),
                    url: keep_or(b.url.clone(), None),
                };
                c.channels.insert(name.clone(), ch);
            }
        }
        Ok(())
    })?;
    if let Some(v) = &b.secret {
        let mut s = hub.secrets.write().unwrap();
        let key = format!("channel.{name}");
        if v.is_empty() {
            s.values.remove(&key);
        } else {
            s.set(&key, v);
        }
        s.save(&hub.store.secrets()).map_err(|_| internal())?;
    }
    let ch = hub.config.read().unwrap().channels[&name].clone();
    Ok(Json(channel_json(&hub, &name, &ch, &load_tests(&hub), &history_all(&hub))))
}

/// `DELETE /v1/channels/{name}`: the channel, its secret, its test result and every exception for it.
pub async fn remove(State(hub): State<Arc<Hub>>, Path(name): Path<String>) -> Res {
    write_config(&hub, |c| c.channels.remove(&name).map(|_| ()).ok_or_else(|| ApiErr::new(StatusCode::NOT_FOUND, "no-such-channel")))?;
    {
        let mut s = hub.secrets.write().unwrap();
        if s.values.remove(&format!("channel.{name}")).is_some() {
            s.save(&hub.store.secrets()).map_err(|_| internal())?;
        }
    }
    let _g = hub.tests.lock().unwrap();
    let mut t = load_tests(&hub);
    if t.remove(&name).is_some() {
        save_tests(&hub, &t);
    }
    Ok(Json(json!({ "removed": true })))
}

fn save_tests(hub: &Hub, t: &BTreeMap<String, TestResult>) {
    let data = serde_json::to_vec_pretty(t).unwrap_or_default();
    if let Err(e) = crate::store::write_atomic(&hub.store.channel_tests(), &data) {
        hub.log(&format!("channel-tests write failed: {:?}", e.kind()));
    }
}

/// `POST /v1/channels/{name}/test`: one test to this channel, ignoring rules and level.
/// It is not written to history. The result is stored as the channel's `lastTest`.
pub async fn test(State(hub): State<Arc<Hub>>, Path(name): Path<String>) -> Res {
    let (ch, secret) = {
        let ch = hub.config.read().unwrap().channels.get(&name).cloned().ok_or_else(|| ApiErr::new(StatusCode::NOT_FOUND, "no-such-channel"))?;
        (ch, hub.secrets.read().unwrap().get(&format!("channel.{name}")).map(String::from))
    };
    let e = history::new_entry(None, chrono::Utc::now(), &hub.host, "lydrad", "Lydra test", "If you can read this, the channel works.", None, None);
    let r = channels::deliver(&hub.http, &ch, secret.as_deref(), &e).await;
    let res = TestResult { at: e.ts.clone(), ok: r.is_ok(), error: r.err() };
    let _g = hub.tests.lock().unwrap();
    let mut t = load_tests(&hub);
    t.insert(name, res.clone());
    save_tests(&hub, &t);
    Ok(Json(json!(res)))
}

#[derive(Deserialize)]
pub struct SourcesQuery {
    /// Lists this key too: a job on another machine has no entry here before its first notice.
    key: Option<String>,
}

/// `GET /v1/sources`: every rule key the owner can set exceptions for, with what it does now.
pub async fn sources(State(hub): State<Arc<Hub>>, Query(q): Query<SourcesQuery>) -> Res {
    #[derive(Default)]
    struct Seen {
        job: Option<String>,
        pending: bool,
    }
    let cfg = hub.config.read().unwrap().clone();
    let mut keys: BTreeMap<String, Seen> = BTreeMap::new();
    for (j, _) in Job::list(&hub.store) {
        let s = keys.entry(format!("job.{}", j.name)).or_default();
        (s.job, s.pending) = (Some(j.name.clone()), j.state == JobState::Pending);
    }
    for e in history_all(&hub) {
        keys.entry(routes::rule_key(&e)).or_default();
    }
    for k in cfg.sources.keys() {
        keys.entry(k.clone()).or_default();
    }
    keys.entry("lydrad".into()).or_default();
    if let Some(k) = q.key {
        if !routes::valid_key(&k) {
            return Err(bad("invalid-source"));
        }
        keys.entry(k).or_default();
    }
    let out: Vec<Value> = keys
        .into_iter()
        .map(|(key, s)| {
            // The stored list can hold exceptions a default change made inactive; the window gets the active ones.
            let ex: BTreeMap<&String, &Toggle> = cfg
                .sources
                .get(&key)
                .into_iter()
                .flatten()
                .filter(|(n, t)| cfg.channels.get(*n).is_some_and(|c| differs(c, **t)))
                .collect();
            let chans: Vec<Value> = cfg
                .channels
                .iter()
                .map(|(n, c)| {
                    let hit = routes::serves(&cfg, &key, n);
                    let off = ex.get(n) == Some(&&Toggle::Off);
                    json!({ "name": n, "sends": hit.is_some(), "reason": hit.unwrap_or(if off { "off" } else { "default" }), "level": c.level, "default": c.default })
                })
                .collect();
            json!({
                "source": key,
                "job": s.job,
                "pending": s.pending,
                // Removable only with active exceptions, so it also sits under Changed; a history-only `job.` key is a plain row.
                "orphan": key.starts_with("job.") && !key.contains('@') && s.job.is_none() && !ex.is_empty(),
                "exceptions": ex,
                "channels": chans,
            })
        })
        .collect();
    Ok(Json(json!(out)))
}

#[derive(Deserialize)]
struct SourceState {
    state: String,
}

/// `PUT /v1/sources/{source}/{channel}` with `{"state": "on" | "off" | "default"}`.
pub async fn set_source(State(hub): State<Arc<Hub>>, Path((source, channel)): Path<(String, String)>, body: Bytes) -> Res {
    let b: SourceState = parse(&body)?;
    let t = match b.state.as_str() {
        "on" => Some(Toggle::On),
        "off" => Some(Toggle::Off),
        "default" => None,
        _ => return Err(bad("invalid-state")),
    };
    if !routes::valid_key(&source) {
        return Err(bad("invalid-source"));
    }
    let c = write_config(&hub, |c| {
        if !c.channels.contains_key(&channel) {
            return Err(ApiErr::new(StatusCode::NOT_FOUND, "no-such-channel"));
        }
        c.set_exception(&source, &channel, t);
        Ok(())
    })?;
    Ok(Json(json!({ "source": source, "stored": c.sources.get(&source).cloned().unwrap_or_default() })))
}
