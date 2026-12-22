//! The running hub: store, config, secrets and the notify path shared by the API,
//! the scheduler and the runner.
use crate::config::Config;
use crate::history::{self, Entry};
use crate::jobs::RunState;
use crate::log::RotatingLog;
use crate::runner::Runs;
use crate::secrets::Secrets;
use crate::store::Store;
use std::collections::BTreeSet;
use std::ops::Bound;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

pub struct Hub {
    pub store: Store,
    pub host: String,
    pub http: reqwest::Client,
    pub config: RwLock<Config>,
    pub secrets: RwLock<Secrets>,
    pub started: Instant,
    pub runs: Runs,
    /// Last ID handed out (seeded from `history.jsonl`) and the IDs assigned but not yet appended.
    /// Held only briefly, never across delivery.
    ids: Mutex<Ids>,
    /// Serializes history appends (and the trim inside them).
    append: Mutex<()>,
    /// Set once at shutdown: `runner::start` refuses from then on.
    pub shutting_down: AtomicBool,
    /// Serializes job removal against `runner::start`.
    pub jobs: Mutex<()>,
    /// The `remote` config; the HTTPS listener task follows it.
    pub remote: tokio::sync::watch::Sender<crate::config::Remote>,
    /// Serializes writes of `channel-tests.json`.
    pub tests: Mutex<()>,
    /// The scheduler tick and a finishing run both write `state.json`.
    state: Mutex<()>,
    /// Token hash to job name for each live run (ADR 0002: a job token only notifies and dies with its run).
    pub job_tokens: Mutex<std::collections::HashMap<String, String>>,
}

#[derive(Default)]
struct Ids {
    last: Option<String>,
    in_flight: BTreeSet<String>,
}

/// Removes an ID from the in-flight set however `notify` ends, even when its future is dropped.
struct Pending<'a>(&'a Mutex<Ids>, String);
impl Drop for Pending<'_> {
    fn drop(&mut self) {
        self.0.lock().unwrap().in_flight.remove(&self.1);
    }
}

pub fn now_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64())
}

impl Hub {
    pub fn new(store: Store, host: String, config: Config, secrets: Secrets) -> Arc<Hub> {
        let last = history::last_id(&store.history());
        Arc::new(Hub {
            remote: tokio::sync::watch::channel(config.remote.clone()).0,
            ids: Mutex::new(Ids { last, in_flight: BTreeSet::new() }),
            append: Mutex::new(()),
            shutting_down: AtomicBool::new(false),
            jobs: Mutex::new(()),
            store,
            host,
            http: crate::channels::client(),
            config: RwLock::new(config),
            secrets: RwLock::new(secrets),
            started: Instant::now(),
            runs: Runs::default(),
            tests: Mutex::new(()),
            state: Mutex::new(()),
            job_tokens: Mutex::default(),
        })
    }

    /// lydrad's own log. Callers pass fixed text and error kinds, never tokens or request data.
    pub fn log(&self, msg: &str) {
        let l = RotatingLog { path: self.store.log(), max_bytes: 512 * 1024 };
        let _ = l.line(now_secs(), msg);
        eprintln!("{msg}");
    }

    /// Records a notification, delivers it along its route and returns the stored entry.
    pub async fn notify(
        &self,
        source: &str,
        title: &str,
        message: &str,
        open_path: Option<String>,
        details: Option<String>,
        level: Option<String>,
        run: Option<history::JobRun>,
        added_by: Option<crate::auth::Origin>,
    ) -> std::io::Result<Entry> {
        self.send(|last| {
            let mut e = history::new_entry(last, chrono::Utc::now(), &self.host, source, title, message, open_path, details);
            e.level = level;
            e.run = run;
            e.added_by = added_by;
            e
        })
        .await
    }

    /// Records and delivers a copy of a notification from the machine the owner named `host`.
    pub async fn relay(&self, host: &str, from: Entry) -> std::io::Result<Entry> {
        self.send(|last| {
            let id = history::new_entry(last, chrono::Utc::now(), "", "", "", "", None, None).id;
            Entry {
                id,
                via: Some(history::Via { host: host.into(), id: from.id }),
                // A path on that machine means nothing here.
                open_path: None,
                delivered: Default::default(),
                routed: Default::default(),
                rule: None,
                ..from
            }
        })
        .await
    }

    /// `make` builds the entry from the last ID handed out.
    async fn send(&self, make: impl FnOnce(Option<&str>) -> Entry) -> std::io::Result<Entry> {
        let (cfg, sec) = (
            self.config.read().unwrap().clone(),
            self.secrets.read().unwrap().clone(),
        );
        let path = self.store.history();
        let (mut e, _pending) = {
            let mut ids = self.ids.lock().unwrap();
            let e = make(ids.last.as_deref());
            ids.last = Some(e.id.clone());
            ids.in_flight.insert(e.id.clone());
            let id = e.id.clone();
            (e, Pending(&self.ids, id))
        };
        crate::routes::dispatch(&self.http, &cfg, &sec, &mut e).await;
        let _g = self.append.lock().unwrap();
        history::append(&path, &e).inspect_err(|e| self.log(&format!("history write failed: {:?}", e.kind())))?;
        Ok(e)
    }

    /// Deletes notifications by ID. Holds the append lock so no line is lost to a race.
    pub fn delete_notes(&self, ids: &std::collections::BTreeSet<String>) -> std::io::Result<usize> {
        let _g = self.append.lock().unwrap();
        history::remove(&self.store.history(), ids)
    }

    /// Upper bound for a history read: a client that stores the newest ID it saw must not
    /// skip a line still being delivered. Take it before reading the file: a line leaves
    /// the in-flight set only after its append.
    pub fn history_bound(&self) -> Bound<String> {
        let ids = self.ids.lock().unwrap();
        match ids.in_flight.first() {
            Some(low) => Bound::Excluded(low.clone()),
            None => ids.last.clone().map_or(Bound::Unbounded, Bound::Included),
        }
    }

    /// Load, change and save a job's `state.json` under one lock. True when the new state
    /// is on disk (saved, or unchanged).
    pub fn update_state(&self, name: &str, f: impl FnOnce(&mut RunState)) -> bool {
        let _g = self.state.lock().unwrap();
        let old = RunState::load(&self.store, name);
        let mut st = old.clone();
        f(&mut st);
        if st == old {
            return true;
        }
        match st.save(&self.store, name) {
            Ok(()) => true,
            Err(e) => {
                self.log(&format!("state write failed for {name}: {:?}", e.kind()));
                false
            }
        }
    }
}
