//! One sync pass over the accounts. No UI, no Tauri.
use crate::claude::accounts::{self, Account};
use crate::claude::environments::{forget_left, sync_environments};
use crate::claude::process::{running_roots, ProcessSource};
use crate::claude::records::{prune_dupes, prune_overwritten, sync_records};
use crate::claude::resolve::{resolve, Resolution};
use crate::claude::runctl::{acquire, guard_notify, State};
use crate::claude::scratch::{link_scratch, repair, split_groups};
use crate::claude::{root_key, utc_date, Counts, Ctx, Pair, SyncPaths};
use std::collections::BTreeSet;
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
        for a in members {
            match resolve(&a.data_dir, &seen) {
                Resolution::Folder(f) => pairs.push(Pair {
                    id: a.id.clone(),
                    root: a.data_dir.clone(),
                    folder: f,
                }),
                Resolution::Skipped(m) => log(&m),
                Resolution::Paused(m) => {
                    guard_notify(&sp, &utc_date(cfg.now), &a.data_dir, notifier, log)?;
                    paused = Some(m);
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
    if let Some(m) = paused {
        return Ok(end(SyncStatus::Paused(m)));
    }
    groups.retain(|(_, p)| p.len() >= 2);
    let environments_on = |name: &str| cfg.environment_groups.contains(&accounts::group_key(name));
    if !cfg.dry {
        // A group that is off is forgotten, so turning it on again joins the lists and deletes nothing.
        forget_left(&cfg.paths, groups.iter().filter(|(n, _)| environments_on(n)))?;
    }
    // Every account, not only the grouped ones: one that left a group still has links to split.
    let roots: Vec<PathBuf> = cfg.accounts.iter().map(|a| a.data_dir.clone()).collect();
    let mut ctx = Ctx::new(&cfg.paths, cfg.now, log);
    ctx.dry = cfg.dry;
    let probe = || running_roots(procs, &roots, &cfg.default_root);
    ctx.probe = Some(&probe);
    let mut counts = Counts::default();
    split_groups(&cfg.accounts, &ctx, &mut counts);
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
        };
        let cfg = SyncConfig {
            accounts: vec![acct("personal", &ra), acct("company", &rb)],
            paths: paths_in(t.path()),
            default_root: t.path().join("DefaultClaude"),
            now: NOW,
            lock_wait: Duration::ZERO,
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
        use crate::claude::scratch::enc;
        use std::os::unix::fs::symlink;
        let mut e = env();
        let (rc, c) = mk_root(e.t.path(), "C", "acctC");
        e.cfg.accounts.push(Account {
            id: "left".into(),
            name: "left".into(),
            data_dir: rc.clone(),
            group: None,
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
