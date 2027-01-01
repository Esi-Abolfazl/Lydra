//! Background sync: the interval comes from settings, two passes never overlap, and the last result is kept for
//! the tray line and the window. Mirrors Qanary `scheduler.rs` (a background loop that a "now" signal wakes).
use crate::claude::Counts;
use crate::state::{AppState, Wake, WakeFlags};
use crate::sync::{SyncStatus, SyncSummary};
use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// The last finished pass, as the tray line and the window show it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastSync {
    pub at_ms: i64,
    pub ok: bool,
    pub dry: bool,
    /// It paused because two accounts have the same login.
    pub shared_login: bool,
    /// Text before " at <time>": "Synced", "Checked", "Dry run", "Sync paused", "Sync failed".
    #[serde(skip)]
    headline: &'static str,
    /// The part after the dot, when the status has its own words. `None` means the counts speak.
    #[serde(skip)]
    note: Option<String>,
    #[serde(skip)]
    counts: Counts,
}

pub fn describe(s: &SyncSummary, at_ms: i64) -> LastSync {
    let (ok, headline, note): (bool, &'static str, Option<String>) = match &s.status {
        SyncStatus::Done if s.dry => (true, "Dry run", None),
        SyncStatus::Done => (true, "Synced", None),
        SyncStatus::Idle => (true, "Checked", Some("nothing to sync".into())),
        SyncStatus::Busy => (true, "Checked", Some("another sync is running".into())),
        SyncStatus::Disabled(m) => (true, "Checked", Some(m.clone())),
        SyncStatus::Paused(m) | SyncStatus::SharedLogin(m) => (false, "Sync paused", Some(m.clone())),
        SyncStatus::InvalidAccounts(m) => {
            (false, "Sync failed", Some(format!("invalid accounts: {m}")))
        }
        SyncStatus::Failed(m) => (false, "Sync failed", Some(m.clone())),
    };
    LastSync {
        at_ms,
        ok,
        dry: s.dry,
        shared_login: matches!(s.status, SyncStatus::SharedLogin(_)),
        headline,
        note,
        counts: s.counts.clone(),
    }
}

impl LastSync {
    /// The one UI text for the window footer and the tray: "Synced at 17:33 · 2 updated, 1 new".
    /// The log file keeps `Counts::line()`.
    pub fn summary(&self, time: &dyn Fn(i64) -> String) -> String {
        let detail = self
            .note
            .clone()
            .unwrap_or_else(|| self.counts.summary(self.dry));
        format!("{} at {} · {detail}", self.headline, time(self.at_ms))
    }
}

/// The tray and window repaint at least this often, so usage changes show without a sync.
const TICK: Duration = Duration::from_secs(30);

/// Runs a pass; a panic inside it becomes a failed result, so one bug cannot kill the scheduler thread.
pub fn guarded_pass(pass: impl FnOnce() -> SyncSummary) -> SyncSummary {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(pass)).unwrap_or_else(|p| {
        let msg = p
            .downcast_ref::<&str>()
            .map(|s| s.to_string())
            .or_else(|| p.downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "unknown".into());
        SyncSummary {
            status: SyncStatus::Failed(format!("internal error: {msg}")),
            counts: Default::default(),
            dry: false,
        }
    })
}

/// Waits up to `wait` for a signal, then takes and clears the flags. One guard throughout: a flag set before the
/// wait returns at once (a second lock of the same mutex would deadlock).
pub fn wait_for_wake(wake: &Wake, wait: Duration) -> WakeFlags {
    let mut f = wake.flags.lock().unwrap();
    if !f.sync_now && !f.reschedule {
        f = wake.cv.wait_timeout(f, wait).unwrap().0;
    }
    std::mem::take(&mut *f)
}

/// The background loop: one pass at launch, then one per interval, and one whenever "sync now" asks.
/// The interval is read from settings every round, so a change applies at once.
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let interval = || Duration::from_secs(state.settings.lock().unwrap().sync_interval_secs);
        let mut next = Instant::now();
        loop {
            if Instant::now() >= next {
                let notify = crate::commands::notifier(&app);
                crate::tray::refresh(&app); // shows "Syncing…"
                state.run_sync(Duration::ZERO, &notify);
                next = Instant::now() + interval();
            }
            // Refresh Antigravity CLI usage caches on a 5-minute cooldown, never blocking the UI.
            state.refresh_antigravity(crate::claude::antigravity::AUTO_REFRESH_MS);
            crate::tray::refresh(&app);
            #[cfg(windows)]
            crate::daemon::revive(&|m| state.log(m));
            let wait = next.saturating_duration_since(Instant::now()).min(TICK);
            let woke = wait_for_wake(&state.wake, wait);
            if woke.reschedule {
                next = Instant::now() + interval();
            }
            if woke.sync_now {
                next = Instant::now();
            }
        }
    });
}

#[derive(Default)]
pub struct SyncRunner {
    running: Mutex<bool>,
    last: Mutex<Option<LastSync>>,
}

impl SyncRunner {
    /// Runs `pass` unless one already runs; returns `None` then. Keeps the result.
    pub fn run(
        &self,
        now_ms: &dyn Fn() -> i64,
        pass: impl FnOnce() -> SyncSummary,
    ) -> Option<LastSync> {
        self.run_with(now_ms, pass, || {})
    }

    /// Like `run`, and `after` runs while the runner is still marked running: a scheduled pass cannot start between
    /// the sync and what must follow it (an Open launching a window into a root that was just synced).
    pub fn run_with(
        &self,
        now_ms: &dyn Fn() -> i64,
        pass: impl FnOnce() -> SyncSummary,
        after: impl FnOnce(),
    ) -> Option<LastSync> {
        {
            let mut running = self.running.lock().unwrap();
            if *running {
                return None;
            }
            *running = true;
        }
        // Clears the flag even when `pass` or `after` panics.
        struct Clear<'a>(&'a Mutex<bool>);
        impl Drop for Clear<'_> {
            fn drop(&mut self) {
                *self.0.lock().unwrap_or_else(|e| e.into_inner()) = false;
            }
        }
        let _clear = Clear(&self.running);
        let last = describe(&pass(), now_ms());
        *self.last.lock().unwrap() = Some(last.clone());
        after();
        Some(last)
    }

    pub fn last(&self) -> Option<LastSync> {
        self.last.lock().unwrap().clone()
    }

    pub fn is_running(&self) -> bool {
        *self.running.lock().unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::Counts;

    fn sum(status: SyncStatus) -> SyncSummary {
        SyncSummary {
            status,
            counts: Counts::default(),
            dry: false,
        }
    }

    fn text(s: &SyncSummary) -> String {
        describe(s, 7).summary(&|ms| format!("t{ms}"))
    }

    fn done(counts: Counts, dry: bool) -> SyncSummary {
        SyncSummary {
            status: SyncStatus::Done,
            counts,
            dry,
        }
    }

    fn within_2s<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(f());
        });
        rx.recv_timeout(Duration::from_secs(2)).ok()
    }

    #[test]
    fn a_flag_set_before_the_wait_returns_at_once_and_is_cleared() {
        for flag in [0, 1] {
            let got = within_2s(move || {
                let w = Wake::default();
                {
                    let mut f = w.flags.lock().unwrap();
                    f.sync_now = flag == 0;
                    f.reschedule = flag == 1;
                }
                let first = wait_for_wake(&w, Duration::from_secs(60));
                let second = wait_for_wake(&w, Duration::from_millis(5));
                (first, second)
            })
            .expect("wait_for_wake hung");
            assert_eq!((got.0.sync_now, got.0.reschedule), (flag == 0, flag == 1));
            assert_eq!((got.1.sync_now, got.1.reschedule), (false, false));
        }
    }

    #[test]
    fn a_signal_from_another_thread_wakes_the_wait() {
        let got = within_2s(|| {
            let w = std::sync::Arc::new(Wake::default());
            let w2 = w.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(20));
                w2.flags.lock().unwrap().sync_now = true;
                w2.cv.notify_all();
            });
            wait_for_wake(&w, Duration::from_secs(60)).sync_now
        });
        assert_eq!(got, Some(true));
    }

    #[test]
    fn the_wait_times_out_with_no_flags() {
        let w = Wake::default();
        let f = wait_for_wake(&w, Duration::from_millis(5));
        assert_eq!((f.sync_now, f.reschedule), (false, false));
    }

    #[test]
    fn a_panicking_pass_is_a_failed_result_and_the_next_pass_runs() {
        let r = SyncRunner::default();
        let first = r
            .run(&|| 1, || guarded_pass(|| panic!("boom")))
            .expect("ran");
        assert!(!first.ok);
        let line = first.summary(&|_| "t".into());
        assert!(line.contains("internal error: boom"), "{line}");
        let second = r.run(&|| 2, || guarded_pass(|| sum(SyncStatus::Done)));
        assert_eq!(second.map(|l| l.ok), Some(true));
    }

    #[test]
    fn after_runs_while_the_runner_is_still_marked_running() {
        let r = SyncRunner::default();
        let mut seen = (false, true);
        let got = r.run_with(
            &|| 1,
            || sum(SyncStatus::Done),
            || {
                seen = (
                    r.is_running(),
                    r.run(&|| 2, || panic!("a pass slipped in")).is_some(),
                );
            },
        );
        assert!(got.is_some());
        assert_eq!(seen, (true, false));
        assert!(!r.is_running());
    }

    #[test]
    fn describe_covers_every_status() {
        let ok = |s| describe(&sum(s), 5);
        assert!(ok(SyncStatus::Done).ok);
        assert!(ok(SyncStatus::Idle).ok);
        assert!(ok(SyncStatus::Busy).ok);
        assert!(ok(SyncStatus::Disabled("disabled on this OS".into())).ok);
        for bad in [
            SyncStatus::Paused("layout changed".into()),
            SyncStatus::InvalidAccounts("dup".into()),
            SyncStatus::Failed("disk full".into()),
        ] {
            let d = describe(&sum(bad), 5);
            assert!(!d.ok, "{d:?}");
        }
    }

    #[test]
    fn summary_no_changes() {
        assert_eq!(
            text(&done(Counts::default(), false)),
            "Synced at t7 · no changes"
        );
    }

    #[test]
    fn summary_names_each_count_kind_in_plain_words() {
        let one = |c: Counts| text(&done(c, false));
        let z = Counts::default;
        assert_eq!(
            one(Counts { updated: 2, ..z() }),
            "Synced at t7 · 2 updated"
        );
        assert_eq!(one(Counts { copied: 1, ..z() }), "Synced at t7 · 1 new");
        assert_eq!(
            one(Counts { deletes: 3, ..z() }),
            "Synced at t7 · 3 removed"
        );
        assert_eq!(
            one(Counts { invalid: 1, ..z() }),
            "Synced at t7 · 1 skipped"
        );
        assert_eq!(
            one(Counts { deferred: 1, ..z() }),
            "Synced at t7 · 1 waiting for a window to close"
        );
        assert_eq!(
            one(Counts {
                repaired: 1,
                linked: 2,
                deduped: 1,
                ..z()
            }),
            "Synced at t7 · 4 tidied"
        );
    }

    #[test]
    fn summary_mixed_counts_skip_zeros() {
        let c = Counts {
            updated: 2,
            copied: 1,
            deferred: 1,
            ..Counts::default()
        };
        assert_eq!(
            text(&done(c, false)),
            "Synced at t7 · 2 updated, 1 new, 1 waiting for a window to close"
        );
    }

    #[test]
    fn summary_dry_run_says_would() {
        assert_eq!(
            text(&done(Counts::default(), true)),
            "Dry run at t7 · nothing to do"
        );
        let c = Counts {
            updated: 2,
            copied: 1,
            ..Counts::default()
        };
        assert_eq!(
            text(&done(c, true)),
            "Dry run at t7 · would update 2, would add 1"
        );
    }

    #[test]
    fn summary_errors_and_other_statuses() {
        assert_eq!(
            text(&sum(SyncStatus::Failed("disk full".into()))),
            "Sync failed at t7 · disk full"
        );
        assert_eq!(
            text(&sum(SyncStatus::InvalidAccounts("dup".into()))),
            "Sync failed at t7 · invalid accounts: dup"
        );
        assert_eq!(
            text(&sum(SyncStatus::Paused("layout changed".into()))),
            "Sync paused at t7 · layout changed"
        );
        assert_eq!(
            text(&sum(SyncStatus::Idle)),
            "Checked at t7 · nothing to sync"
        );
        assert_eq!(
            text(&sum(SyncStatus::Busy)),
            "Checked at t7 · another sync is running"
        );
    }

    #[test]
    fn the_last_result_is_kept() {
        let r = SyncRunner::default();
        assert_eq!(r.last(), None);
        let got = r.run(&|| 9, || sum(SyncStatus::Done)).unwrap();
        assert_eq!(r.last(), Some(got));
        assert!(!r.is_running());
    }

    #[test]
    fn two_passes_never_run_at_once() {
        let r = SyncRunner::default();
        let mut inner = Some(Some(describe(&sum(SyncStatus::Done), 0)));
        let outer = r.run(&|| 1, || {
            assert!(r.is_running());
            inner = Some(r.run(&|| 2, || panic!("a second pass started")));
            sum(SyncStatus::Done)
        });
        assert_eq!(inner, Some(None));
        assert!(outer.is_some());
        assert!(!r.is_running());
    }

    #[test]
    fn a_panicking_pass_does_not_wedge_the_runner() {
        let r = SyncRunner::default();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            r.run(&|| 1, || panic!("boom"))
        }));
        assert!(!r.is_running());
        assert!(r.run(&|| 2, || sum(SyncStatus::Done)).is_some());
    }
}
