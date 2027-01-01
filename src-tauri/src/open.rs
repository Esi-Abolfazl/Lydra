//! The Open flow: bring an account's Claude window up with its sessions loaded. Behind `Ops` so tests use fakes.
//! Never kills a process: a window that does not quit in time is raised and the user quits it.
use crate::claude::accounts::Account;
use crate::claude::real_path;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub const QUIT_WAIT_SECS: u64 = 30;

#[derive(Debug, PartialEq)]
pub enum OpsError {
    Unsupported(&'static str),
    Failed(String),
}

/// How to start Claude: `None` is the default account, which runs without `--user-data-dir`.
#[derive(Debug, PartialEq, Clone)]
pub struct LaunchSpec {
    pub user_data_dir: Option<PathBuf>,
}

pub trait Ops {
    /// Main Claude process per data root (real path): (pid, start epoch seconds). An error fails closed.
    fn procs(&self) -> Result<BTreeMap<PathBuf, (u32, f64)>, String>;
    /// Records the sync wrote into the running root since the process started.
    fn pending(&self, root: &Path, start: f64) -> u32;
    /// One blocking sync pass, then `then` while no other pass can start (a scheduled pass must not write into a
    /// root that is just starting). A busy lock runs `then` without a fresh sync.
    fn sync_then(&self, then: &mut dyn FnMut() -> Result<(), OpsError>) -> Result<(), OpsError>;
    fn launch(&self, spec: &LaunchSpec) -> Result<(), OpsError>;
    /// Brings the open window forward. `spec` is how it was started: Windows and Linux raise by launching it again.
    fn raise(&self, pid: u32, spec: &LaunchSpec) -> Result<(), OpsError>;
    /// Asks the window to quit. Never forces it.
    fn quit(&self, pid: u32) -> Result<(), OpsError>;
    fn alive(&self, pid: u32) -> bool;
    fn sleep(&self, secs: u64);
}

fn describe_err(e: OpsError) -> String {
    match e {
        OpsError::Unsupported(_) => {
            "Opening this account is not supported on this system yet.".into()
        }
        OpsError::Failed(m) => m,
    }
}

fn describe_restart_err(e: OpsError) -> String {
    match e {
        OpsError::Unsupported(_) => {
            "Restarting Claude windows is not supported on this system yet.".into()
        }
        OpsError::Failed(m) => m,
    }
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Launched,
    Raised,
    /// The window did not quit in `QUIT_WAIT_SECS`: it was raised, not killed.
    TimedOut,
}

pub fn launch_spec(root: &Path, default_root: &Path) -> LaunchSpec {
    let is_default = real_path(root) == real_path(default_root);
    LaunchSpec {
        user_data_dir: (!is_default).then(|| root.to_path_buf()),
    }
}

/// Account ids with an Open in progress. A second Open for the same account is refused, not queued.
#[derive(Default)]
pub struct InFlight(std::sync::Mutex<std::collections::HashSet<String>>);

/// Releases the id when dropped.
pub struct InFlightGuard<'a>(&'a InFlight, String);

impl Drop for InFlightGuard<'_> {
    fn drop(&mut self) {
        (self.0)
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.1);
    }
}

impl InFlight {
    pub fn begin(&self, id: &str) -> Option<InFlightGuard<'_>> {
        let mut set = self.0.lock().unwrap_or_else(|e| e.into_inner());
        set.insert(id.to_string())
            .then(|| InFlightGuard(self, id.to_string()))
    }

    /// An Open: refused while a restart runs or the same account is already opening. One lock, so no race.
    fn begin_open(&self, id: &str) -> Result<InFlightGuard<'_>, String> {
        let mut set = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if set.contains(RESTART_SLOT) {
            return Err("A restart of Claude windows is running. Try again in a moment.".into());
        }
        set.insert(id.to_string())
            .then(|| InFlightGuard(self, id.to_string()))
            .ok_or_else(|| "Already opening".to_string())
    }

    /// A restart: refused while another restart or any Open runs.
    fn begin_restart(&self) -> Result<InFlightGuard<'_>, String> {
        let mut set = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if set.contains(RESTART_SLOT) {
            return Err("Already restarting".into());
        }
        if !set.is_empty() {
            return Err("An account is opening. Try again in a moment.".into());
        }
        set.insert(RESTART_SLOT.to_string());
        Ok(InFlightGuard(self, RESTART_SLOT.to_string()))
    }
}

/// `open_by_id`, refused while the same account's Open or any restart runs.
pub fn open_guarded(
    inflight: &InFlight,
    ops: &dyn Ops,
    accounts: &[Account],
    id: &str,
    default_root: &Path,
) -> Result<Outcome, String> {
    let _guard = inflight.begin_open(id)?;
    open_by_id(ops, accounts, id, default_root)
}

/// Open by account id. An unknown id is an error that names the known ones (nothing is launched).
pub fn open_by_id(
    ops: &dyn Ops,
    accounts: &[Account],
    id: &str,
    default_root: &Path,
) -> Result<Outcome, String> {
    let Some(account) = accounts.iter().find(|a| a.id == id) else {
        let known: Vec<_> = accounts.iter().map(|a| a.id.as_str()).collect();
        return Err(format!(
            "Unknown account {id:?}. Known: {}.",
            if known.is_empty() {
                "none".to_string()
            } else {
                known.join(", ")
            }
        ));
    };
    open_account(ops, account, default_root)
}

pub fn open_account(
    ops: &dyn Ops,
    account: &Account,
    default_root: &Path,
) -> Result<Outcome, String> {
    let root = real_path(&account.data_dir);
    let procs = ops
        .procs()
        .map_err(|e| format!("Could not read running windows: {e}"))?;
    let spec = launch_spec(&account.data_dir, default_root);
    let sync_and_launch = |ops: &dyn Ops| {
        ops.sync_then(&mut || ops.launch(&spec))
            .map_err(describe_err)
    };
    let Some(&(pid, start)) = procs.get(&root) else {
        sync_and_launch(ops)?;
        return Ok(Outcome::Launched);
    };
    if ops.pending(&account.data_dir, start) == 0 {
        ops.raise(pid, &spec).map_err(describe_err)?;
        return Ok(Outcome::Raised);
    }
    ops.quit(pid).map_err(describe_err)?;
    for _ in 0..QUIT_WAIT_SECS {
        if !ops.alive(pid) {
            sync_and_launch(ops)?;
            return Ok(Outcome::Launched);
        }
        ops.sleep(1);
    }
    ops.raise(pid, &spec).map_err(describe_err)?;
    Ok(Outcome::TimedOut)
}

/// Name of the in-flight slot for "Restart all": no account id can collide with it.
pub const RESTART_SLOT: &str = "\0restart-all";

/// Quits every running account (never kills), runs one sync pass, then relaunches the ones that were running.
/// A window that does not quit in `QUIT_WAIT_SECS` stays as it is and is not launched again.
/// Returns one line per problem; an empty list means all went well.
pub fn restart_all(
    ops: &dyn Ops,
    accounts: &[Account],
    default_root: &Path,
) -> Result<Vec<String>, String> {
    let procs = ops
        .procs()
        .map_err(|e| format!("Could not read running windows: {e}"))?;
    let running: Vec<(&Account, u32)> = accounts
        .iter()
        .filter_map(|a| Some((a, procs.get(&real_path(&a.data_dir))?.0)))
        .collect();
    if running.is_empty() {
        return Ok(vec![]);
    }
    let mut problems = vec![];
    let mut waiting = vec![];
    for (i, (a, pid)) in running.iter().enumerate() {
        match ops.quit(*pid) {
            Ok(()) => waiting.push(i),
            // Nothing has quit yet when the OS cannot quit at all: stop before touching anything else.
            Err(e @ OpsError::Unsupported(_)) if waiting.is_empty() => {
                return Err(describe_restart_err(e))
            }
            Err(_) => problems.push(format!("{} did not quit. Quit it yourself.", a.name)),
        }
    }
    for _ in 0..QUIT_WAIT_SECS {
        waiting.retain(|&i| ops.alive(running[i].1));
        if waiting.is_empty() {
            break;
        }
        ops.sleep(1);
    }
    waiting.retain(|&i| ops.alive(running[i].1));
    for &i in &waiting {
        problems.push(format!(
            "{} did not quit. Quit it yourself.",
            running[i].0.name
        ));
    }
    let relaunch: Vec<_> = (0..running.len())
        .filter(|i| !waiting.contains(i) && !ops.alive(running[*i].1))
        .collect();
    let mut launch_problems = vec![];
    ops.sync_then(&mut || {
        for &i in &relaunch {
            let a = running[i].0;
            if let Err(e) = ops.launch(&launch_spec(&a.data_dir, default_root)) {
                launch_problems.push(format!("{}: {}", a.name, describe_restart_err(e)));
            }
        }
        Ok(())
    })
    .map_err(describe_restart_err)?;
    problems.extend(launch_problems);
    Ok(problems)
}

/// `restart_all`, refused while another restart or any Open runs.
pub fn restart_guarded(
    inflight: &InFlight,
    ops: &dyn Ops,
    accounts: &[Account],
    default_root: &Path,
) -> Result<Vec<String>, String> {
    let _guard = inflight.begin_restart()?;
    restart_all(ops, accounts, default_root)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    struct Fake {
        procs: Result<BTreeMap<PathBuf, (u32, f64)>, String>,
        pending: u32,
        /// `alive` answers true this many times, then false.
        alive_for: Cell<u32>,
        quit: Result<(), OpsError>,
        raise_fails: bool,
        calls: RefCell<Vec<String>>,
        in_sync: Cell<bool>,
        /// Whether every launch ran inside `sync_then`.
        launched_held: Cell<Option<bool>>,
        /// An Open started from inside a launch (a second click while the first runs).
        on_launch: RefCell<Option<Box<dyn Fn()>>>,
    }

    impl Fake {
        fn new(running: Option<(&Path, u32)>) -> Fake {
            Fake {
                procs: Ok(running
                    .into_iter()
                    .map(|(r, pid)| (real_path(r), (pid, 100.0)))
                    .collect()),
                pending: 0,
                alive_for: Cell::new(0),
                quit: Ok(()),
                raise_fails: false,
                calls: RefCell::new(vec![]),
                in_sync: Cell::new(false),
                launched_held: Cell::new(None),
                on_launch: RefCell::new(None),
            }
        }
        fn log(&self, s: String) {
            self.calls.borrow_mut().push(s);
        }
        fn calls(&self) -> Vec<String> {
            self.calls.borrow().clone()
        }
    }

    impl Ops for Fake {
        fn procs(&self) -> Result<BTreeMap<PathBuf, (u32, f64)>, String> {
            self.procs.clone()
        }
        fn pending(&self, _: &Path, _: f64) -> u32 {
            self.pending
        }
        fn sync_then(
            &self,
            then: &mut dyn FnMut() -> Result<(), OpsError>,
        ) -> Result<(), OpsError> {
            self.log("sync".into());
            self.in_sync.set(true);
            let r = then();
            self.in_sync.set(false);
            r
        }
        fn launch(&self, spec: &LaunchSpec) -> Result<(), OpsError> {
            self.log(format!("launch {:?}", spec.user_data_dir));
            let held = self.in_sync.get();
            self.launched_held
                .set(Some(self.launched_held.get().unwrap_or(true) && held));
            if let Some(f) = self.on_launch.borrow().as_ref() {
                f();
            }
            Ok(())
        }
        fn raise(&self, pid: u32, _: &LaunchSpec) -> Result<(), OpsError> {
            self.log(format!("raise {pid}"));
            match self.raise_fails {
                true => Err(OpsError::Failed("x".into())),
                false => Ok(()),
            }
        }
        fn quit(&self, pid: u32) -> Result<(), OpsError> {
            self.log(format!("quit {pid}"));
            match &self.quit {
                Ok(()) => Ok(()),
                Err(OpsError::Unsupported(m)) => Err(OpsError::Unsupported(m)),
                Err(OpsError::Failed(m)) => Err(OpsError::Failed(m.clone())),
            }
        }
        fn alive(&self, _: u32) -> bool {
            let n = self.alive_for.get();
            self.alive_for.set(n.saturating_sub(1));
            n > 0
        }
        fn sleep(&self, secs: u64) {
            self.log(format!("sleep {secs}"));
        }
    }

    fn acct(root: &Path) -> Account {
        Account {
            id: "work".into(),
            name: "Work".into(),
            data_dir: root.to_path_buf(),
            group: None,
            color_slot: None,
            kind: crate::claude::accounts::AccountKind::Claude,
        }
    }

    #[test]
    fn closed_account_syncs_then_launches_with_its_data_dir() {
        let t = crate::claude::testutil::tmp();
        let (root, default) = (t.path().join("work"), t.path().join("default"));
        let ops = Fake::new(None);
        assert_eq!(
            open_account(&ops, &acct(&root), &default),
            Ok(Outcome::Launched)
        );
        assert_eq!(
            ops.calls(),
            ["sync".to_string(), format!("launch Some({root:?})")]
        );
    }

    #[test]
    fn default_account_launches_without_a_data_dir() {
        let t = crate::claude::testutil::tmp();
        let default = t.path().join("default");
        let ops = Fake::new(None);
        assert_eq!(
            open_account(&ops, &acct(&default), &default),
            Ok(Outcome::Launched)
        );
        assert_eq!(ops.calls(), ["sync", "launch None"]);
        assert_eq!(launch_spec(&default, &default).user_data_dir, None);
        let other = t.path().join("other");
        assert_eq!(launch_spec(&other, &default).user_data_dir, Some(other));
    }

    #[test]
    fn running_with_nothing_pending_only_raises() {
        let t = crate::claude::testutil::tmp();
        let (root, default) = (t.path().join("work"), t.path().join("default"));
        let ops = Fake::new(Some((&root, 42)));
        assert_eq!(
            open_account(&ops, &acct(&root), &default),
            Ok(Outcome::Raised)
        );
        assert_eq!(ops.calls(), ["raise 42"]);
    }

    #[test]
    fn a_failed_raise_is_reported() {
        let t = crate::claude::testutil::tmp();
        let (root, default) = (t.path().join("work"), t.path().join("default"));
        let mut ops = Fake::new(Some((&root, 42)));
        ops.raise_fails = true;
        assert_eq!(open_account(&ops, &acct(&root), &default), Err("x".into()));
    }

    #[test]
    fn running_with_pending_sessions_quits_syncs_and_relaunches() {
        let t = crate::claude::testutil::tmp();
        let (root, default) = (t.path().join("work"), t.path().join("default"));
        let mut ops = Fake::new(Some((&root, 42)));
        ops.pending = 3;
        ops.alive_for.set(2);
        assert_eq!(
            open_account(&ops, &acct(&root), &default),
            Ok(Outcome::Launched)
        );
        assert_eq!(
            ops.calls(),
            ["quit 42", "sleep 1", "sleep 1", "sync"]
                .map(String::from)
                .into_iter()
                .chain([format!("launch Some({root:?})")])
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn a_window_that_never_quits_is_raised_after_30_s_and_not_killed() {
        let t = crate::claude::testutil::tmp();
        let (root, default) = (t.path().join("work"), t.path().join("default"));
        let mut ops = Fake::new(Some((&root, 42)));
        ops.pending = 1;
        ops.alive_for.set(u32::MAX);
        assert_eq!(
            open_account(&ops, &acct(&root), &default),
            Ok(Outcome::TimedOut)
        );
        let calls = ops.calls();
        assert_eq!(
            calls.iter().filter(|c| *c == "sleep 1").count() as u64,
            QUIT_WAIT_SECS
        );
        assert_eq!(calls.first().unwrap(), "quit 42");
        assert_eq!(calls.last().unwrap(), "raise 42");
        assert!(!calls.iter().any(|c| c == "sync" || c.starts_with("launch")));
    }

    #[test]
    fn an_unsupported_quit_is_an_error_and_launches_nothing() {
        let t = crate::claude::testutil::tmp();
        let (root, default) = (t.path().join("work"), t.path().join("default"));
        let mut ops = Fake::new(Some((&root, 42)));
        ops.pending = 1;
        ops.quit = Err(OpsError::Unsupported("shortcut: no quit on this OS"));
        let e = open_account(&ops, &acct(&root), &default).unwrap_err();
        assert!(e.contains("not supported"), "{e}");
        assert_eq!(ops.calls(), ["quit 42"]);
    }

    #[test]
    fn with_three_accounts_open_launches_the_one_asked_for_by_id() {
        let t = crate::claude::testutil::tmp();
        let default = t.path().join("default");
        let roots: Vec<_> = ["a", "b", "c"].iter().map(|n| t.path().join(n)).collect();
        let accts: Vec<_> = ["one", "two", "three"]
            .iter()
            .zip(&roots)
            .map(|(id, r)| Account {
                id: id.to_string(),
                name: id.to_string(),
                data_dir: r.clone(),
                group: None,
                color_slot: None,
                kind: crate::claude::accounts::AccountKind::Claude,
            })
            .collect();
        let ops = Fake::new(None);
        assert_eq!(
            open_by_id(&ops, &accts, "three", &default),
            Ok(Outcome::Launched)
        );
        assert_eq!(
            ops.calls(),
            ["sync".to_string(), format!("launch Some({:?})", roots[2])]
        );
    }

    #[test]
    fn an_unknown_id_errors_cleanly_and_names_the_known_ones() {
        let t = crate::claude::testutil::tmp();
        let ops = Fake::new(None);
        let accts = [acct(&t.path().join("w"))];
        let e = open_by_id(&ops, &accts, "nope", t.path()).unwrap_err();
        assert!(e.contains("nope") && e.contains("work"), "{e}");
        assert!(ops.calls().is_empty());
        let e = open_by_id(&ops, &[], "nope", t.path()).unwrap_err();
        assert!(e.contains("none"), "{e}");
    }

    #[test]
    fn the_launch_runs_while_the_sync_is_still_held() {
        let t = crate::claude::testutil::tmp();
        let (root, default) = (t.path().join("work"), t.path().join("default"));
        let ops = Fake::new(None);
        open_account(&ops, &acct(&root), &default).unwrap();
        assert_eq!(ops.launched_held.get(), Some(true));
        let mut ops = Fake::new(Some((&root, 42)));
        ops.pending = 1;
        ops.alive_for.set(1);
        open_account(&ops, &acct(&root), &default).unwrap();
        assert_eq!(ops.launched_held.get(), Some(true));
    }

    #[test]
    fn a_second_open_of_the_same_account_is_refused_and_the_id_frees_after() {
        let t = crate::claude::testutil::tmp();
        let (root, default) = (t.path().join("work"), t.path().join("default"));
        let accts = vec![acct(&root)];
        let inflight = std::rc::Rc::new(InFlight::default());
        let ops = Fake::new(None);
        let second = std::rc::Rc::new(RefCell::new(None));
        {
            let (inflight, second, accts, default) = (
                inflight.clone(),
                second.clone(),
                accts.clone(),
                default.clone(),
            );
            *ops.on_launch.borrow_mut() = Some(Box::new(move || {
                let other = Fake::new(None);
                *second.borrow_mut() =
                    Some(open_guarded(&inflight, &other, &accts, "work", &default));
            }));
        }
        assert_eq!(
            open_guarded(&inflight, &ops, &accts, "work", &default),
            Ok(Outcome::Launched)
        );
        assert_eq!(*second.borrow(), Some(Err("Already opening".to_string())));
        // Released: the next Open runs, and another account was never blocked.
        assert!(inflight.begin("work").is_some());
        let _held = inflight.begin("work");
        assert!(inflight.begin("home").is_some());
    }

    #[test]
    fn a_process_listing_error_fails_closed() {
        let t = crate::claude::testutil::tmp();
        let (root, default) = (t.path().join("work"), t.path().join("default"));
        let mut ops = Fake::new(None);
        ops.procs = Err("no table".into());
        assert!(open_account(&ops, &acct(&root), &default).is_err());
        assert!(ops.calls().is_empty());
    }

    /// Several accounts: a pid quits unless it is in `stuck`.
    struct Multi {
        procs: BTreeMap<PathBuf, (u32, f64)>,
        stuck: Vec<u32>,
        quit_pids: RefCell<Vec<u32>>,
        calls: RefCell<Vec<String>>,
        in_sync: Cell<bool>,
        launched_held: Cell<bool>,
    }

    impl Multi {
        fn new(running: &[(&Path, u32)], stuck: &[u32]) -> Multi {
            Multi {
                procs: running
                    .iter()
                    .map(|(r, pid)| (real_path(r), (*pid, 100.0)))
                    .collect(),
                stuck: stuck.to_vec(),
                quit_pids: RefCell::new(vec![]),
                calls: RefCell::new(vec![]),
                in_sync: Cell::new(false),
                launched_held: Cell::new(true),
            }
        }
        fn calls(&self) -> Vec<String> {
            self.calls.borrow().clone()
        }
    }

    impl Ops for Multi {
        fn procs(&self) -> Result<BTreeMap<PathBuf, (u32, f64)>, String> {
            Ok(self.procs.clone())
        }
        fn pending(&self, _: &Path, _: f64) -> u32 {
            0
        }
        fn sync_then(
            &self,
            then: &mut dyn FnMut() -> Result<(), OpsError>,
        ) -> Result<(), OpsError> {
            self.calls.borrow_mut().push("sync".into());
            self.in_sync.set(true);
            let r = then();
            self.in_sync.set(false);
            r
        }
        fn launch(&self, spec: &LaunchSpec) -> Result<(), OpsError> {
            self.calls
                .borrow_mut()
                .push(format!("launch {:?}", spec.user_data_dir));
            self.launched_held
                .set(self.launched_held.get() && self.in_sync.get());
            Ok(())
        }
        fn raise(&self, _: u32, _: &LaunchSpec) -> Result<(), OpsError> {
            Ok(())
        }
        fn quit(&self, pid: u32) -> Result<(), OpsError> {
            self.calls.borrow_mut().push(format!("quit {pid}"));
            self.quit_pids.borrow_mut().push(pid);
            Ok(())
        }
        fn alive(&self, pid: u32) -> bool {
            !self.quit_pids.borrow().contains(&pid) || self.stuck.contains(&pid)
        }
        fn sleep(&self, _: u64) {
            self.calls.borrow_mut().push("sleep".into());
        }
    }

    fn named(id: &str, root: &Path) -> Account {
        Account {
            id: id.into(),
            name: id.to_uppercase(),
            data_dir: root.to_path_buf(),
            group: None,
            color_slot: None,
            kind: crate::claude::accounts::AccountKind::Claude,
        }
    }

    #[test]
    fn restart_all_quits_then_relaunches_exactly_the_running_set() {
        let t = crate::claude::testutil::tmp();
        let r = |n: &str| t.path().join(n);
        let default = r("a");
        let accts = vec![
            named("a", &r("a")),
            named("b", &r("b")),
            named("c", &r("c")),
        ];
        let ops = Multi::new(&[(&r("a"), 1), (&r("c"), 3)], &[]);
        assert_eq!(restart_all(&ops, &accts, &default), Ok(vec![]));
        let calls = ops.calls();
        let at = |s: &str| calls.iter().position(|c| c == s).unwrap();
        assert!(at("quit 1") < at("sync") && at("quit 3") < at("sync"));
        assert_eq!(
            calls.iter().filter(|c| c.starts_with("launch")).count(),
            2,
            "{calls:?}"
        );
        assert!(
            calls.contains(&"launch None".to_string()),
            "default root has no flag"
        );
        assert!(calls.contains(&format!("launch Some({:?})", r("c"))));
        assert!(!calls.iter().any(|c| c.contains(&format!("{:?}", r("b")))));
        assert!(ops.launched_held.get(), "launches run inside the sync hold");
    }

    #[test]
    fn restart_all_leaves_a_stuck_window_alone_reopens_the_rest_and_reports_it() {
        let t = crate::claude::testutil::tmp();
        let r = |n: &str| t.path().join(n);
        let accts = vec![named("a", &r("a")), named("c", &r("c"))];
        let ops = Multi::new(&[(&r("a"), 1), (&r("c"), 3)], &[3]);
        let out = restart_all(&ops, &accts, &r("none")).unwrap();
        assert_eq!(out, ["C did not quit. Quit it yourself."]);
        let calls = ops.calls();
        let launches: Vec<_> = calls.iter().filter(|c| c.starts_with("launch")).collect();
        assert_eq!(launches.len(), 1, "{calls:?}");
        assert_eq!(*launches[0], format!("launch Some({:?})", r("a")));
        assert_eq!(
            calls.iter().filter(|c| *c == "sleep").count() as u64,
            QUIT_WAIT_SECS
        );
        assert_eq!(calls.iter().filter(|c| *c == "quit 3").count(), 1);
    }

    #[test]
    fn restart_all_with_nothing_running_launches_nothing() {
        let t = crate::claude::testutil::tmp();
        let accts = vec![named("a", &t.path().join("a"))];
        let ops = Multi::new(&[], &[]);
        assert_eq!(restart_all(&ops, &accts, &t.path().join("d")), Ok(vec![]));
        assert!(ops.calls().is_empty());
    }

    #[test]
    fn restart_all_refuses_when_the_process_listing_fails() {
        let t = crate::claude::testutil::tmp();
        let mut ops = Fake::new(None);
        ops.procs = Err("no table".into());
        let accts = vec![named("a", &t.path().join("a"))];
        assert!(restart_all(&ops, &accts, &t.path().join("d")).is_err());
        assert!(ops.calls().is_empty());
    }

    #[test]
    fn open_is_refused_while_a_restart_runs() {
        let t = crate::claude::testutil::tmp();
        let inflight = InFlight::default();
        let accts = vec![acct(&t.path().join("work"))];
        let held = inflight.begin(RESTART_SLOT);
        let ops = Fake::new(None);
        assert_eq!(
            open_guarded(&inflight, &ops, &accts, "work", t.path()),
            Err("A restart of Claude windows is running. Try again in a moment.".to_string())
        );
        assert!(ops.calls().is_empty());
        drop(held);
        assert!(open_guarded(&inflight, &ops, &accts, "work", t.path()).is_ok());
    }

    #[test]
    fn restart_is_refused_while_any_open_runs() {
        let t = crate::claude::testutil::tmp();
        let inflight = InFlight::default();
        let accts = vec![named("a", &t.path().join("a"))];
        let held = inflight.begin("a");
        let ops = Multi::new(&[(&t.path().join("a"), 1)], &[]);
        assert_eq!(
            restart_guarded(&inflight, &ops, &accts, t.path()),
            Err("An account is opening. Try again in a moment.".to_string())
        );
        assert!(ops.calls().is_empty());
        drop(held);
        assert!(restart_guarded(&inflight, &ops, &accts, t.path()).is_ok());
    }

    #[test]
    fn an_unsupported_restart_has_its_own_text() {
        let t = crate::claude::testutil::tmp();
        let accts = vec![named("a", &t.path().join("a"))];
        let mut ops = Fake::new(Some((&t.path().join("a"), 1)));
        ops.quit = Err(OpsError::Unsupported("shortcut"));
        assert_eq!(
            restart_all(&ops, &accts, t.path()),
            Err("Restarting Claude windows is not supported on this system yet.".to_string())
        );
    }

    #[test]
    fn a_second_restart_all_is_refused_while_one_runs() {
        let t = crate::claude::testutil::tmp();
        let inflight = InFlight::default();
        let accts = vec![named("a", &t.path().join("a"))];
        let _held = inflight.begin(RESTART_SLOT);
        let ops = Multi::new(&[(&t.path().join("a"), 1)], &[]);
        assert_eq!(
            restart_guarded(&inflight, &ops, &accts, &t.path().join("d")),
            Err("Already restarting".to_string())
        );
        assert!(ops.calls().is_empty());
        drop(_held);
        assert!(restart_guarded(&inflight, &ops, &accts, &t.path().join("d")).is_ok());
    }
}
