//! Shared app state and the helpers every command and background task goes through.
use crate::claude::accounts::{self, Account};
use crate::claude::environments::forget_left;
use crate::claude::limits;
use crate::claude::process::SysinfoSource;
use crate::claude::runctl::{RotatingLog, State};
use crate::claude::status::{self, AccountStatus, StatusInput};
use crate::claude::SyncPaths;
use crate::scheduler::{guarded_pass, LastSync, SyncRunner};
use crate::settings::Settings;
use crate::sync::{run_pass, SyncConfig, SyncSummary, OS_SYNC};
use std::path::PathBuf;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub struct AppState {
    pub settings: Mutex<Settings>,
    pub settings_path: PathBuf,
    pub accounts_path: PathBuf,
    pub paths: SyncPaths,
    /// `$CLAUDE_CONFIG_DIR` or `~/.claude`: usage-band's `limits/` and `frames/`.
    pub config_dir: PathBuf,
    /// Data root of the account that starts without `--user-data-dir`.
    pub default_root: PathBuf,
    pub runner: SyncRunner,
    pub wake: Wake,
    /// A settings file problem, shown once.
    pub load_warning: Mutex<Option<String>>,
    /// One writer of `accounts.json` at a time (add and remove).
    pub accounts_lock: Mutex<()>,
    /// Accounts with an Open in progress.
    pub opening: crate::open::InFlight,
    /// The window's Needs You list, in menu order.
    pub needs_you: Mutex<Vec<crate::tray_menu::NeedsItem>>,
    pub last_tray: Mutex<Option<(crate::tray_icon::Style, crate::tray_icon::IconChoice, Vec<crate::tray_menu::Entry>)>>,
}

/// Wakes the scheduler thread: "sync now" or "the interval changed".
#[derive(Default)]
pub struct Wake {
    pub flags: Mutex<WakeFlags>,
    pub cv: Condvar,
}

#[derive(Default, Clone, Copy)]
pub struct WakeFlags {
    pub sync_now: bool,
    pub reschedule: bool,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

pub fn now_secs() -> f64 {
    now_ms() as f64 / 1000.0
}

/// `LYDRA_DRY_RUN=1` runs every sync pass without writes (for a first run on real data); the log lists what it would do.
pub fn dry_run_from(v: Option<&str>) -> bool {
    v == Some("1")
}

impl AppState {
    pub fn accounts(&self) -> Result<Vec<Account>, String> {
        accounts::load(&self.accounts_path).map_err(|e| e.to_string())
    }

    /// Saves a settings change under the settings lock.
    pub fn edit_settings(&self, f: impl FnOnce(&mut Settings)) -> Result<(), String> {
        let mut s = self.settings.lock().unwrap();
        let mut next = s.clone();
        f(&mut next);
        crate::settings::save(&self.settings_path, &next).map_err(|e| e.to_string())?;
        *s = next;
        Ok(())
    }

    /// A group is only a name on its accounts. Once none has it, a later group of that name starts with
    /// environment sync off, like any new one.
    fn drop_unused_environment_groups(&self, accounts: &[Account]) {
        let used = |accounts: &[Account], k: &str| {
            accounts
                .iter()
                .any(|a| a.group.as_deref().is_some_and(|g| accounts::group_key(g) == k))
        };
        let on = self.settings.lock().unwrap().environment_groups.clone();
        if on.iter().all(|k| used(accounts, k)) {
            return;
        }
        // `accounts` can be older than a rename that just saved the new key: decide on a fresh list.
        let _one_writer = self.accounts_lock.lock().unwrap_or_else(|e| e.into_inner());
        let Ok(accounts) = self.accounts() else { return };
        if let Err(e) = self.edit_settings(|s| s.environment_groups.retain(|k| used(&accounts, k))) {
            self.log(&format!("settings file: {e}"));
        }
    }

    /// At least one sync group has 2 or more accounts.
    pub fn sync_active(&self) -> bool {
        self.accounts()
            .is_ok_and(|a| !accounts::sync_groups(&a).is_empty())
    }

    pub fn log(&self, msg: &str) {
        eprintln!("lydra: {msg}");
        let log = RotatingLog {
            path: self.paths.log_file(),
            max_bytes: 512 * 1024,
        };
        let _ = log.line(now_secs(), msg);
    }

    pub fn status(&self) -> (Vec<AccountStatus>, Option<String>) {
        let (accts, err) = match self.accounts() {
            Ok(a) => (a, None),
            Err(e) => (vec![], Some(e)),
        };
        let st = State::load(&self.paths.state_file());
        let rows = status::build(
            &StatusInput {
                accounts: &accts,
                config_dir: &self.config_dir,
                default_root: &self.default_root,
                now_ms: now_ms(),
                state: &st,
            },
            &SysinfoSource,
        );
        (rows, err)
    }

    /// One pass, unless one runs. `lock_wait` is 0 for a scheduled pass and 10 s for an Open.
    pub fn run_sync(&self, lock_wait: Duration, notifier: &dyn Fn(&str)) -> Option<LastSync> {
        self.run_sync_then(lock_wait, notifier, &mut || {})
    }

    /// `run_sync`, then `after` before the next pass can start. Without a pass (the lock stayed busy for
    /// `lock_wait`) `after` still runs, so an Open launches without a fresh sync.
    pub fn run_sync_then(
        &self,
        lock_wait: Duration,
        notifier: &dyn Fn(&str),
        after: &mut dyn FnMut(),
    ) -> Option<LastSync> {
        let accounts = match self.accounts() {
            Ok(a) => a,
            Err(e) => {
                self.log(&format!("accounts file: {e}"));
                after();
                return None;
            }
        };
        let dry = dry_run_from(std::env::var("LYDRA_DRY_RUN").ok().as_deref());
        if !dry {
            self.drop_unused_environment_groups(&accounts);
        }
        // Without a group of 2 or more accounts every pass is a no-op: launch without syncing.
        if accounts::sync_groups(&accounts).is_empty() {
            if !dry {
                // No pass runs to do this, and an account that joins a group again must join as a new one.
                if let Err(e) = forget_left(&self.paths, std::iter::empty()) {
                    self.log(&format!("environments.json: {e}"));
                }
            }
            after();
            return None;
        }
        let cfg = SyncConfig {
            accounts,
            paths: self.paths.clone(),
            default_root: self.default_root.clone(),
            now: now_secs(),
            lock_wait,
            os_supported: OS_SYNC,
            environment_groups: self.settings.lock().unwrap().environment_groups.clone(),
            dry,
        };
        // An Open waits (up to `lock_wait`) for a scheduled pass that is already running; a scheduled call tries once.
        let deadline = std::time::Instant::now() + lock_wait;
        let mut after = Some(after);
        loop {
            let done = self.runner.run_with(
                &now_ms,
                || -> SyncSummary {
                    guarded_pass(|| run_pass(&cfg, &SysinfoSource, notifier, &|m| self.log(m)))
                },
                || {
                    if let Some(f) = after.take() {
                        f()
                    }
                },
            );
            if done.is_some() {
                return done;
            }
            if std::time::Instant::now() >= deadline {
                if let Some(f) = after.take() {
                    f()
                }
                return None;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    pub fn request_sync(&self) {
        self.wake.flags.lock().unwrap().sync_now = true;
        self.wake.cv.notify_all();
    }

    pub fn request_reschedule(&self) {
        self.wake.flags.lock().unwrap().reschedule = true;
        self.wake.cv.notify_all();
    }
}

/// Claude desktop's default data root for this OS.
pub fn default_claude_root(data_dir: &std::path::Path, config_dir: &std::path::Path) -> PathBuf {
    if cfg!(target_os = "linux") {
        config_dir.join("Claude")
    } else {
        // macOS: ~/Library/Application Support/Claude. Windows: %APPDATA%\Claude.
        data_dir.join("Claude")
    }
}

pub fn claude_config_dir(home: &std::path::Path) -> PathBuf {
    limits::config_dir(std::env::var("CLAUDE_CONFIG_DIR").ok().as_deref(), home)
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_the_value_1_turns_on_a_dry_run() {
        assert!(super::dry_run_from(Some("1")));
        for v in [None, Some(""), Some("0"), Some("true")] {
            assert!(!super::dry_run_from(v));
        }
    }
}
