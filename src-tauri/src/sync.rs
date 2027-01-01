//! One sync pass over the accounts. No UI, no Tauri.
use crate::claude::accounts::{self, Account};
use crate::claude::environments::{forget_left, sync_environments};
use crate::claude::process::{running_roots, ProcessSource};
use crate::claude::records::{forget_bases, prune_dupes, prune_overwritten, sync_records};
use crate::claude::resolve::{resolve, Resolution};
use crate::claude::runctl::{acquire, guard_notify, State};
use crate::claude::scratch::{link_scratch, repair, split_groups};
use crate::claude::{root_key, utc_date, Counts, Ctx, Pair, SyncPaths};
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::PathBuf;
use std::time::Duration;

pub struct SyncConfig {
    pub accounts: Vec<Account>,
    pub paths: SyncPaths,
    /// Data root of the account that starts without `--user-data-dir`.
    pub default_root: PathBuf,
    pub now: f64,
    /// 0 for a scheduled run; 10 s for an Open.
    pub lock_wait: Duration,
    /// Sync is on for macOS only until the Windows and Linux spike (plan task 0.3).
    pub os_supported: bool,
    /// Keys of the groups that share their saved environments too.
    pub environment_groups: Vec<String>,
    /// Report what would happen and write nothing (no state, no prune, no record, no link).
    pub dry: bool,
}

pub const OS_SYNC: bool = cfg!(target_os = "macos");

#[derive(Debug, PartialEq)]
pub enum SyncStatus {
    Done,
    Disabled(String),
    /// A lock is held: another Lydra run or the old agent-setup sync.
    Busy,
    Paused(String),
    /// Two accounts of a group are signed in to the same Claude login.
    SharedLogin(String),
    /// Fewer than 2 resolved roots.
    Idle,
    InvalidAccounts(String),
    Failed(String),
}

#[derive(Debug, PartialEq)]
pub struct SyncSummary {
    pub status: SyncStatus,
    pub counts: Counts,
    /// The pass was a dry run: the counts say what would happen.
    pub dry: bool,
}

fn end(status: SyncStatus) -> SyncSummary {
    SyncSummary {
        status,
        counts: Counts::default(),
        dry: false,
    }
}

/// Records, repair, then links: everything that writes between resolved roots.
/// `after_records` runs once the record step ends, ok or not, before repair and links.
pub fn sync_pairs_with(
    pairs: &[Pair],
    ctx: &Ctx,
    after_records: &dyn Fn() -> io::Result<()>,
) -> io::Result<Counts> {
    let mut c = Counts::default();
    let r = sync_records(pairs, ctx, &mut c);
    after_records()?;
    r?;
    repair(pairs, ctx, &mut c)?;
    link_scratch(pairs, ctx, &mut c)?;
    Ok(c)
}

pub fn sync_pairs(pairs: &[Pair], ctx: &Ctx) -> io::Result<Counts> {
    sync_pairs_with(pairs, ctx, &|| Ok(()))
}

pub fn run_pass(
    cfg: &SyncConfig,
    procs: &dyn ProcessSource,
    notifier: &dyn Fn(&str),
    log: &dyn Fn(&str),
) -> SyncSummary {
    if !cfg.os_supported {
        return end(SyncStatus::Disabled("disabled on this OS".into()));
    }
    if let Err(e) = accounts::validate(&cfg.accounts) {
        log(&format!("accounts invalid: {e}"));
        return end(SyncStatus::InvalidAccounts(e.to_string()));
    }
    let lock = match acquire(
        &[&cfg.paths.lock_file(), &cfg.paths.old_lock],
        cfg.lock_wait,
    ) {
        Ok(Some(l)) => l,
        Ok(None) => return end(SyncStatus::Busy),
        Err(e) => return end(SyncStatus::Failed(e.to_string())),
    };
    let r = pass_locked(cfg, procs, notifier, log);
    drop(lock);
    r.unwrap_or_else(|e| {
        log(&format!("sync failed: {e}"));
        end(SyncStatus::Failed(e.to_string()))
    })
}

fn pass_locked(
    cfg: &SyncConfig,
    procs: &dyn ProcessSource,
    notifier: &dyn Fn(&str),
    log: &dyn Fn(&str),
) -> io::Result<SyncSummary> {
    let sp = cfg.paths.state_file();
    let mut st = State::load(&sp);
    let seen: BTreeSet<String> = st
        .resolved_roots
        .iter()
        .map(|r| root_key(std::path::Path::new(r)))
        .collect();
    // Only accounts in a sync group have their sessions read or written, or are able to pause the pass.
    let (mut groups, mut paused) = (vec![], None);
    for (name, members) in accounts::sync_groups(&cfg.accounts) {
        let mut pairs = vec![];
        if let Some((a, b)) = members.iter().find_map(|a| Some((*a, accounts::same_login(members.iter().copied(), a)?))) {
            // Syncing would fill one account's folder with the other's sessions.
            let m = format!("{} and {} use the same Claude login", a.name, b.name);
            let notice = format!("{m}. Sync is paused until you sign in to the right account.");
            guard_notify(&sp, &utc_date(cfg.now), &m, &notice, notifier, log)?;
            paused = Some(SyncStatus::SharedLogin(m));
            continue;
        }
        for a in members {
            match resolve(&a.data_dir, &seen) {
                Resolution::Folder(f) => pairs.push(Pair {
                    id: a.id.clone(),
                    root: a.data_dir.clone(),
                    folder: f,
                }),
                Resolution::Skipped(m) => log(&m),
                Resolution::Paused(m) => {
                    let notice = "The Claude session layout changed. Session sync is paused.";
                    guard_notify(&sp, &utc_date(cfg.now), &m, notice, notifier, log)?;
                    paused = Some(SyncStatus::Paused(m));
                }
            }
        }
        groups.push((name, pairs));
    }
    let mut now_seen = seen.clone();
    now_seen.extend(groups.iter().flat_map(|(_, p)| p).map(|p| root_key(&p.root)));
    if now_seen != seen && !cfg.dry {
        st = State::load(&sp);
        st.resolved_roots = now_seen.into_iter().collect();
        st.save(&sp)?;
    }
    if let Some(status) = paused {
        return Ok(end(status));
    }
    groups.retain(|(_, p)| p.len() >= 2);
    let environments_on = |name: &str| cfg.environment_groups.contains(&accounts::group_key(name));
    if !cfg.dry {
        // The history (bases, environment lists) is what each folder held after the last pass with this group. An
        // account that signed in to another login, or came back to its group, is behind: against the others' history its
        // old records would read as fresh edits. So a group with such an account starts its history again.
        let folders: BTreeMap<_, _> = groups
            .iter()
            .flat_map(|(name, pairs)| pairs.iter().map(move |p| (name, p)))
            .map(|(name, p)| (root_key(&p.root), (accounts::group_key(name), p.folder.to_string_lossy().into_owned())))
            .collect();
        let mut st = State::load(&sp);
        let moved = |pairs: &[Pair]| {
            pairs.iter().map(|p| root_key(&p.root)).any(|k| st.folders.get(&k) != folders.get(&k))
        };
        for p in groups.iter().filter(|(_, p)| moved(p)).flat_map(|(_, p)| p) {
            forget_bases(&cfg.paths, &p.id)?;
        }
        // A group that is off is forgotten too, so turning it on again joins the lists and deletes nothing.
        forget_left(&cfg.paths, groups.iter().filter(|(n, p)| environments_on(n) && !moved(p)))?;
        if st.folders != folders {
            st.folders = folders;
            st.save(&sp)?;
        }
    }
    // Every Claude account, not only the grouped ones: one that left a group still has links to split.
    let removed = State::load(&sp).removed;
    let claude_accounts: Vec<Account> = cfg.accounts.iter().filter(|a| a.is_claude()).cloned().collect();
    let roots: Vec<PathBuf> = claude_accounts.iter().map(|a| a.data_dir.clone()).chain(removed.iter().cloned()).collect();
    let mut ctx = Ctx::new(&cfg.paths, cfg.now, log);
    ctx.dry = cfg.dry;
    let probe = || running_roots(procs, &roots, &cfg.default_root);
    ctx.probe = Some(&probe);
    let mut counts = Counts::default();
    split_groups(&claude_accounts, &removed, &ctx, &mut counts);
    if groups.is_empty() {
        if counts.any() {
            log(&format!("no group to sync: {}", counts.line()));
        }
        return Ok(SyncSummary {
            status: SyncStatus::Idle,
            counts,
            dry: cfg.dry,
        });
    }
    ctx.running = probe();
    if !ctx.dry {
        prune_overwritten(&ctx)?;
        prune_dupes(&ctx)?;
    }
    let save_written = || {
        let written = ctx.written.take();
        if written.is_empty() {
            return Ok(());
        }
        let mut st = State::load(&sp);
        st.record_written(&written, cfg.now, ctx.keep_secs);
        st.save(&sp)
    };
    // A group error ends the whole pass (fail closed).
    for (name, pairs) in &groups {
        let c = sync_pairs_with(pairs, &ctx, &save_written)
            .and_then(|mut c| {
                if environments_on(name) {
                    sync_environments(name, pairs, &ctx, &mut c)?;
                }
                Ok(c)
            })
            .inspect_err(|e| log(&format!("group {name:?}: sync failed: {e}")))?;
        if c.any() || cfg.dry {
            log(&format!("group {name:?}: {}", c.line()));
        }
        counts.add(&c);
    }
    Ok(SyncSummary {
        status: SyncStatus::Done,
        counts,
        dry: cfg.dry,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::process::ProcInfo;
    use crate::claude::real_path;
    use crate::claude::testutil::*;
    use serde_json::json;
    use std::cell::{Cell, RefCell};
    use std::fs;

    const MAIN: &str = "/Applications/Claude.app/Contents/MacOS/Claude";

    struct Fake(Result<Vec<ProcInfo>, String>);
    impl ProcessSource for Fake {
        fn list(&self) -> Result<Vec<ProcInfo>, String> {
            self.0.clone()
        }
    }

    fn running(roots: &[&std::path::Path]) -> Fake {
        Fake(Ok(roots
            .iter()
            .enumerate()
            .map(|(i, r)| ProcInfo {
                pid: i as u32 + 1,
                name: "Claude".into(),
                exe: MAIN.into(),
                args: vec![format!("--user-data-dir={}", r.display())],
                start: 1.0,
                ppid: None,
            })
            .collect()))
    }
    fn idle() -> Fake {
        running(&[])
    }

    struct Env {
        t: tempfile::TempDir,
        cfg: SyncConfig,
        a: PathBuf,
        b: PathBuf,
    }

    fn env() -> Env {
        let t = tmp();
        let (ra, a) = mk_root(t.path(), "A", "acctA");
        let (rb, b) = mk_root(t.path(), "B", "acctB");
        let acct = |id: &str, r: &PathBuf| Account {
            id: id.into(),
            name: id.into(),
            data_dir: r.clone(),
            group: Some("Main".into()),
            color_slot: None,
            kind: accounts::AccountKind::Claude,
        };
        let cfg = SyncConfig {
            accounts: vec![acct("personal", &ra), acct("company", &rb)],
            paths: paths_in(t.path()),
            default_root: t.path().join("DefaultClaude"),
            now: NOW,
            // Another test that starts a process holds a copy of the lock for a moment.
            lock_wait: Duration::from_secs(1),
            os_supported: true,
            environment_groups: vec![],
            dry: false,
        };
        Env { t, cfg, a, b }
    }

    fn pass(e: &Env, p: &dyn ProcessSource) -> SyncSummary {
        run_pass(&e.cfg, p, &|_| {}, &quiet)
    }

    #[test]
    fn disabled_on_an_unsupported_os_and_nothing_is_written() {
        let mut e = env();
        e.cfg.os_supported = false;
        rec(&e.a, "1", json!({}));
        assert_eq!(
            pass(&e, &idle()).status,
            SyncStatus::Disabled("disabled on this OS".into())
        );
        assert!(!e.b.join("local_1.json").exists());
        assert!(!e.cfg.paths.state_dir.exists());
    }

    #[test]
    fn the_default_flag_is_on_for_macos_only() {
        assert_eq!(OS_SYNC, cfg!(target_os = "macos"));
    }

    // py: one root missing is a no-op
    #[test]
    fn one_root_missing_is_a_no_op() {
        let mut e = env();
        e.cfg.accounts[1].data_dir = e.t.path().join("missing");
        rec(&e.a, "1", json!({}));
        let n = Cell::new(0);
        let r = run_pass(&e.cfg, &idle(), &|_| n.set(n.get() + 1), &quiet);
        assert_eq!(r.status, SyncStatus::Idle);
        assert_eq!(n.get(), 0, "no notice");
    }

    // py: layout guard notifies / once per day
    #[test]
    fn layout_guard_pauses_and_notifies_once_per_day() {
        let mut e = env();
        fs::write(
            e.cfg.accounts[1].data_dir.join("config.json"),
            r#"{"lastKnownAccountUuid":"changed"}"#,
        )
        .unwrap();
        rec(&e.a, "1", json!({}));
        let seen = RefCell::new(vec![]);
        let note = |m: &str| seen.borrow_mut().push(m.to_string());
        let st = State {
            resolved_roots: vec![e.cfg.accounts[1].data_dir.to_string_lossy().into_owned()],
            ..Default::default()
        };
        st.save(&e.cfg.paths.state_file()).unwrap();
        let r = run_pass(&e.cfg, &idle(), &note, &quiet);
        assert!(matches!(r.status, SyncStatus::Paused(_)));
        assert_eq!(seen.borrow().len(), 1);
        assert!(
            !e.b.join("local_1.json").exists(),
            "paused: nothing written"
        );
        run_pass(&e.cfg, &idle(), &note, &quiet);
        assert_eq!(seen.borrow().len(), 1, "once per day");
        e.cfg.now += 86400.0;
        run_pass(&e.cfg, &idle(), &note, &quiet);
        assert_eq!(seen.borrow().len(), 2);
    }

    /// A sign-in that lands in the wrong window must not spread sessions, and the way back must not undo newer edits.
    #[test]
    fn a_shared_login_pauses_and_a_return_brings_no_old_edits() {
        let mut e = env();
        let (pa, pb) = (rec(&e.a, "1", json!({"title": "old"})), rec(&e.b, "1", json!({"title": "old"})));
        set_mtime(&pa, NOW - 100.0);
        set_mtime(&pb, NOW - 100.0);
        assert_eq!(pass(&e, &idle()).status, SyncStatus::Done);
        // A renamed group keeps its history: the next pass finds the folders as they were.
        let sp = e.cfg.paths.state_file();
        let mut st = State::load(&sp);
        st.rename_group("Main", "Team");
        st.save(&sp).unwrap();
        e.cfg.accounts.iter_mut().for_each(|a| a.group = Some("Team".into()));
        pass(&e, &idle());
        assert_eq!(State::load(&sp).folders, st.folders);

        let cfg = e.cfg.accounts[0].data_dir.join("config.json");
        let sign_in = |acct: &str, org: &str| {
            fs::create_dir_all(cfg.with_file_name("claude-code-sessions").join(acct).join("org")).unwrap();
            fs::write(&cfg, json!({"lastKnownAccountUuid": acct, "lastActiveOrgUuid": org}).to_string()).unwrap();
        };
        let wrong = cfg.with_file_name("claude-code-sessions").join("acctB/org/local_1.json");
        fs::write(e.cfg.accounts[1].data_dir.join("config.json"), r#"{"lastKnownAccountUuid":"acctB","lastActiveOrgUuid":"o"}"#).unwrap();

        sign_in("acctB", "o");
        assert!(matches!(pass(&e, &idle()).status, SyncStatus::SharedLogin(_)));
        // Signing out of one of the two ends the pause, and its folder gets nothing.
        fs::write(&cfg, json!({"lastKnownAccountUuid": "acctB", "lastActiveOrgUuid": "o", "windowSizeWasSignedIn": false}).to_string()).unwrap();
        assert_eq!(pass(&e, &idle()).status, SyncStatus::Idle);
        assert!(!wrong.exists(), "nothing copied");

        // Another workspace of the same email is a login of its own.
        sign_in("acctB", "other");
        assert_eq!(pass(&e, &idle()).status, SyncStatus::Done);
        rec(&e.b, "1", json!({"title": "new"}));
        set_mtime(&pb, NOW);
        pass(&e, &idle());
        assert_eq!(read(&wrong)["title"], "new");

        sign_in("acctA", "o");
        pass(&e, &idle());
        assert_eq!((&read(&pa)["title"], &read(&pb)["title"]), (&json!("new"), &json!("new")));
    }

    // py: run: brand-new account does not pause the others, resolved_roots recorded
    #[test]
    fn brand_new_account_does_not_pause_the_others() {
        let mut e = env();
        let newr = e.t.path().join("NEW");
        fs::create_dir(&newr).unwrap();
        fs::write(newr.join("config.json"), "{}").unwrap();
        e.cfg.accounts.push(Account {
            id: "third".into(),
            name: "t".into(),
            data_dir: newr,
            group: None,
            color_slot: None,
            kind: accounts::AccountKind::Claude,
        });
        rec(&e.a, "1", json!({}));
        let r = pass(&e, &idle());
        assert_eq!(r.status, SyncStatus::Done);
        assert!(e.b.join("local_1.json").exists());
        let st = State::load(&e.cfg.paths.state_file());
        let mut want: Vec<String> = e.cfg.accounts[..2]
            .iter()
            .map(|a| root_key(&a.data_dir))
            .collect();
        want.sort();
        assert_eq!(st.resolved_roots, want);
    }

    #[test]
    fn an_account_outside_the_group_is_never_read_written_or_able_to_pause() {
        let mut e = env();
        let (rc, c) = mk_root(e.t.path(), "C", "acctC");
        // C has its own record, and a changed layout while it is listed as resolved.
        fs::write(rc.join("config.json"), r#"{"lastKnownAccountUuid":"changed"}"#).unwrap();
        let st = State {
            resolved_roots: vec![rc.to_string_lossy().into_owned()],
            ..Default::default()
        };
        st.save(&e.cfg.paths.state_file()).unwrap();
        e.cfg.accounts.push(Account {
            id: "solo".into(),
            name: "solo".into(),
            data_dir: rc,
            group: None,
            color_slot: None,
            kind: accounts::AccountKind::Claude,
        });
        for a in &mut e.cfg.accounts[..2] {
            a.group = Some("Work".into());
        }
        let own = rec(&c, "c1", json!({"title": "mine"}));
        rec(&e.a, "1", json!({}));
        let n = Cell::new(0);
        let r = run_pass(&e.cfg, &idle(), &|_| n.set(n.get() + 1), &quiet);
        assert_eq!(r.status, SyncStatus::Done);
        assert!(e.b.join("local_1.json").exists());
        assert!(!c.join("local_1.json").exists());
        assert_eq!(read(&own)["title"], "mine");
        assert!(!e.a.join("local_c1.json").exists() && !e.b.join("local_c1.json").exists());
        assert_eq!(n.get(), 0, "no notice");
    }

    // py: update into running root deferred, old backups pruned
    #[test]
    fn running_root_defers_and_old_backups_are_pruned() {
        let e = env();
        let pa = rec(&e.a, "3", json!({"title": "old"}));
        let pb = rec(&e.b, "3", json!({"title": "new"}));
        set_mtime(&pa, NOW - 100.0);
        set_mtime(&pb, NOW);
        let ob = e.cfg.paths.overwritten().join("company");
        fs::create_dir_all(&ob).unwrap();
        let stale = ob.join("19700101T000000Z-local_x.json");
        fs::write(&stale, "").unwrap();
        set_mtime(&stale, 1.0);
        let ra = e.cfg.accounts[0].data_dir.clone();
        let r = pass(&e, &running(&[&ra]));
        assert_eq!(r.counts.updated, 0);
        assert_eq!(read(&pa)["title"], "old");
        assert!(!stale.exists());
    }

    #[test]
    fn a_window_opened_mid_pass_defers_the_update() {
        struct Opens(Cell<bool>, PathBuf);
        impl ProcessSource for Opens {
            fn list(&self) -> Result<Vec<ProcInfo>, String> {
                match self.0.replace(true) {
                    true => running(&[&self.1]).list(),
                    false => idle().list(),
                }
            }
        }
        let e = env();
        let pa = rec(&e.a, "3", json!({"title": "old"}));
        set_mtime(&pa, NOW - 100.0);
        set_mtime(&rec(&e.b, "3", json!({"title": "new"})), NOW);
        let r = pass(&e, &Opens(Cell::new(false), e.cfg.accounts[0].data_dir.clone()));
        assert_eq!((r.counts.updated, r.counts.deferred), (0, 1));
        assert_eq!(read(&pa)["title"], "old");
    }

    // fail closed: a detection error writes nothing that waits on a running root
    #[test]
    fn a_detection_error_means_every_root_runs() {
        let e = env();
        let pa = rec(&e.a, "3", json!({"title": "old"}));
        let pb = rec(&e.b, "3", json!({"title": "new"}));
        set_mtime(&pa, NOW - 100.0);
        set_mtime(&pb, NOW);
        let r = pass(&e, &Fake(Err("ps failed".into())));
        assert_eq!(r.counts.updated, 0);
        assert_eq!(read(&pa)["title"], "old");
        rec(&e.b, "9", json!({}));
        assert_eq!(
            pass(&e, &Fake(Err("ps failed".into()))).counts.copied,
            1,
            "a new record still copies"
        );
        assert_eq!(pass(&e, &idle()).counts.updated, 1);
    }

    // py: sync records what it wrote per root / written entries older than 30 days pruned
    #[test]
    fn sync_records_what_it_wrote_per_root() {
        let mut e = env();
        rec(&e.a, "w1", json!({}));
        pass(&e, &idle());
        let st = State::load(&e.cfg.paths.state_file());
        let (ra, rb) = (
            root_key(&e.cfg.accounts[0].data_dir),
            root_key(&e.cfg.accounts[1].data_dir),
        );
        assert!(
            st.written[&rb].contains_key("w1")
                && !st.written.get(&ra).is_some_and(|m| m.contains_key("w1"))
        );
        let mut st = st;
        st.written
            .entry(ra.clone())
            .or_default()
            .insert("stale".into(), NOW - 40.0 * 86400.0);
        st.save(&e.cfg.paths.state_file()).unwrap();
        rec(&e.a, "w2", json!({}));
        e.cfg.now = NOW + 10.0;
        pass(&e, &idle());
        let st = State::load(&e.cfg.paths.state_file());
        assert!(!st.written.get(&ra).is_some_and(|m| m.contains_key("stale")));
    }

    // review F5: a trailing slash or a link names the same root as the key stored earlier
    #[cfg(unix)]
    #[test]
    fn a_trailing_slash_or_symlinked_data_dir_keeps_the_resolved_before_rule() {
        let mut e = env();
        let real = e.cfg.accounts[1].data_dir.clone();
        let link = e.t.path().join("link-to-B");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        fs::write(
            real.join("config.json"),
            r#"{"lastKnownAccountUuid":"changed"}"#,
        )
        .unwrap();
        rec(&e.a, "1", json!({}));
        for spelling in [PathBuf::from(format!("{}/", real.display())), link] {
            e.cfg.accounts[1].data_dir = spelling;
            let st = State {
                resolved_roots: vec![real.to_string_lossy().into_owned()],
                ..Default::default()
            };
            st.save(&e.cfg.paths.state_file()).unwrap();
            let r = run_pass(&e.cfg, &idle(), &|_| {}, &quiet);
            assert!(
                matches!(r.status, SyncStatus::Paused(_)),
                "{:?}",
                e.cfg.accounts[1].data_dir
            );
            assert!(!e.b.join("local_1.json").exists());
        }
    }

    // review F6: the written entries are saved before repair and links run
    #[cfg(unix)]
    #[test]
    fn a_later_step_error_keeps_the_written_entries() {
        use std::os::unix::fs::PermissionsExt;
        let e = env();
        let s1 = e.cfg.accounts[0]
            .data_dir
            .join("scratch-workspaces/acctA/org/scratch-s1");
        mkdir(&s1, &[("f", "x")]);
        rec(&e.a, "w1", json!({"cwd": s1}));
        let ro = e.cfg.accounts[1].data_dir.join("scratch-workspaces");
        fs::create_dir_all(&ro).unwrap();
        fs::set_permissions(&ro, fs::Permissions::from_mode(0o555)).unwrap();
        let r = pass(&e, &idle());
        fs::set_permissions(&ro, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(matches!(r.status, SyncStatus::Failed(_)), "{:?}", r.status);
        assert!(e.b.join("local_w1.json").exists());
        let st = State::load(&e.cfg.paths.state_file());
        assert!(st.written[&root_key(&e.cfg.accounts[1].data_dir)].contains_key("w1"));
    }

    #[cfg(unix)]
    #[test]
    fn an_account_that_left_the_group_gets_its_own_scratch_and_chat_copy() {
        use crate::claude::scratch::{enc, links_into};
        use std::os::unix::fs::symlink;
        let mut e = env();
        let (rc, c) = mk_root(e.t.path(), "C", "acctC");
        e.cfg.accounts.push(Account {
            id: "left".into(),
            name: "left".into(),
            data_dir: rc.clone(),
            group: None,
            color_slot: None,
            kind: accounts::AccountKind::Claude,
        });
        let area = |i: usize, acct: &str| {
            let d = e.cfg.accounts[i].data_dir.join("scratch-workspaces");
            d.join(acct).join("org")
        };
        let (a, b, left) = (area(0, "acctA"), area(1, "acctB"), area(2, "acctC"));
        let chat = |p: &std::path::Path| {
            let name = enc(&p.to_string_lossy());
            e.cfg.paths.claude_projects.join(name)
        };
        mkdir(&a.join("s1"), &[("f", "x"), ("sub/g", "y")]);
        mkdir(&chat(&a.join("s1")), &[("chat.jsonl", "one\n")]);
        for d in [&b, &left] {
            fs::create_dir_all(d).unwrap();
            symlink(real_path(&a.join("s1")), d.join("s1")).unwrap();
            symlink(chat(&a.join("s1")), chat(&d.join("s1"))).unwrap();
        }
        symlink(a.join("gone"), left.join("gone")).unwrap();
        rec(&c, "1", json!({"cwd": left.join("s1")}));
        let linked = |p: PathBuf| fs::symlink_metadata(p).unwrap().is_symlink();

        // The window of the other side is open: nothing changes yet.
        let r = pass(&e, &running(&[&e.cfg.accounts[0].data_dir]));
        assert_eq!(r.counts.deferred, 3);
        assert!(linked(left.join("s1")) && linked(chat(&left.join("s1"))));

        assert_eq!(pass(&e, &idle()).counts.repaired, 3);
        assert!(!linked(left.join("s1")) && !linked(chat(&left.join("s1"))));
        assert!(fs::symlink_metadata(left.join("gone")).is_err());
        assert_eq!(fs::read_to_string(left.join("s1/sub/g")).unwrap(), "y");
        fs::write(chat(&left.join("s1")).join("chat.jsonl"), "two\n").unwrap();
        let kept = fs::read_to_string(chat(&a.join("s1")).join("chat.jsonl"));
        assert_eq!(kept.unwrap(), "one\n", "the other account's chat stays");
        assert!(linked(b.join("s1")) && linked(chat(&b.join("s1"))));
        assert_eq!(pass(&e, &idle()).counts, Counts::default(), "stable");

        // The account whose folder the other one links into is removed from Lydra. No group is left.
        let gone = e.cfg.accounts.remove(0).data_dir;
        // The removed account's folder links into the other one too.
        let b_root = e.cfg.accounts[0].data_dir.clone();
        let back = a.join("s2");
        mkdir(&b.join("s2"), &[("f", "z")]);
        symlink(real_path(&b.join("s2")), &back).unwrap();
        let blocks = |e: &Env| links_into(&[], &[gone.clone(), b_root.clone()], &b_root, &e.cfg.paths.claude_projects);
        assert!(blocks(&e), "b cannot go to the Trash yet");
        let mut st = State::load(&e.cfg.paths.state_file());
        st.removed.push(gone.clone());
        st.save(&e.cfg.paths.state_file()).unwrap();
        let r = pass(&e, &running(&[&gone]));
        assert_eq!((r.status, r.counts.deferred), (SyncStatus::Idle, 3));
        assert_eq!(pass(&e, &idle()).counts.repaired, 3);
        assert!(!linked(b.join("s1")) && !linked(chat(&b.join("s1"))));
        assert_eq!(fs::read_to_string(b.join("s1/sub/g")).unwrap(), "y");
        assert!(a.join("s1/f").exists() && !linked(back.clone()) && !blocks(&e));
        assert_eq!(fs::read_to_string(back.join("f")).unwrap(), "z");
    }

    // review F3 / py: dry-run changes nothing
    #[test]
    fn a_dry_pass_counts_and_writes_nothing() {
        let mut e = env();
        e.cfg.dry = true;
        rec(&e.a, "dry", json!({}));
        let old = e.cfg.paths.overwritten().join("company");
        fs::create_dir_all(&old).unwrap();
        let stale = old.join("19700101T000000Z-local_x.json");
        fs::write(&stale, "").unwrap();
        set_mtime(&stale, 1.0);
        let r = pass(&e, &idle());
        assert_eq!((r.status, r.counts.copied), (SyncStatus::Done, 1));
        assert!(!e.b.join("local_dry.json").exists());
        assert!(stale.exists(), "no prune");
        assert!(!e.cfg.paths.state_file().exists(), "no state");
    }

    #[test]
    fn two_passes_never_overlap_and_the_old_lock_blocks() {
        let e = env();
        rec(&e.a, "1", json!({}));
        let theirs = acquire(&[&e.cfg.paths.old_lock], Duration::ZERO)
            .unwrap()
            .unwrap();
        assert_eq!(pass(&e, &idle()).status, SyncStatus::Busy);
        assert!(!e.b.join("local_1.json").exists());
        drop(theirs);
        assert_eq!(pass(&e, &idle()).status, SyncStatus::Done);
    }

    #[test]
    fn duplicate_accounts_refuse_the_pass() {
        let mut e = env();
        e.cfg.accounts[1].data_dir = e.cfg.accounts[0].data_dir.clone();
        assert!(matches!(
            pass(&e, &idle()).status,
            SyncStatus::InvalidAccounts(_)
        ));
    }

    #[test]
    fn real_path_is_used_for_running_roots() {
        let e = env();
        let ra = real_path(&e.cfg.accounts[0].data_dir);
        assert_eq!(
            running_roots(
                &running(&[&ra]),
                &[e.cfg.accounts[0].data_dir.clone()],
                &e.cfg.default_root
            )
            .len(),
            1
        );
    }
}
