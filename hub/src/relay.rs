//! Sends the notifications of the owner's other machines through this machine's channels (ADR 0004).
//! This side pulls: a job machine needs no channel and no way to reach back, and what it recorded
//! while this machine slept is sent after the wake.
use crate::client::{normalise, Client};
use crate::core::Hub;
use crate::history::Entry;
use crate::hosts::{self, Host};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const EVERY: Duration = Duration::from_secs(15);

/// Certificate fingerprint to the last history ID handled. The fingerprint, not the name, is the
/// machine: a reinstalled one counts its IDs from new. Empty means its history was empty.
type Cursors = Arc<Mutex<BTreeMap<String, String>>>;

fn load(hub: &Hub) -> Cursors {
    let map = match std::fs::read_to_string(hub.store.relay()) {
        Ok(s) => serde_json::from_str(&s).unwrap_or_else(|_| {
            hub.log("relay.json is not valid: machines start again from their newest notification");
            BTreeMap::new()
        }),
        Err(_) => BTreeMap::new(),
    };
    Arc::new(Mutex::new(map))
}

fn advance(hub: &Hub, cursors: &Cursors, key: &str, id: String) {
    let mut c = cursors.lock().unwrap();
    c.insert(key.to_string(), id);
    let data = serde_json::to_vec_pretty(&*c).unwrap_or_default();
    if let Err(e) = crate::store::write_atomic(&hub.store.relay(), &data) {
        hub.log(&format!("relay.json write failed: {:?}", e.kind()));
    }
}

/// Handles what one machine sent. The first contact only marks the place: its old notifications are
/// not news. The cursor moves after each delivery, so a crash can repeat one but never skip one.
async fn take(hub: &Hub, cursors: &Cursors, h: &Host, entries: Vec<Entry>) {
    let key = normalise(&h.fingerprint);
    let cur = cursors.lock().unwrap().get(&key).cloned();
    let Some(cur) = cur else {
        return advance(hub, cursors, &key, entries.into_iter().map(|e| e.id).max().unwrap_or_default());
    };
    for e in entries.into_iter().filter(|e| e.id > cur) {
        let id = e.id.clone();
        // A copy that machine relayed itself goes no further: two machines that watch each other would loop.
        if e.via.is_none() {
            // A failed history write is logged there. The channels already have the notice, so do not send it again.
            let _ = hub.relay(&h.name, e).await;
        }
        advance(hub, cursors, &key, id);
    }
}

/// An unreachable machine is not logged: the window shows its state, and the next round tries again.
async fn poll(hub: Arc<Hub>, cursors: Cursors, h: Host) {
    let after = cursors.lock().unwrap().get(&normalise(&h.fingerprint)).cloned().filter(|c| !c.is_empty());
    let Ok(c) = Client::remote(&h) else { return };
    let Ok(v) = c.history_after(after.as_deref()).await else { return };
    let Some(list) = v.as_array() else { return };
    let entries = list.iter().filter_map(|e| serde_json::from_value(e.clone()).ok()).collect();
    take(&hub, &cursors, &h, entries).await;
}

pub async fn run(hub: Arc<Hub>, mut stop: tokio::sync::watch::Receiver<bool>) {
    let cursors = load(&hub);
    loop {
        // One task per machine: an offline one does not hold up the others.
        let mut set = tokio::task::JoinSet::new();
        for h in hosts::load().unwrap_or_default() {
            set.spawn(poll(hub.clone(), cursors.clone(), h));
        }
        let round = async {
            while set.join_next().await.is_some() {}
            tokio::time::sleep(EVERY).await;
        };
        tokio::select! {
            _ = round => {}
            _ = stop.wait_for(|v| *v) => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Channel, Config, Kind, MinLevel, Reach};
    use crate::history::{new_entry, read_after};
    use std::ops::Bound;

    /// A notification from another machine is sent once: not skipped, not repeated after a restart, not looped.
    #[tokio::test]
    async fn a_machines_notifications_go_out_once_under_its_own_rule_key() {
        let d = tempfile::tempdir().unwrap();
        let mut cfg = Config::default();
        // Fails fast without a network call: a webhook with no address is `error:no-url`.
        cfg.channels.insert("hook".into(), Channel { kind: Kind::Webhook, default: Reach::All, level: MinLevel::All, chat_id: None, url: None });
        let store = crate::store::Store::new(d.path().to_path_buf()).unwrap();
        let hub = Hub::new(store, "mac".into(), cfg, Default::default());
        let h = Host { name: "laptop".into(), url: String::new(), fingerprint: "AA:BB".into(), token: String::new() };
        let mut all: Vec<Entry> = vec![];
        let mut add = |source: &str, via: Option<crate::history::Via>| {
            let mut e = new_entry(all.last().map(|e| e.id.as_str()), chrono::Utc::now(), "laptop", source, "t", "m", Some("/x".into()), None);
            e.via = via;
            all.push(e);
            all.clone()
        };
        let sent = || read_after(&hub.store.history(), None, Bound::Unbounded).unwrap();

        take(&hub, &load(&hub), &h, add("old", None)).await;
        assert!(sent().is_empty(), "history from before the first contact is not news");
        add("job.scan", None);
        let list = add("echo", Some(crate::history::Via { host: "mac".into(), id: "x".into() }));
        take(&hub, &load(&hub), &h, list.clone()).await;
        take(&hub, &load(&hub), &h, list).await;
        let s = sent();
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].rule.as_deref(), Some("job.scan@laptop"));
        assert_eq!(s[0].delivered["hook"], "error:no-url");
        assert_eq!(s[0].open_path, None);
    }
}
