//! Session record sync: the union of `local_<u>.json` and `deleted_<u>` across roots.
use super::scratch::rewrite_record;
use super::{
    first_free, lexists, move_path, mtime, root_key, secs, tmp_sibling, utc_stamp,
    write_bytes_atomic, Counts, Ctx, Pair, MTIME_SLACK,
};
use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::Path;

pub fn uuids(folders: &[&Path]) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for d in folders {
        for e in fs::read_dir(d).into_iter().flatten().flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if let Some(u) = n
                .strip_prefix("local_")
                .and_then(|x| x.strip_suffix(".json"))
            {
                out.insert(u.to_string());
            } else if let Some(u) = n.strip_prefix("deleted_") {
                out.insert(u.to_string());
            }
        }
    }
    out
}

/// A record is valid when it is a JSON object whose `sessionId` equals its file stem.
pub fn valid_bytes(data: &[u8], stem: &str) -> bool {
    parse_lenient(data)
        .and_then(|v| v.get("sessionId")?.as_str().map(|s| s == stem))
        .unwrap_or(false)
}

/// Byte ranges (quotes included) of every JSON string token.
pub fn string_tokens(d: &[u8]) -> Vec<(usize, usize)> {
    let (mut out, mut i) = (vec![], 0);
    while i < d.len() {
        if d[i] == b'"' {
            let s = i;
            i += 1;
            while i < d.len() && d[i] != b'"' {
                i += if d[i] == b'\\' { 2 } else { 1 };
            }
            if i >= d.len() {
                break;
            }
            out.push((s, i + 1));
        }
        i += 1;
    }
    out
}

fn hex4(b: &[u8]) -> Option<u32> {
    (b.len() >= 4)
        .then(|| {
            std::str::from_utf8(&b[..4])
                .ok()
                .and_then(|h| u32::from_str_radix(h, 16).ok())
        })
        .flatten()
}

/// A string token with every lone `\uD800`-`\uDFFF` escape replaced by `\ufffd`. JS `JSON.stringify` can write
/// lone surrogates; serde_json refuses them.
pub fn lone_fix(tok: &[u8]) -> Vec<u8> {
    let (mut out, mut i) = (Vec::with_capacity(tok.len()), 0);
    while i < tok.len() {
        if tok[i] == b'\\' && i + 1 < tok.len() {
            if tok[i + 1] == b'u' {
                if let Some(cp) = tok.get(i + 2..).and_then(hex4) {
                    let low = |at: usize| {
                        tok.get(at..)
                            .filter(|r| r.starts_with(b"\\u"))
                            .and_then(|r| hex4(&r[2..]))
                            .filter(|l| (0xDC00..0xE000).contains(l))
                    };
                    if (0xD800..0xDC00).contains(&cp) && low(i + 6).is_some() {
                        out.extend_from_slice(&tok[i..i + 12]);
                        i += 12;
                    } else if (0xD800..0xE000).contains(&cp) {
                        out.extend_from_slice(b"\\ufffd");
                        i += 6;
                    } else {
                        out.extend_from_slice(&tok[i..i + 6]);
                        i += 6;
                    }
                    continue;
                }
            }
            out.extend_from_slice(&tok[i..i + 2]);
            i += 2;
        } else {
            out.push(tok[i]);
            i += 1;
        }
    }
    out
}

/// Parses a record; lone surrogate escapes read as U+FFFD instead of failing.
pub fn parse_lenient(data: &[u8]) -> Option<serde_json::Value> {
    if let Ok(v) = serde_json::from_slice(data) {
        return Some(v);
    }
    let (mut out, mut at) = (Vec::with_capacity(data.len()), 0);
    for (s, e) in string_tokens(data) {
        out.extend_from_slice(&data[at..s]);
        out.extend_from_slice(&lone_fix(&data[s..e]));
        at = e;
    }
    out.extend_from_slice(&data[at..]);
    serde_json::from_slice(&out).ok()
}

fn atomic_copy(src: &Path, dst: &Path) -> io::Result<()> {
    let tmp = tmp_sibling(dst);
    fs::copy(src, &tmp)?;
    filetime::set_file_mtime(&tmp, mtime(src)?)?;
    fs::rename(tmp, dst)
}

/// Copies the record about to be overwritten to `overwritten/<account id>/<stamp>-local_<u>.json`.
pub fn backup_record(ctx: &Ctx, id: &str, dst: &Path, u: &str) -> io::Result<()> {
    let bk = ctx.paths.overwritten().join(id);
    fs::create_dir_all(&bk)?;
    let to = bk.join(format!("{}-local_{u}.json", utc_stamp(ctx.now)));
    fs::copy(dst, &to)?;
    // fs::copy keeps the source mtime on macOS; prune_overwritten ages a backup by its own mtime, from now.
    filetime::set_file_mtime(
        &to,
        filetime::FileTime::from_unix_time(ctx.now.floor() as i64, 0),
    )
}

fn prune_under(base: &Path, cutoff: f64, age: &dyn Fn(&Path) -> f64) -> io::Result<()> {
    for d in fs::read_dir(base).into_iter().flatten().flatten() {
        for f in fs::read_dir(d.path()).into_iter().flatten().flatten() {
            let p = f.path();
            if age(&p) < cutoff {
                match fs::symlink_metadata(&p)?.is_dir() {
                    true => fs::remove_dir_all(&p)?,
                    false => fs::remove_file(&p)?,
                }
            }
        }
    }
    Ok(())
}

pub fn prune_overwritten(ctx: &Ctx) -> io::Result<()> {
    prune_under(&ctx.paths.overwritten(), ctx.now - ctx.keep_secs, &|p| {
        mtime(p).map(secs).unwrap_or(f64::MAX)
    })
}

pub fn prune_dupes(ctx: &Ctx) -> io::Result<()> {
    // ctime: the rename into scratch-dupes sets it, while mtime keeps the folder's old one
    prune_under(&ctx.paths.dupes(), ctx.now - ctx.keep_secs, &|p| {
        change_time(p)
    })
}

#[cfg(unix)]
fn change_time(p: &Path) -> f64 {
    use std::os::unix::fs::MetadataExt;
    fs::symlink_metadata(p)
        .map(|m| m.ctime() as f64 + m.ctime_nsec() as f64 / 1e9)
        .unwrap_or(f64::MAX)
}

// shortcut: Windows has no ctime here, so the birth time stands in; a folder moved into scratch-dupes keeps its old one.
// Ceiling: dupes there are pruned by age since creation, not since the move. Revisit with the Windows spike (plan task 0.3).
#[cfg(not(unix))]
fn change_time(p: &Path) -> f64 {
    fs::symlink_metadata(p)
        .and_then(|m| m.created())
        .map(|t| {
            t.duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs_f64())
                .unwrap_or(0.0)
        })
        .unwrap_or(f64::MAX)
}

/// Copies, updates and deletes records between the resolved roots.
/// - Delete wins: the record moves to `removed/`, never unlinked. The move waits while its root runs.
/// - Newest mtime wins (1 s slack). An update into a running root waits; a missing record is still copied in.
/// - shortcut: the whole record wins, so a session changed in two windows loses the older side's fields; field merge is issue #1
///   (backed up 30 days). Upgrade to a field-level merge: handoff 2026-11-26-session-sync-field-merge.
pub fn sync_records(pairs: &[Pair], ctx: &Ctx, c: &mut Counts) -> io::Result<()> {
    let folders: Vec<&Path> = pairs.iter().map(|p| p.folder.as_path()).collect();
    let rts: Vec<_> = pairs.iter().map(|p| p.root.clone()).collect();
    for u in uuids(&folders) {
        let (marker, local) = (format!("deleted_{u}"), format!("local_{u}.json"));
        if let Some(src) = folders.iter().find(|d| d.join(&marker).exists()) {
            for p in pairs {
                if !p.folder.join(&marker).exists() {
                    ctx.say(&format!("copy marker {marker} to {}", p.folder.display()));
                    c.deletes += 1;
                    if !ctx.dry {
                        atomic_copy(&src.join(&marker), &p.folder.join(&marker))?;
                    }
                }
                let rec = p.folder.join(&local);
                if rec.exists() {
                    if ctx.is_running(&p.root) {
                        ctx.say(&format!("delete deferred: {} running", p.root.display()));
                        c.deferred += 1;
                        continue;
                    }
                    let dest = ctx.paths.removed().join(&p.id);
                    ctx.say(&format!("move {} to {}", rec.display(), dest.display()));
                    c.deletes += 1;
                    if !ctx.dry {
                        fs::create_dir_all(&dest)?;
                        let mut target = dest.join(&local);
                        if lexists(&target) {
                            target = first_free(dest.join(format!("{}-{local}", ctx.now as i64)));
                        }
                        move_path(&rec, &target)?;
                    }
                }
            }
            continue;
        }
        let mut best: Option<(filetime::FileTime, &Pair)> = None;
        for p in pairs {
            if let Ok(m) = mtime(&p.folder.join(&local)) {
                if best.is_none_or(|(b, _)| m > b) {
                    best = Some((m, p));
                }
            }
        }
        let Some((newest, src_pair)) = best else {
            continue;
        };
        let src = src_pair.folder.join(&local);
        for dst_pair in pairs {
            let dst = dst_pair.folder.join(&local);
            let updated = dst.exists();
            if updated && secs(newest) - secs(mtime(&dst)?) <= MTIME_SLACK {
                continue;
            }
            if updated && ctx.is_running(&dst_pair.root) {
                ctx.say(&format!(
                    "update deferred: {} running",
                    dst_pair.root.display()
                ));
                continue;
            }
            let mt = mtime(&src)?;
            let data = rewrite_record(&fs::read(&src)?, &rts, &dst_pair.root, &dst_pair.folder);
            if !valid_bytes(&data, &format!("local_{u}")) {
                c.invalid += 1;
                ctx.say(&format!("skip invalid {}", src.display()));
                continue;
            }
            ctx.say(&format!(
                "{} {} to {}",
                if updated { "update" } else { "copy" },
                src.display(),
                dst.display()
            ));
            if updated {
                c.updated += 1;
            } else {
                c.copied += 1;
            }
            if ctx.dry {
                continue;
            }
            if updated {
                backup_record(ctx, &dst_pair.id, &dst, &u)?;
            } else {
                ctx.written
                    .borrow_mut()
                    .push((root_key(&dst_pair.root), u.clone()));
            }
            write_bytes_atomic(&data, mt, &dst)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::*;
    use serde_json::json;
    use std::path::PathBuf;

    struct Env {
        _t: tempfile::TempDir,
        paths: crate::claude::SyncPaths,
        ra: PathBuf,
        a: PathBuf,
        rb: PathBuf,
        b: PathBuf,
    }

    fn env() -> Env {
        let t = tmp();
        let (ra, a) = mk_root(t.path(), "A", "acctA");
        let (rb, b) = mk_root(t.path(), "B", "acctB");
        Env {
            paths: paths_in(t.path()),
            _t: t,
            ra,
            a,
            rb,
            b,
        }
    }

    impl Env {
        fn pairs(&self) -> Vec<Pair> {
            vec![
                pair("personal", &self.ra, &self.a),
                pair("company", &self.rb, &self.b),
            ]
        }
        fn go(&self, running: &[&Path]) -> (Counts, Vec<(String, String)>) {
            let mut ctx = Ctx::new(&self.paths, NOW, &quiet);
            ctx.running = running_of(running);
            let mut c = Counts::default();
            sync_records(&self.pairs(), &ctx, &mut c).unwrap();
            (c, ctx.written.into_inner())
        }
        fn removed(&self, id: &str, f: &str) -> PathBuf {
            self.paths.removed().join(id).join(f)
        }
    }

    // py: copy missing both directions / copy keeps mtime
    #[test]
    fn copy_missing_both_directions_keeps_mtime_to_the_nanosecond() {
        let e = env();
        let p1 = rec(&e.a, "1", json!({}));
        set_mtime(&p1, 1_700_000_000.123_456_7);
        rec(&e.b, "2", json!({}));
        let (c, _) = e.go(&[]);
        assert_eq!(c.copied, 2);
        assert!(e.b.join("local_1.json").exists() && e.a.join("local_2.json").exists());
        assert_eq!(
            mtime(&p1).unwrap(),
            mtime(&e.b.join("local_1.json")).unwrap(),
            "exact ns"
        );
    }

    // py: newer wins / overwritten record backed up
    #[test]
    fn newer_wins_and_the_old_record_is_backed_up_under_the_account_id() {
        let e = env();
        let pa = rec(&e.a, "3", json!({"title": "old"}));
        let pb = rec(&e.b, "3", json!({"title": "new"}));
        set_mtime(&pa, NOW - 100.0);
        set_mtime(&pb, NOW);
        let (c, _) = e.go(&[]);
        assert_eq!(c.updated, 1);
        assert_eq!(read(&pa)["title"], "new");
        let bk = e
            .paths
            .overwritten()
            .join("personal")
            .join(format!("{}-local_3.json", utc_stamp(NOW)));
        assert_eq!(read(&bk)["title"], "old");
    }

    // py: update into running root deferred (update part) / new record still copies into running root /
    // deferred update applies after window quits / updates are not counted as pending
    #[test]
    fn running_root_defers_updates_but_takes_new_records_and_updates_are_not_written() {
        let e = env();
        let pa = rec(&e.a, "3", json!({"title": "old"}));
        let pb = rec(&e.b, "3", json!({"title": "newest"}));
        set_mtime(&pa, NOW - 100.0);
        set_mtime(&pb, NOW + 50.0);
        let (c, w) = e.go(&[&e.ra]);
        assert_eq!(c.updated, 0);
        assert_eq!(read(&pa)["title"], "old", "deferred");
        assert!(w.is_empty());
        rec(&e.b, "newcopy", json!({}));
        let (c, w) = e.go(&[&e.ra]);
        assert_eq!(c.copied, 1, "a missing record is still copied in");
        assert!(e.a.join("local_newcopy.json").exists());
        assert_eq!(w, vec![(root_key(&e.ra), "newcopy".to_string())]);
        let (c, w) = e.go(&[]);
        assert_eq!(c.updated, 1);
        assert_eq!(
            read(&pa)["title"],
            "newest",
            "applies after the window quits"
        );
        assert!(w.is_empty(), "an update is never recorded as written");
    }

    // py: equal mtime skip
    #[test]
    fn mtimes_within_one_second_are_equal() {
        let e = env();
        let pa = rec(&e.a, "3", json!({"title": "a"}));
        let pb = rec(&e.b, "3", json!({"title": "b"}));
        set_mtime(&pa, NOW);
        set_mtime(&pb, NOW + 1.0);
        let (c, _) = e.go(&[]);
        assert_eq!(c.updated, 0);
        assert_eq!(read(&pa)["title"], "a");
        set_mtime(&pb, NOW + 1.5);
        assert_eq!(e.go(&[]).0.updated, 1);
    }

    // py: delete propagates / removed files backed up
    #[test]
    fn delete_propagates_and_records_move_to_removed_never_unlinked() {
        let e = env();
        rec(&e.a, "1", json!({"title": "x"}));
        rec(&e.b, "1", json!({"title": "x"}));
        fs::write(e.a.join("deleted_1"), "1700000000000").unwrap();
        let (c, _) = e.go(&[]);
        assert!(e.b.join("deleted_1").exists());
        assert!(!e.a.join("local_1.json").exists() && !e.b.join("local_1.json").exists());
        assert!(
            e.removed("personal", "local_1.json").exists()
                && e.removed("company", "local_1.json").exists()
        );
        assert_eq!(c.deletes, 3);
    }

    // new in Lydra: the move waits while the target root runs (the marker still copies)
    #[test]
    fn delete_move_waits_while_its_root_runs_and_runs_after() {
        let e = env();
        rec(&e.a, "1", json!({}));
        rec(&e.b, "1", json!({}));
        fs::write(e.a.join("deleted_1"), "1").unwrap();
        let (c, _) = e.go(&[&e.rb]);
        assert!(!e.a.join("local_1.json").exists(), "idle root: moved");
        assert!(e.b.join("local_1.json").exists(), "running root: kept");
        assert!(!e.removed("company", "local_1.json").exists());
        assert!(e.b.join("deleted_1").exists(), "marker copied");
        assert_eq!(c.deferred, 1);
        e.go(&[]);
        assert!(
            !e.b.join("local_1.json").exists() && e.removed("company", "local_1.json").exists(),
            "moves once the root is idle"
        );
    }

    #[test]
    fn a_second_removed_copy_gets_a_timestamp_prefix() {
        let e = env();
        rec(&e.a, "1", json!({"v": 2}));
        fs::create_dir_all(e.removed("personal", "")).unwrap();
        fs::write(e.removed("personal", "local_1.json"), "old").unwrap();
        fs::write(e.a.join("deleted_1"), "1").unwrap();
        e.go(&[]);
        assert_eq!(
            fs::read_to_string(e.removed("personal", "local_1.json")).unwrap(),
            "old"
        );
        assert!(e
            .removed("personal", &format!("{}-local_1.json", NOW as i64))
            .exists());
    }

    // py: invalid skipped
    #[test]
    fn invalid_records_are_skipped() {
        let e = env();
        fs::write(e.a.join("local_bad.json"), "{nope").unwrap();
        let p = rec(&e.a, "wrongid", json!({}));
        fs::rename(&p, e.a.join("local_other.json")).unwrap();
        let (c, _) = e.go(&[]);
        assert_eq!(c.invalid, 2);
        assert!(!e.b.join("local_bad.json").exists() && !e.b.join("local_other.json").exists());
    }

    // py: second run changes nothing
    #[test]
    fn second_run_changes_nothing() {
        let e = env();
        rec(&e.a, "1", json!({}));
        rec(&e.b, "2", json!({}));
        assert!(e.go(&[]).0.any());
        assert!(!e.go(&[]).0.any());
    }

    // py: 3 accounts: record copies to all / newest mtime wins across all / update deferred only for the running root /
    // delete marker reaches all roots
    #[test]
    fn three_accounts() {
        let t = tmp();
        let paths = paths_in(t.path());
        let mut pairs = vec![];
        for (n, id) in ["X", "Y", "Z"].iter().zip(["a", "b", "c"]) {
            let (r, f) = mk_root(t.path(), n, &format!("acct{n}"));
            pairs.push(pair(id, &r, &f));
        }
        let go = |running: &[&Path]| {
            let mut ctx = Ctx::new(&paths, NOW, &quiet);
            ctx.running = running_of(running);
            let mut c = Counts::default();
            sync_records(&pairs, &ctx, &mut c).unwrap();
            c
        };
        let f = |i: usize| pairs[i].folder.clone();
        rec(&f(0), "x1", json!({}));
        assert_eq!(go(&[]).copied, 2, "copies to all");
        assert!((0..3).all(|i| f(i).join("local_x1.json").exists()));
        for i in 0..3 {
            let p = rec(&f(i), "n1", json!({"title": format!("t{i}")}));
            set_mtime(&p, NOW - 100.0 + 40.0 * i as f64);
        }
        set_mtime(&f(1).join("local_n1.json"), NOW);
        assert_eq!(go(&[]).updated, 2);
        assert!(
            (0..3).all(|i| read(&f(i).join("local_n1.json"))["title"] == "t1"),
            "newest wins across all"
        );
        let p = rec(&f(0), "n1", json!({"title": "t0new"}));
        set_mtime(&p, NOW + 50.0);
        go(&[&pairs[2].root]);
        assert_eq!(read(&f(1).join("local_n1.json"))["title"], "t0new");
        assert_eq!(
            read(&f(2).join("local_n1.json"))["title"],
            "t1",
            "only the running root waits"
        );
        go(&[]);
        fs::write(f(1).join("deleted_x1"), "1").unwrap();
        go(&[]);
        assert!((0..3)
            .all(|i| f(i).join("deleted_x1").exists() && !f(i).join("local_x1.json").exists()));
    }

    // review B1: fs::copy keeps the source mtime on macOS, so an old record's backup was pruned at once
    #[test]
    fn a_backup_of_an_old_record_survives_the_next_prune() {
        let e = env();
        let src = rec(&e.a, "old", json!({}));
        set_mtime(&src, NOW - 40.0 * 86400.0);
        let mut ctx = Ctx::new(&e.paths, NOW, &quiet);
        backup_record(&ctx, "personal", &src, "old").unwrap();
        let bk = e
            .paths
            .overwritten()
            .join("personal")
            .join(format!("{}-local_old.json", utc_stamp(NOW)));
        prune_overwritten(&ctx).unwrap();
        assert!(bk.exists(), "backup is aged from the backup time");
        ctx.now = NOW + 31.0 * 86400.0;
        prune_overwritten(&ctx).unwrap();
        assert!(!bk.exists(), "and pruned 30 days later");
    }

    // review F2: a second clash in the same second keeps every copy
    #[test]
    fn a_third_removed_copy_in_the_same_second_keeps_all_three() {
        let e = env();
        rec(&e.a, "1", json!({"v": 3}));
        fs::create_dir_all(e.removed("personal", "")).unwrap();
        fs::write(e.removed("personal", "local_1.json"), "first").unwrap();
        fs::write(
            e.removed("personal", &format!("{}-local_1.json", NOW as i64)),
            "second",
        )
        .unwrap();
        fs::write(e.a.join("deleted_1"), "1").unwrap();
        e.go(&[]);
        assert_eq!(
            fs::read_to_string(e.removed("personal", "local_1.json")).unwrap(),
            "first"
        );
        assert_eq!(
            fs::read_to_string(e.removed("personal", &format!("{}-local_1.json", NOW as i64)))
                .unwrap(),
            "second"
        );
        assert_eq!(
            read(&e.removed("personal", &format!("{}-local_1.json-1", NOW as i64)))["v"],
            3
        );
    }

    // review F3 / py: dry-run changes nothing
    #[test]
    fn dry_run_counts_what_would_happen_and_writes_nothing() {
        let e = env();
        rec(&e.a, "dry", json!({}));
        let pa = rec(&e.a, "up", json!({"t": "old"}));
        let pb = rec(&e.b, "up", json!({"t": "new"}));
        set_mtime(&pa, NOW - 100.0);
        set_mtime(&pb, NOW);
        rec(&e.a, "gone", json!({}));
        fs::write(e.b.join("deleted_gone"), "1").unwrap();
        let lines = std::cell::RefCell::new(vec![]);
        let log = |m: &str| lines.borrow_mut().push(m.to_string());
        let mut ctx = Ctx::new(&e.paths, NOW, &log);
        ctx.dry = true;
        let mut c = Counts::default();
        sync_records(&e.pairs(), &ctx, &mut c).unwrap();
        assert_eq!((c.copied, c.updated, c.deletes), (1, 1, 2));
        assert!(!e.b.join("local_dry.json").exists());
        assert_eq!(read(&pa)["t"], "old");
        assert!(e.a.join("local_gone.json").exists() && !e.a.join("deleted_gone").exists());
        assert!(!e.paths.removed().exists() && !e.paths.overwritten().exists());
        assert!(ctx.written.borrow().is_empty());
        assert!(lines.borrow().iter().all(|l| l.starts_with("would ")));
    }

    #[test]
    fn a_record_with_a_wrong_session_id_after_rewrite_is_refused() {
        assert!(valid_bytes(br#"{"sessionId":"local_1"}"#, "local_1"));
        assert!(!valid_bytes(br#"{"sessionId":"local_2"}"#, "local_1"));
        assert!(!valid_bytes(b"[]", "local_1"));
    }

    // review F1: JS JSON.stringify can write a lone surrogate escape; serde_json refuses it
    #[test]
    fn a_lone_surrogate_escape_is_a_valid_record() {
        assert!(valid_bytes(
            br#"{"sessionId":"local_1","t":"\ud83d"}"#,
            "local_1"
        ));
        assert!(valid_bytes(
            br#"{"t":"\ude00x","sessionId":"local_1"}"#,
            "local_1"
        ));
        assert!(
            valid_bytes(br#"{"sessionId":"local_1","t":"\ud83d\ude00"}"#, "local_1"),
            "a pair stays a pair"
        );
        assert!(!valid_bytes(
            br#"{"sessionId":"local_1","t":"\ud83d"#,
            "local_1"
        ));
    }
}
