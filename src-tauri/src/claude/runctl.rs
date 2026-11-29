//! Run control: state file, the two file locks, the daily layout-guard notice, a size-capped log.
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
pub struct State {
    #[serde(default)]
    pub resolved_roots: Vec<String>,
    /// root -> session uuid -> epoch seconds the sync wrote it.
    #[serde(default)]
    pub written: BTreeMap<String, BTreeMap<String, f64>>,
    #[serde(default)]
    pub guard_notified: Option<String>,
}

impl State {
    /// A missing or unreadable file is an empty state.
    pub fn load(path: &Path) -> State {
        std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> io::Result<()> {
        if let Some(p) = path.parent() {
            std::fs::create_dir_all(p)?;
        }
        let tmp = super::tmp_sibling(path);
        std::fs::write(&tmp, serde_json::to_vec(self)?)?;
        std::fs::rename(tmp, path)
    }

    /// Remember what the sync wrote per root; entries older than `keep` seconds drop.
    pub fn record_written(&mut self, written: &[(String, String)], now: f64, keep: f64) {
        for (r, k) in written {
            self.written
                .entry(r.clone())
                .or_default()
                .insert(k.clone(), now);
        }
        for m in self.written.values_mut() {
            m.retain(|_, t| now - *t < keep);
        }
    }
}

/// Both locks, held until dropped: Lydra's own and the old agent-setup one.
pub struct RunLock {
    _files: Vec<File>,
}

fn try_all(paths: &[&Path]) -> io::Result<Option<RunLock>> {
    let mut held = vec![];
    for p in paths {
        if let Some(d) = p.parent() {
            std::fs::create_dir_all(d)?;
        }
        let f = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(p)?;
        if f.try_lock_exclusive().is_err() {
            return Ok(None);
        }
        held.push(f);
    }
    Ok(Some(RunLock { _files: held }))
}

/// Takes every lock, retrying for up to `wait`. `None` means busy: skip the sync.
/// A scheduled run passes `Duration::ZERO`; an Open passes 10 s.
pub fn acquire(paths: &[&Path], wait: Duration) -> io::Result<Option<RunLock>> {
    let start = Instant::now();
    loop {
        if let Some(l) = try_all(paths)? {
            return Ok(Some(l));
        }
        if start.elapsed() >= wait {
            return Ok(None);
        }
        std::thread::sleep(Duration::from_millis(25).min(wait));
    }
}

/// Logs the pause and, at most once per `today`, calls `notifier`. Returns whether it notified.
pub fn guard_notify(
    state_path: &Path,
    today: &str,
    root: &Path,
    notifier: &dyn Fn(&str),
    log: &dyn Fn(&str),
) -> io::Result<bool> {
    log(&format!(
        "layout changed under {}: session sync paused",
        root.display()
    ));
    let mut st = State::load(state_path);
    if st.guard_notified.as_deref() == Some(today) {
        return Ok(false);
    }
    notifier("The Claude session layout changed. Session sync is paused.");
    st.guard_notified = Some(today.to_string());
    st.save(state_path)?;
    Ok(true)
}

/// Appends lines; past `max_bytes` the file becomes `<name>.1` (one generation).
pub struct RotatingLog {
    pub path: PathBuf,
    pub max_bytes: u64,
}

impl RotatingLog {
    pub fn line(&self, now: f64, msg: &str) -> io::Result<()> {
        if let Some(d) = self.path.parent() {
            std::fs::create_dir_all(d)?;
        }
        if std::fs::metadata(&self.path)
            .map(|m| m.len() >= self.max_bytes)
            .unwrap_or(false)
        {
            let mut old = self.path.clone().into_os_string();
            old.push(".1");
            std::fs::rename(&self.path, old)?;
        }
        let mut f = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        writeln!(f, "{} {}", super::utc_stamp(now), msg)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::*;
    use std::cell::Cell;

    #[test]
    fn two_runs_never_overlap() {
        let t = tmp();
        let (a, old) = (t.path().join("a.lock"), t.path().join("old.lock"));
        let first = acquire(&[&a, &old], Duration::ZERO).unwrap();
        assert!(first.is_some());
        assert!(
            acquire(&[&a, &old], Duration::ZERO).unwrap().is_none(),
            "second run is busy"
        );
        drop(first);
        assert!(
            acquire(&[&a, &old], Duration::ZERO).unwrap().is_some(),
            "free after the first ends"
        );
    }

    #[test]
    fn the_old_lock_blocks() {
        let t = tmp();
        let (a, old) = (t.path().join("a.lock"), t.path().join("old.lock"));
        let theirs = acquire(&[&old], Duration::ZERO).unwrap().unwrap();
        assert!(acquire(&[&a, &old], Duration::from_millis(60))
            .unwrap()
            .is_none());
        // Lydra's own lock was released again, so the old sync's holder is the only blocker.
        assert!(acquire(&[&a], Duration::ZERO).unwrap().is_some());
        drop(theirs);
        assert!(acquire(&[&a, &old], Duration::ZERO).unwrap().is_some());
    }

    #[test]
    fn an_open_waits_for_the_lock() {
        let t = tmp();
        let a = t.path().join("a.lock");
        let held = acquire(&[&a], Duration::ZERO).unwrap().unwrap();
        let a2 = a.clone();
        let h =
            std::thread::spawn(move || acquire(&[&a2], Duration::from_secs(5)).unwrap().is_some());
        std::thread::sleep(Duration::from_millis(100));
        drop(held);
        assert!(h.join().unwrap());
    }

    // py: layout guard notifies / layout guard notifies once per day (limit part)
    #[test]
    fn guard_notifies_once_per_day() {
        let t = tmp();
        let sp = t.path().join("state.json");
        let n = Cell::new(0);
        let note = |_: &str| n.set(n.get() + 1);
        assert!(guard_notify(&sp, "20261129", Path::new("/r"), &note, &quiet).unwrap());
        assert!(!guard_notify(&sp, "20261129", Path::new("/r"), &note, &quiet).unwrap());
        assert_eq!(n.get(), 1);
        assert!(
            guard_notify(&sp, "20261130", Path::new("/r"), &note, &quiet).unwrap(),
            "next day notifies again"
        );
        assert_eq!(n.get(), 2);
    }

    #[test]
    fn guard_keeps_other_state_keys() {
        let t = tmp();
        let sp = t.path().join("state.json");
        let st = State {
            resolved_roots: vec!["/r".into()],
            ..Default::default()
        };
        st.save(&sp).unwrap();
        guard_notify(&sp, "d", Path::new("/r"), &|_| {}, &quiet).unwrap();
        assert_eq!(State::load(&sp).resolved_roots, vec!["/r"]);
    }

    #[test]
    fn log_rotates_at_the_cap() {
        let t = tmp();
        let log = RotatingLog {
            path: t.path().join("sync.log"),
            max_bytes: 100,
        };
        for i in 0..20 {
            log.line(NOW, &format!("line {i} xxxxxxxxxx")).unwrap();
        }
        let size = |p: PathBuf| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        assert!(size(log.path.clone()) <= 140 && size(t.path().join("sync.log.1")) > 0);
    }

    #[test]
    fn state_roundtrip_and_prune() {
        let t = tmp();
        let sp = t.path().join("s/state.json");
        let mut st = State::default();
        st.record_written(
            &[("/r".into(), "old".into())],
            NOW - 40.0 * 86400.0,
            30.0 * 86400.0,
        );
        st.record_written(&[("/r".into(), "new".into())], NOW, 30.0 * 86400.0);
        assert!(!st.written["/r"].contains_key("old") && st.written["/r"].contains_key("new"));
        st.save(&sp).unwrap();
        assert_eq!(State::load(&sp), st);
        assert_eq!(State::load(&t.path().join("none")), State::default());
    }
}
