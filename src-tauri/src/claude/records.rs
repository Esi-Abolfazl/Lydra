//! Session record sync: the union of `local_<u>.json` and `deleted_<u>` across roots.
use super::scratch::rewrite_record;
use super::{
    first_free, lexists, move_path, mtime, root_key, secs, tmp_sibling, utc_stamp,
    write_bytes_atomic, Counts, Ctx, Pair, KEEP_BACKUPS, MTIME_SLACK,
};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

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

/// Drops backups older than `keep_secs`, then all but the newest `KEEP_BACKUPS` of each session per account:
/// a busy session is backed up at almost every pass.
pub fn prune_overwritten(ctx: &Ctx) -> io::Result<()> {
    prune_under(&ctx.paths.overwritten(), ctx.now - ctx.keep_secs, &|p| {
        mtime(p).map(secs).unwrap_or(f64::MAX)
    })?;
    for d in fs::read_dir(ctx.paths.overwritten()).into_iter().flatten().flatten() {
        let mut by: BTreeMap<String, Vec<PathBuf>> = BTreeMap::new();
        for f in fs::read_dir(d.path()).into_iter().flatten().flatten() {
            // `<stamp>-local_<u>.json`; any other file only ages out.
            if let Some((_, local)) = f.file_name().to_string_lossy().split_once("-local_") {
                by.entry(local.to_string()).or_default().push(f.path());
            }
        }
        for mut v in by.into_values().filter(|v| v.len() > KEEP_BACKUPS) {
            // The stamp leads the name, so names sort by time.
            v.sort();
            for p in &v[..v.len() - KEEP_BACKUPS] {
                fs::remove_file(p)?;
            }
        }
    }
    Ok(())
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

fn base_path(ctx: &Ctx, id: &str, local: &str) -> PathBuf {
    ctx.paths.bases().join(id).join(local)
}

type Side = (Map<String, Value>, filetime::FileTime, Vec<u8>);

fn activity(m: &Map<String, Value>) -> f64 {
    m.get("lastActivityAt")
        .and_then(Value::as_f64)
        .unwrap_or(0.0)
}

/// Three-way merge per top-level key. Every side and the base are in the destination's path form, so a key
/// differs from the base only when that side changed it (scratch paths were already mapped per account).
/// Several changers: the greater `lastActivityAt` wins, then the newer file. Returns the bytes to write:
/// a side's own bytes when it equals the result, else the result serialized in the start side's key order.
fn merge(base: &Map<String, Value>, sides: &[Side], start: usize) -> Vec<u8> {
    let order = std::iter::once(start).chain((0..sides.len()).filter(|&i| i != start));
    let mut keys: Vec<&String> = vec![];
    for i in order {
        for k in sides[i].0.keys() {
            if !keys.contains(&k) {
                keys.push(k);
            }
        }
    }
    let mut out = Map::new();
    for k in keys {
        let changed = (0..sides.len()).filter(|&i| sides[i].0.get(k) != base.get(k));
        let win = changed.fold(None::<usize>, |w, i| match w {
            Some(w)
                if (activity(&sides[i].0), sides[i].1) <= (activity(&sides[w].0), sides[w].1) =>
            {
                Some(w)
            }
            _ => Some(i),
        });
        if let Some(v) = sides[win.unwrap_or(start)].0.get(k) {
            out.insert(k.clone(), v.clone());
        }
    }
    sides
        .iter()
        .enumerate()
        .min_by_key(|(i, _)| (*i != start) as u8)
        .into_iter()
        .chain(sides.iter().enumerate())
        .find(|(_, s)| s.0 == out)
        .map(|(_, s)| s.2.clone())
        .unwrap_or_else(|| serde_json::to_vec(&out).unwrap_or_default())
}

/// Claude resumes a chat carrying these keys at launch, so a copy in another root would run it twice.
const ROOT_OWN_KEYS: &[&str] = &[
    "interruptedByQuitAt",
    "interruptedUnseenResume",
    "interruptedAwaitingPerson",
    "interruptedByQuitFor",
    "interruptedAgentsOnly",
    "remoteControlLiveAtUpdateQuit",
];

/// `data` with every root-own key replaced by the destination's own value (or dropped). When that equals the
/// destination's record, its own bytes come back so the pass sees no change.
fn keep_root_keys(data: Vec<u8>, own: Option<&[u8]>) -> Vec<u8> {
    let Some(Value::Object(mut out)) = parse_lenient(&data) else {
        return data;
    };
    let own_obj = match own.and_then(parse_lenient) {
        Some(Value::Object(o)) => Some(o),
        _ => None,
    };
    for k in ROOT_OWN_KEYS {
        out.remove(*k);
        if let Some(v) = own_obj.as_ref().and_then(|o| o.get(*k)) {
            out.insert((*k).to_string(), v.clone());
        }
    }
    match (own, own_obj) {
        (Some(raw), Some(o)) if o == out => raw.to_vec(),
        _ => serde_json::to_vec(&out).unwrap_or(data),
    }
}

fn save_base(
    ctx: &Ctx,
    id: &str,
    local: &str,
    data: &[u8],
    mt: filetime::FileTime,
) -> io::Result<()> {
    let p = base_path(ctx, id, local);
    fs::create_dir_all(p.parent().unwrap())?;
    write_bytes_atomic(data, mt, &p)
}

/// Copies, updates and deletes records between the resolved roots.
/// - Delete wins: the record moves to `removed/`, never unlinked. The move waits while its root runs.
/// - Update: a three-way merge per top-level key against the base each folder held after the last pass
///   (`bases/<account id>/`), so a rename in one account and a new turn in another both survive. An update into a
///   running root waits; a missing record is still copied in.
/// - Without a base (first pass, older sessions) the newest mtime wins the whole record (1 s slack), then bases are saved.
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
                if !ctx.dry {
                    let _ = fs::remove_file(base_path(ctx, &p.id, &local));
                }
            }
            continue;
        }
        let reads: Vec<Option<(Vec<u8>, filetime::FileTime)>> = pairs
            .iter()
            .map(|p| {
                let f = p.folder.join(&local);
                Some((fs::read(&f).ok()?, mtime(&f).ok()?))
            })
            .collect();
        // Nothing to sync when every folder still equals its base and the bases come from one pass, which gives them
        // one mtime. An account back from another group has an older base: its bytes match, but it is behind.
        let mut agreed = None;
        if pairs.iter().zip(&reads).all(|(p, r)| {
            let base = base_path(ctx, &p.id, &local);
            r.as_ref().is_some_and(|(raw, _)| {
                mtime(&base).is_ok_and(|m| *agreed.get_or_insert(m) == m)
                    && fs::read(&base).is_ok_and(|b| b == *raw)
            })
        }) {
            continue;
        }
        let mut best: Option<(filetime::FileTime, usize)> = None;
        for (i, r) in reads.iter().enumerate() {
            if let Some((_, m)) = r {
                if best.is_none_or(|(b, _)| *m > b) {
                    best = Some((*m, i));
                }
            }
        }
        let Some((newest, src_i)) = best else {
            continue;
        };
        let src = pairs[src_i].folder.join(&local);
        let stem = format!("local_{u}");
        // A base is the state every folder agreed on, so bases advance only when no folder was left out
        // (a running root, an invalid record, a slack skip): saving one early would read the laggard as a change.
        let mut targets: Vec<(&Pair, Vec<u8>)> = vec![];
        let mut converged = true;
        for (di, dst_pair) in pairs.iter().enumerate() {
            let dst = dst_pair.folder.join(&local);
            let updated = reads[di].is_some();
            let to_dst = |raw: &[u8]| rewrite_record(raw, &rts, &dst_pair.root, &dst_pair.folder);
            let base = fs::read(base_path(ctx, &dst_pair.id, &local))
                .ok()
                .and_then(|b| match parse_lenient(&b) {
                    Some(Value::Object(o)) => Some(o),
                    _ => None,
                });
            let (data, write) = if let Some(base) = base {
                let sides: Vec<Side> = reads
                    .iter()
                    .flatten()
                    .filter_map(|(raw, m)| {
                        let d = to_dst(raw);
                        match valid_bytes(&d, &stem).then(|| parse_lenient(&d)).flatten() {
                            Some(Value::Object(o)) => Some((o, *m, d)),
                            _ => None,
                        }
                    })
                    .collect();
                let own = reads[di]
                    .as_ref()
                    .and_then(|(raw, _)| sides.iter().position(|s| s.2 == to_dst(raw)));
                let Some(start) = own.or_else(|| (0..sides.len()).max_by_key(|&i| sides[i].1))
                else {
                    c.invalid += 1;
                    converged = false;
                    ctx.say(&format!("skip invalid {}", src.display()));
                    continue;
                };
                let data = keep_root_keys(
                    merge(&base, &sides, start),
                    reads[di].as_ref().map(|r| r.0.as_slice()),
                );
                let same = updated && fs::read(&dst).ok().as_deref() == Some(&data[..]);
                (data, !same)
            } else {
                let data = keep_root_keys(
                    to_dst(&reads[src_i].as_ref().unwrap().0),
                    reads[di].as_ref().map(|r| r.0.as_slice()),
                );
                // Equal bytes need no write: a newer mtime alone would hold a running root unconverged forever.
                let same = updated && fs::read(&dst).ok().as_deref() == Some(&data[..]);
                let newer = !updated || secs(newest) - secs(mtime(&dst)?) > MTIME_SLACK;
                (data, newer && !same)
            };
            if write {
                if updated && ctx.is_running(&dst_pair.root) {
                    converged = false;
                    c.deferred += 1;
                    ctx.say(&format!(
                        "update of {} deferred: {} running",
                        dst.display(),
                        dst_pair.root.display()
                    ));
                    continue;
                }
                if !valid_bytes(&data, &stem) {
                    c.invalid += 1;
                    converged = false;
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
                write_bytes_atomic(&data, newest, &dst)?;
            }
            if ctx.dry || fs::read(&dst).ok().as_deref() != Some(&data[..]) {
                converged = false;
            }
            targets.push((dst_pair, data));
        }
        if converged && !ctx.dry && targets.len() == pairs.len() {
            for (p, data) in &targets {
                save_base(ctx, &p.id, &local, data, newest)?;
            }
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
        // An account that left the group and came back gets what it missed, though it still equals its own base.
        rec(&f(0), "g1", json!({"title": "v1"}));
        go(&[]);
        set_mtime(&rec(&f(0), "g1", json!({"title": "v2"})), NOW + 5.0);
        let ctx = Ctx::new(&paths, NOW, &quiet);
        sync_records(&pairs[..2], &ctx, &mut Counts::default()).unwrap();
        assert_eq!(read(&f(2).join("local_g1.json"))["title"], "v1");
        go(&[]);
        assert_eq!(read(&f(2).join("local_g1.json"))["title"], "v2");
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
        // Only the newest KEEP_BACKUPS of one session stay; another session's backups do not count.
        for i in 1..=KEEP_BACKUPS {
            ctx.now = NOW + i as f64;
            backup_record(&ctx, "personal", &src, "busy").unwrap();
        }
        prune_overwritten(&ctx).unwrap();
        let busy = |i: usize| bk.with_file_name(format!("{}-local_busy.json", utc_stamp(NOW + i as f64)));
        assert!(bk.exists() && (1..=KEEP_BACKUPS).all(|i| busy(i).exists()));
        ctx.now = NOW + KEEP_BACKUPS as f64 + 1.0;
        backup_record(&ctx, "personal", &src, "busy").unwrap();
        prune_overwritten(&ctx).unwrap();
        assert!(bk.exists() && !busy(1).exists() && (2..=KEEP_BACKUPS + 1).all(|i| busy(i).exists()));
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

    // --- three-way merge (issue #1) ---

    impl Env {
        fn base(&self, id: &str, u: &str) -> PathBuf {
            self.paths.bases().join(id).join(format!("local_{u}.json"))
        }
        /// Both folders hold the same record and a pass has synced it (bases saved).
        fn synced(&self, u: &str, extra: serde_json::Value) {
            for d in [&self.a, &self.b] {
                set_mtime(&rec(d, u, extra.clone()), NOW - 100.0);
            }
            self.go(&[]);
            assert!(self.base("personal", u).exists() && self.base("company", u).exists());
        }
        fn edit(&self, d: &Path, u: &str, extra: serde_json::Value, at: f64) {
            set_mtime(&rec(d, u, extra), at);
        }
    }

    #[test]
    fn a_rename_in_one_account_and_a_new_turn_in_the_other_both_survive() {
        let e = env();
        e.synced(
            "m",
            json!({"title": "old", "lastActivityAt": 100, "completedTurns": 1}),
        );
        e.edit(
            &e.a,
            "m",
            json!({"title": "new", "lastActivityAt": 100, "completedTurns": 1}),
            NOW - 50.0,
        );
        e.edit(
            &e.b,
            "m",
            json!({"title": "old", "lastActivityAt": 200, "completedTurns": 2}),
            NOW - 10.0,
        );
        e.go(&[]);
        for d in [&e.a, &e.b] {
            let r = read(&d.join("local_m.json"));
            assert_eq!(r["title"], "new");
            assert_eq!(r["lastActivityAt"], 200);
            assert_eq!(r["completedTurns"], 2);
        }
        let (a, b) = (
            fs::read(e.a.join("local_m.json")).unwrap(),
            fs::read(e.b.join("local_m.json")).unwrap(),
        );
        assert_eq!(fs::read(e.base("personal", "m")).unwrap(), a);
        assert_eq!(fs::read(e.base("company", "m")).unwrap(), b);
    }

    #[test]
    fn the_same_key_changed_on_both_sides_goes_to_the_greater_last_activity() {
        let e = env();
        e.synced("k", json!({"title": "t", "lastActivityAt": 100}));
        e.edit(
            &e.a,
            "k",
            json!({"title": "a", "lastActivityAt": 300, "x": 1}),
            NOW - 50.0,
        );
        e.edit(
            &e.b,
            "k",
            json!({"title": "b", "lastActivityAt": 200, "y": 2}),
            NOW - 10.0,
        );
        e.go(&[]);
        for d in [&e.a, &e.b] {
            let r = read(&d.join("local_k.json"));
            assert_eq!(
                (&r["title"], &r["lastActivityAt"]),
                (&json!("a"), &json!(300))
            );
            assert_eq!((&r["x"], &r["y"]), (&json!(1), &json!(2)));
        }
    }

    #[test]
    fn without_a_base_equal_bytes_with_a_newer_mtime_need_no_write_even_into_a_running_root() {
        let e = env();
        let pa = rec(&e.a, "q", json!({"title": "same"}));
        let pb = rec(&e.b, "q", json!({"title": "same"}));
        set_mtime(&pa, NOW - 100.0);
        set_mtime(&pb, NOW);
        let (c, _) = e.go(&[&e.ra]);
        assert_eq!((c.updated, c.deferred), (0, 0));
        assert!(e.base("personal", "q").exists(), "equal folders converge");
    }

    #[test]
    fn without_a_base_the_newest_whole_record_wins_and_bases_are_saved() {
        let e = env();
        let pa = rec(&e.a, "n", json!({"title": "old", "onlyA": 1}));
        let pb = rec(&e.b, "n", json!({"title": "new"}));
        set_mtime(&pa, NOW - 100.0);
        set_mtime(&pb, NOW);
        e.go(&[]);
        assert_eq!(read(&pa), read(&pb));
        assert!(read(&pa).get("onlyA").is_none());
        assert_eq!(
            fs::read(e.base("personal", "n")).unwrap(),
            fs::read(&pa).unwrap()
        );
    }

    #[cfg(unix)] // scratch paths match `/` only; Windows sync is off
    #[test]
    fn a_scratch_path_keeps_each_accounts_own_form_after_a_merge() {
        let e = env();
        let area_a = crate::claude::scratch::area(&e.ra, &e.a).join("scratch-s1");
        let area_b = crate::claude::scratch::area(&e.rb, &e.b).join("scratch-s1");
        e.edit(
            &e.a,
            "s",
            json!({"title": "old", "cwd": area_a, "lastActivityAt": 1}),
            NOW - 100.0,
        );
        e.go(&[]);
        assert_eq!(read(&e.b.join("local_s.json"))["cwd"], json!(area_b));
        e.edit(
            &e.a,
            "s",
            json!({"title": "new", "cwd": area_a, "lastActivityAt": 1}),
            NOW - 50.0,
        );
        let b = read(&e.b.join("local_s.json"));
        e.edit(
            &e.b,
            "s",
            json!({"title": "old", "cwd": area_b, "lastActivityAt": 2, "n": b["n"]}),
            NOW - 10.0,
        );
        e.go(&[]);
        let (ra, rb) = (
            read(&e.a.join("local_s.json")),
            read(&e.b.join("local_s.json")),
        );
        assert_eq!((&ra["title"], &rb["title"]), (&json!("new"), &json!("new")));
        assert_eq!(ra["cwd"], json!(area_a));
        assert_eq!(rb["cwd"], json!(area_b));
        assert_eq!(
            (&ra["lastActivityAt"], &rb["lastActivityAt"]),
            (&json!(2), &json!(2))
        );
    }

    #[test]
    fn a_running_destination_defers_a_pending_merge_and_keeps_its_base() {
        let e = env();
        e.synced("r", json!({"title": "old", "lastActivityAt": 1}));
        let base_a = fs::read(e.base("personal", "r")).unwrap();
        e.edit(
            &e.a,
            "r",
            json!({"title": "new", "lastActivityAt": 1}),
            NOW - 50.0,
        );
        e.edit(
            &e.b,
            "r",
            json!({"title": "old", "lastActivityAt": 2}),
            NOW - 10.0,
        );
        let (c, _) = e.go(&[&e.ra]);
        assert_eq!(c.deferred, 1, "a deferred update is counted");
        assert_eq!(
            read(&e.a.join("local_r.json"))["lastActivityAt"],
            1,
            "deferred"
        );
        assert_eq!(
            read(&e.b.join("local_r.json"))["title"],
            "new",
            "idle side merges"
        );
        assert_eq!(
            fs::read(e.base("personal", "r")).unwrap(),
            base_a,
            "base_D unchanged"
        );
        e.go(&[]);
        let ra = read(&e.a.join("local_r.json"));
        assert_eq!(
            (&ra["title"], &ra["lastActivityAt"]),
            (&json!("new"), &json!(2))
        );
        assert_eq!(
            fs::read(e.base("personal", "r")).unwrap(),
            fs::read(e.a.join("local_r.json")).unwrap()
        );
    }

    #[test]
    fn a_delete_marker_removes_the_bases() {
        let e = env();
        e.synced("d", json!({"title": "x"}));
        fs::write(e.a.join("deleted_d"), "1").unwrap();
        e.go(&[]);
        assert!(!e.base("personal", "d").exists() && !e.base("company", "d").exists());
    }

    #[test]
    fn dry_run_writes_no_record_and_no_base() {
        let e = env();
        e.synced("q", json!({"title": "old", "lastActivityAt": 1}));
        let base_a = fs::read(e.base("personal", "q")).unwrap();
        e.edit(
            &e.a,
            "q",
            json!({"title": "new", "lastActivityAt": 1}),
            NOW - 50.0,
        );
        e.edit(
            &e.b,
            "q",
            json!({"title": "old", "lastActivityAt": 2}),
            NOW - 10.0,
        );
        rec(&e.a, "fresh", json!({}));
        let (a, b) = (
            fs::read(e.a.join("local_q.json")).unwrap(),
            fs::read(e.b.join("local_q.json")).unwrap(),
        );
        let mut ctx = Ctx::new(&e.paths, NOW, &quiet);
        ctx.dry = true;
        sync_records(&e.pairs(), &ctx, &mut Counts::default()).unwrap();
        assert_eq!(fs::read(e.a.join("local_q.json")).unwrap(), a);
        assert_eq!(fs::read(e.b.join("local_q.json")).unwrap(), b);
        assert!(!e.b.join("local_fresh.json").exists());
        assert!(!e.base("personal", "fresh").exists() && !e.base("company", "fresh").exists());
        assert_eq!(fs::read(e.base("personal", "q")).unwrap(), base_a);
    }

    #[test]
    fn a_pass_with_nothing_changed_writes_nothing_even_when_mtimes_differ() {
        let e = env();
        e.synced("z", json!({"title": "same"}));
        let (pa, pb) = (e.a.join("local_z.json"), e.b.join("local_z.json"));
        set_mtime(&pa, NOW - 500.0);
        set_mtime(&pb, NOW);
        let c = e.go(&[]).0;
        assert!(!c.any(), "content compare, not mtime");
        assert_eq!(get_mtime(&pa), NOW - 500.0);
        assert!(!e.paths.overwritten().exists());
    }

    // --- per-root keys ---

    fn mark(d: &Path, u: &str) -> bool {
        read(&d.join(format!("local_{u}.json")))
            .get("interruptedByQuitAt")
            .is_some()
    }

    #[test]
    fn a_new_record_is_copied_without_the_interruption_mark() {
        let e = env();
        rec(&e.a, "n", json!({"title": "t", "interruptedByQuitAt": 5}));
        e.go(&[]);
        assert!(!mark(&e.b, "n") && mark(&e.a, "n"));
        assert_eq!(read(&e.b.join("local_n.json"))["title"], "t");
    }

    #[test]
    fn a_mark_set_in_one_root_never_reaches_the_other_and_the_pass_settles() {
        let e = env();
        e.synced("m", json!({"title": "x", "lastActivityAt": 1}));
        e.edit(
            &e.a,
            "m",
            json!({"title": "x", "lastActivityAt": 1, "interruptedByQuitAt": 9}),
            NOW - 50.0,
        );
        e.go(&[]);
        assert!(!mark(&e.b, "m") && mark(&e.a, "m"));
        let c = e.go(&[]).0;
        assert!(!c.any(), "second pass writes nothing");
    }

    #[test]
    fn a_roots_own_mark_survives_a_merge_of_another_key() {
        let e = env();
        e.synced("o", json!({"title": "old", "lastActivityAt": 1}));
        e.edit(
            &e.b,
            "o",
            json!({"title": "old", "lastActivityAt": 1, "interruptedByQuitAt": 7}),
            NOW - 60.0,
        );
        e.edit(
            &e.a,
            "o",
            json!({"title": "new", "lastActivityAt": 2}),
            NOW - 50.0,
        );
        e.go(&[]);
        let b = read(&e.b.join("local_o.json"));
        assert_eq!(b["title"], "new");
        assert_eq!(b["interruptedByQuitAt"], 7);
        assert!(!mark(&e.a, "o"));
    }

    #[test]
    fn without_a_base_a_newer_record_keeps_the_destinations_own_mark() {
        let e = env();
        set_mtime(
            &rec(&e.b, "w", json!({"title": "old", "interruptedByQuitAt": 3})),
            NOW - 100.0,
        );
        set_mtime(
            &rec(&e.a, "w", json!({"title": "new", "interruptedByQuitAt": 4})),
            NOW - 10.0,
        );
        e.go(&[]);
        let b = read(&e.b.join("local_w.json"));
        assert_eq!(b["title"], "new");
        assert_eq!(b["interruptedByQuitAt"], 3);
        assert_eq!(read(&e.a.join("local_w.json"))["interruptedByQuitAt"], 4);
    }

    #[test]
    fn records_that_differ_only_in_root_keys_converge_and_save_bases() {
        let e = env();
        set_mtime(
            &rec(&e.a, "c", json!({"title": "s", "interruptedByQuitAt": 1})),
            NOW - 10.0,
        );
        set_mtime(&rec(&e.b, "c", json!({"title": "s"})), NOW - 100.0);
        let c = e.go(&[]).0;
        assert!(!c.any());
        assert!(e.base("personal", "c").exists() && e.base("company", "c").exists());
        assert!(mark(&e.a, "c") && !mark(&e.b, "c"));
    }
}
