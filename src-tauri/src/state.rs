//! Shared app state and the helpers every command and background task goes through.
use crate::claude::accounts::{self, Account};
use crate::claude::limits;
use crate::claude::process::SysinfoSource;
use crate::claude::runctl::{RotatingLog, State};
use crate::claude::status::{self, AccountStatus, StatusInput};
use crate::claude::SyncPaths;
use crate::scheduler::{guarded_pass, LastSync, SyncRunner};
use crate::settings::Settings;
use crate::sync::{run_pass, SyncConfig, SyncSummary, OS_SYNC};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub struct AppState {
    pub settings: Mutex<Settings>,
    pub settings_path: PathBuf,
    pub accounts_path: PathBuf,
    pub paths: SyncPaths,
    /// `$CLAUDE_CONFIG_DIR` or `~/.claude`: Lydra Band's `limits/` and `frames/`.
    pub config_dir: PathBuf,
    /// User's home folder, used for default Antigravity (`agy`) profiles.
    pub home: PathBuf,
    /// Data root of the account that starts without `--user-data-dir`.
    pub default_root: PathBuf,
    /// Where new account folders go (`manage::accounts_dir`).
    pub accounts_dir: PathBuf,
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
                state_dir: &self.paths.state_dir,
                home: &self.home,
                default_root: &self.default_root,
                accounts_dir: &self.accounts_dir,
                now_ms: now_ms(),
                state: &st,
            },
            &SysinfoSource,
        );
        (rows, err)
    }

    /// Probes `agy usage --json` for Antigravity accounts whose cache is missing or older than `min_age_ms`.
    pub fn refresh_antigravity(&self, min_age_ms: i64) -> bool {
        let Ok(accts) = self.accounts() else {
            return false;
        };
        crate::claude::antigravity::refresh_accounts(
            &self.paths.state_dir,
            &accts,
            &self.home,
            now_ms(),
            min_age_ms,
        )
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
        // A pass runs with no group too: it splits what an account that left or was removed still shares, and forgets the
        // history of its group.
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

/// Where Claude for Windows has kept its default profile, newest first: the app package's current folder, the
/// package's private copy of `%APPDATA%`, and the plain `%APPDATA%\Claude`.
pub fn windows_claude_roots(roaming: &Path, local: &Path) -> [PathBuf; 3] {
    const PACKAGE: &str = "pzs8sxrjxfjjc";
    [
        local.join("Claude-Data").join(format!("claude_{PACKAGE}")),
        local
            .join("Packages")
            .join(format!("Claude_{PACKAGE}"))
            .join("LocalCache")
            .join("Roaming")
            .join("Claude"),
        roaming.join("Claude"),
    ]
}

/// The first folder that holds a profile (`config.json`). Without one: the current folder if it exists, else
/// `%APPDATA%\Claude`.
pub fn windows_claude_root(roaming: &Path, local: &Path) -> PathBuf {
    let roots = windows_claude_roots(roaming, local);
    if let Some(r) = roots.iter().find(|r| r.join("config.json").is_file()) {
        return r.clone();
    }
    let [current, _, plain] = roots;
    if current.is_dir() {
        current
    } else {
        plain
    }
}

/// Claude desktop's default data root for this OS. Read once, at start: when a Claude update moves the folder,
/// a restart of Lydra finds it.
pub fn default_claude_root(data_dir: &Path, config_dir: &Path, local_data_dir: &Path) -> PathBuf {
    if cfg!(windows) {
        windows_claude_root(data_dir, local_data_dir)
    } else if cfg!(target_os = "linux") {
        config_dir.join("Claude")
    } else {
        // macOS: ~/Library/Application Support/Claude.
        data_dir.join("Claude")
    }
}

pub fn claude_config_dir(home: &Path) -> PathBuf {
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

    #[test]
    fn windows_root_is_the_first_folder_with_a_profile() {
        // Indexes into `windows_claude_roots`: the folders with a profile, the empty folders, the expected one.
        for (profiles, empty, want) in [
            (&[0, 2][..], &[][..], 0),
            (&[1], &[], 1),
            (&[1], &[0], 1),
            (&[2], &[], 2),
            (&[], &[0], 0),
            (&[], &[], 2),
        ] {
            let t = crate::claude::testutil::tmp();
            let (roaming, local) = (t.path().join("Roaming"), t.path().join("Local"));
            let roots = super::windows_claude_roots(&roaming, &local);
            for &i in profiles.iter().chain(empty) {
                std::fs::create_dir_all(&roots[i]).unwrap();
            }
            for &i in profiles {
                std::fs::write(roots[i].join("config.json"), "{}").unwrap();
            }
            assert_eq!(
                super::windows_claude_root(&roaming, &local),
                roots[want],
                "{profiles:?} {empty:?}"
            );
        }
    }
}
