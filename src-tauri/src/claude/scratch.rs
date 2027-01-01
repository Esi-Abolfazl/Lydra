//! Scratch workspaces: path rewrite inside records, repair, shared folders by link, dedupe.
use super::accounts::{group_key, Account};
use super::records::{backup_record, lone_fix, parse_lenient, string_tokens, valid_bytes};
use super::{
    copy_tree, first_free, lexists, move_path, mtime, real_path, tmp_sibling, write_bytes_atomic,
    Counts, Ctx, Pair,
};
use regex::Regex;
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

const TAIL: &str = r#"/scratch-workspaces/[^/"\\]+/[^/"\\]+/"#;

/// The scratch area the app lists as "This Computer" for `root`: `<root>/scratch-workspaces/<A>/<O>`.
pub fn area(root: &Path, folder: &Path) -> PathBuf {
    let names: Vec<_> = folder
        .components()
        .filter_map(|c| match c {
            std::path::Component::Normal(n) => Some(n.to_owned()),
            _ => None,
        })
        .collect();
    let n = names.len();
    root.join("scratch-workspaces")
        .join(&names[n - 2])
        .join(&names[n - 1])
}

/// Points every scratch path of the other roots at `dst_root`'s own area (a root lists only its own).
/// Scans the JSON text and swaps only the bytes of a changed string value: keys, key order, number text and
/// formatting stay as written. A record with nothing to change comes back byte-identical.
/// A changed string that held a lone surrogate escape gets U+FFFD there; untouched strings keep theirs.
pub fn rewrite_record(
    data: &[u8],
    roots: &[PathBuf],
    dst_root: &Path,
    dst_folder: &Path,
) -> Vec<u8> {
    // Every pattern below needs this ASCII text, which JSON.stringify never escapes.
    if !data.windows(18).any(|w| w == b"scratch-workspaces") {
        return data.to_vec();
    }
    let new = format!("{}/", area(dst_root, dst_folder).to_string_lossy());
    let res: Vec<Regex> = roots
        .iter()
        .filter(|r| r.as_path() != dst_root)
        .map(|r| Regex::new(&format!("{}{}", regex::escape(&r.to_string_lossy()), TAIL)).unwrap())
        .collect();
    if parse_lenient(data).is_none() {
        return data.to_vec();
    }
    let (mut out, mut at) = (Vec::with_capacity(data.len()), 0);
    for (s, e) in string_tokens(data) {
        let is_key = data[e..].iter().find(|b| !b.is_ascii_whitespace()) == Some(&b':');
        if is_key {
            continue;
        }
        let Ok(text) = serde_json::from_slice::<String>(&lone_fix(&data[s..e])) else {
            continue;
        };
        let mut cur = text.clone();
        for re in res.iter().filter(|re| re.is_match(&text)) {
            cur = re.replace_all(&cur, regex::NoExpand(&new)).into_owned();
        }
        if cur != text {
            out.extend_from_slice(&data[at..s]);
            out.extend_from_slice(serde_json::to_string(&cur).unwrap().as_bytes());
            at = e;
        }
    }
    if at == 0 && out.is_empty() {
        return data.to_vec();
    }
    out.extend_from_slice(&data[at..]);
    out
}

enum Ent {
    File(PathBuf),
    Link(PathBuf),
    Special,
}

fn tree_entries(tree: &Path) -> io::Result<BTreeMap<PathBuf, Ent>> {
    fn go(base: &Path, d: &Path, out: &mut BTreeMap<PathBuf, Ent>) -> io::Result<()> {
        for e in fs::read_dir(d)? {
            let p = e?.path();
            let md = fs::symlink_metadata(&p)?;
            let rel = p.strip_prefix(base).unwrap().to_path_buf();
            if md.file_type().is_symlink() {
                out.insert(rel, Ent::Link(fs::read_link(&p)?));
            } else if md.is_dir() {
                go(base, &p, out)?;
            } else if md.is_file() {
                out.insert(rel, Ent::File(p));
            } else {
                out.insert(rel, Ent::Special);
            }
        }
        Ok(())
    }
    let mut out = BTreeMap::new();
    go(tree, tree, &mut out)?;
    Ok(out)
}

fn read_full(f: &mut fs::File, buf: &mut [u8]) -> io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match f.read(&mut buf[n..])? {
            0 => break,
            k => n += k,
        }
    }
    Ok(n)
}

fn copy_unsafe_io(copy: &Path, orig: &Path) -> io::Result<Option<String>> {
    let (ec, eo) = (tree_entries(copy)?, tree_entries(orig)?);
    for (rel, a) in &ec {
        let r = rel.display();
        let Some(b) = eo.get(rel) else {
            return Ok(Some(format!("extra {r}")));
        };
        match (a, b) {
            (Ent::Special, _) | (_, Ent::Special) => return Ok(Some(format!("special file {r}"))),
            (Ent::Link(x), Ent::Link(y)) => {
                if x != y {
                    return Ok(Some(format!("differs {r}")));
                }
            }
            (Ent::Link(_), _) | (_, Ent::Link(_)) => return Ok(Some(format!("differs {r}"))),
            (Ent::File(x), Ent::File(y)) => {
                let (mut fa, mut fb) = (fs::File::open(x)?, fs::File::open(y)?);
                let (mut ba, mut bb) = (vec![0u8; 1 << 20], vec![0u8; 1 << 20]);
                loop {
                    let n = read_full(&mut fa, &mut ba)?;
                    if n == 0 {
                        break;
                    }
                    if read_full(&mut fb, &mut bb[..n])? != n || ba[..n] != bb[..n] {
                        return Ok(Some(format!("differs {r}")));
                    }
                }
            }
        }
    }
    Ok(None)
}

/// None when `copy` holds nothing `orig` lacks (each file identical or a byte-prefix), else the reason.
/// Never opens a FIFO, socket or device.
pub fn copy_unsafe(copy: &Path, orig: &Path) -> Option<String> {
    copy_unsafe_io(copy, orig).unwrap_or_else(|e| Some(e.to_string()))
}

/// Rewrites records that still point into another root's scratch area. Same mtime, old file backed up.
pub fn repair(pairs: &[Pair], ctx: &Ctx, c: &mut Counts) -> io::Result<()> {
    let rts: Vec<PathBuf> = pairs.iter().map(|p| p.root.clone()).collect();
    for p in pairs {
        for f in local_files(&p.folder) {
            let stem = f.file_stem().unwrap().to_string_lossy().into_owned();
            let data = fs::read(&f)?;
            let new = rewrite_record(&data, &rts, &p.root, &p.folder);
            if new == data {
                continue;
            }
            if !valid_bytes(&new, &stem) {
                ctx.say(&format!("skip invalid rewrite {}", f.display()));
                continue;
            }
            if ctx.is_running(&p.root) {
                ctx.say(&format!("repair deferred: {} running", p.root.display()));
                continue;
            }
            ctx.say(&format!("rewrite scratch paths in {}", f.display()));
            c.repaired += 1;
            if ctx.dry {
                continue;
            }
            let mt = mtime(&f)?;
            backup_record(ctx, &p.id, &f, &stem[6..])?;
            write_bytes_atomic(&new, mt, &f)?;
        }
    }
    Ok(())
}

pub fn local_files(folder: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            let n = p.file_name().unwrap().to_string_lossy();
            n.starts_with("local_") && n.ends_with(".json")
        })
        .collect();
    v.sort();
    v
}

/// Claude Code names a project's chat folder after the path with every non-alphanumeric char as `-`.
pub fn enc(path: &str) -> String {
    path.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

fn is_real_dir(p: &Path) -> bool {
    fs::symlink_metadata(p).map(|m| m.is_dir()).unwrap_or(false)
}

/// Replaces the real dir `copy` by a link to `keep` when it holds nothing `keep` lacks.
/// The copy goes to `scratch-dupes/<account id>/`. A failed link puts the folder back.
fn dedupe_pair(
    copy: &Path,
    keep: &Path,
    owner: &Pair,
    ctx: &Ctx,
    c: &mut Counts,
) -> io::Result<()> {
    if ctx.is_running(&owner.root) {
        ctx.say(&format!(
            "dedupe deferred while the copy's root runs: {}",
            copy.display()
        ));
        c.deferred += 1;
        return Ok(());
    }
    let base = ctx.paths.dupes().join(&owner.id);
    let name = copy.file_name().unwrap().to_string_lossy().into_owned();
    let mut dest = base.join(&name);
    if lexists(&dest) {
        dest = first_free(base.join(format!("{name}-{}", ctx.now as i64)));
    }
    ctx.say(&format!(
        "dedupe: move {} to {}, link to {}",
        copy.display(),
        dest.display(),
        keep.display()
    ));
    // second check, right before the move
    if let Some(why) = copy_unsafe(copy, keep) {
        ctx.say(&format!("dedupe refused {}: {why}", copy.display()));
        return Ok(());
    }
    if ctx.dry {
        c.deduped += 1;
        return Ok(());
    }
    fs::create_dir_all(&base)?;
    move_path(copy, &dest)?;
    if let Err(e) = (ctx.link)(&real_path(keep), copy) {
        move_path(&dest, copy)?;
        ctx.say(&format!(
            "dedupe link failed, folder restored: {}: {e}",
            copy.display()
        ));
        return Err(e);
    }
    c.deduped += 1;
    Ok(())
}

/// `paths`: the same directory in each pair's area. One real dir stays, every other path becomes a link to it.
/// `created`: pair index -> createdAt of the sessions that mention it. The original is the real dir whose session
/// is oldest; without a clear oldest it is the real dir that holds everything the others hold (else the first).
pub fn share_dir(
    paths: &[PathBuf],
    pairs: &[Pair],
    created: &BTreeMap<usize, Option<f64>>,
    ctx: &Ctx,
    c: &mut Counts,
) -> io::Result<()> {
    let real: Vec<usize> = (0..paths.len())
        .filter(|&i| is_real_dir(&paths[i]))
        .collect();
    if real.is_empty() {
        if paths.iter().any(|p| lexists(p)) {
            ctx.say(&format!("skip {}: no real directory", paths[0].display()));
        }
        return Ok(());
    }
    let ages: Vec<Option<f64>> = real
        .iter()
        .map(|i| created.get(i).copied().flatten())
        .collect();
    let unique = ages
        .iter()
        .enumerate()
        .all(|(i, a)| ages[..i].iter().all(|b| b != a));
    let orig = if real.len() > 1 && ages.iter().all(|a| a.is_some()) && unique {
        let k = (0..ages.len())
            .min_by(|&x, &y| ages[x].partial_cmp(&ages[y]).unwrap())
            .unwrap();
        real[k]
    } else {
        real.iter()
            .copied()
            .find(|&i| {
                real.iter()
                    .all(|&j| j == i || copy_unsafe(&paths[j], &paths[i]).is_none())
            })
            .unwrap_or(real[0])
    };
    for &j in real.iter().filter(|&&j| j != orig) {
        let (copy, keep) = (&paths[j], &paths[orig]);
        if real_path(copy) == real_path(keep) {
            ctx.say(&format!(
                "skip {}: same directory as {}",
                copy.display(),
                keep.display()
            ));
            continue;
        }
        if let Some(why) = copy_unsafe(copy, keep) {
            ctx.say(&format!("dedupe refused {}: {why}", copy.display()));
            continue;
        }
        dedupe_pair(copy, keep, &pairs[j], ctx, c)?;
    }
    for (i, p) in paths.iter().enumerate() {
        if real.contains(&i) {
            continue;
        }
        let dangling = fs::symlink_metadata(p)
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false)
            && !p.exists();
        if dangling || !lexists(p) {
            ctx.say(&format!(
                "{} {} to {}",
                if dangling { "relink dangling" } else { "link" },
                p.display(),
                paths[orig].display()
            ));
            c.linked += 1;
            if ctx.dry {
                continue;
            }
            if let Some(d) = p.parent() {
                fs::create_dir_all(d)?;
            }
            if dangling {
                fs::remove_file(p)?;
            }
            (ctx.link)(&real_path(&paths[orig]), p)?;
        }
    }
    Ok(())
}

/// One real scratch dir (and chat-history dir) per session, shared by link between all roots.
pub fn link_scratch(pairs: &[Pair], ctx: &Ctx, c: &mut Counts) -> io::Result<()> {
    let alt: Vec<String> = pairs
        .iter()
        .map(|p| regex::escape(&p.root.to_string_lossy()))
        .collect();
    let pat = regex::bytes::Regex::new(&format!(
        r#"(?:{})/scratch-workspaces/[^/"\\]+/[^/"\\]+/([^/"\\]+)"#,
        alt.join("|")
    ))
    .unwrap();
    let mut names: BTreeMap<String, BTreeMap<usize, Option<f64>>> = BTreeMap::new();
    for (i, p) in pairs.iter().enumerate() {
        for f in local_files(&p.folder) {
            let data = fs::read(&f)?;
            let found: std::collections::BTreeSet<String> = pat
                .captures_iter(&data)
                .map(|m| String::from_utf8_lossy(&m[1]).into_owned())
                .collect();
            if found.is_empty() {
                continue;
            }
            let Some(v) = parse_lenient(&data) else {
                continue;
            };
            let Some(o) = v.as_object() else { continue };
            let created = o.get("createdAt").and_then(|x| x.as_f64());
            for n in found {
                names.entry(n).or_default().insert(i, created);
            }
        }
    }
    for (name, ca) in names {
        let paths: Vec<PathBuf> = pairs
            .iter()
            .map(|p| area(&p.root, &p.folder).join(&name))
            .collect();
        share_dir(&paths, pairs, &ca, ctx, c)?;
        let proj: Vec<PathBuf> = paths
            .iter()
            .map(|p| ctx.paths.claude_projects.join(enc(&p.to_string_lossy())))
            .collect();
        share_dir(&proj, pairs, &ca, ctx, c)?;
    }
    Ok(())
}

fn is_link(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink())
}

fn children(d: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(d)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .collect();
    v.sort();
    v
}

/// The same group. Two accounts without a group share nothing.
fn share_a_group(a: &Account, b: &Account) -> bool {
    let key = |x: &Account| group_key(x.group.as_deref().unwrap_or_default());
    a.id == b.id || (!key(a).is_empty() && key(a) == key(b))
}

/// Scratch and chat-history links whose account and target account are in different groups:
/// (link, its account, the target's account). A link to anything but another account's folder is left out.
fn cross_links<'a>(
    accts: &'a [Account],
    projects: &Path,
) -> Vec<(PathBuf, &'a Account, &'a Account)> {
    let area = |a: &Account| a.data_dir.join("scratch-workspaces");
    let owner_of_chat = |p: &Path| {
        let name = p.file_name()?.to_string_lossy().into_owned();
        accts
            .iter()
            .find(|a| name.starts_with(&enc(&format!("{}/", area(a).to_string_lossy()))))
    };
    let mut out = vec![];
    for a in accts {
        let links = children(&area(a))
            .iter()
            .flat_map(|d| children(d))
            .flat_map(|d| children(&d))
            .filter(|p| is_link(p))
            .collect::<Vec<_>>();
        for l in links {
            // Read by hand: `real_path` of a dead link gives the link itself.
            let Ok(to) = fs::read_link(&l) else {
                continue;
            };
            let target = real_path(&l.parent().unwrap().join(to));
            if let Some(b) = accts
                .iter()
                .find(|b| target.starts_with(real_path(&area(b))))
            {
                out.push((l, a, b));
            }
        }
    }
    for l in children(projects).into_iter().filter(|p| is_link(p)) {
        let Ok(target) = fs::read_link(&l) else {
            continue;
        };
        if let (Some(a), Some(b)) = (owner_of_chat(&l), owner_of_chat(&target)) {
            out.push((l, a, b));
        }
    }
    out.retain(|(_, a, b)| !share_a_group(a, b));
    out
}

/// `accts`, and each folder of an account that is gone from Lydra as an account with no group.
fn with_removed(accts: &[Account], removed: &[PathBuf]) -> Vec<Account> {
    let mut all = accts.to_vec();
    for dir in removed.iter().filter(|d| accts.iter().all(|a| real_path(&a.data_dir) != real_path(d))) {
        let id = dir.to_string_lossy().into_owned();
        all.push(Account { name: id.clone(), id, data_dir: dir.clone(), group: None, color_slot: None, kind: super::accounts::AccountKind::Claude });
    }
    all
}

/// Another account, listed or removed, still has a link into `dir`. A folder that cannot be read counts as one.
pub fn links_into(accts: &[Account], removed: &[PathBuf], dir: &Path, projects: &Path) -> bool {
    fn unreadable(d: &Path, depth: u8) -> bool {
        match fs::read_dir(d) {
            Err(e) => !matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory),
            Ok(items) => depth > 0 && items.into_iter().any(|e| e.is_err() || e.is_ok_and(|e| unreadable(&e.path(), depth - 1))),
        }
    }
    let (all, own) = (with_removed(accts, removed), real_path(dir));
    let is_own = |a: &Account| real_path(&a.data_dir) == own;
    unreadable(projects, 0)
        || all.iter().any(|a| !is_own(a) && unreadable(&a.data_dir.join("scratch-workspaces"), 2))
        || cross_links(&all, projects).iter().any(|(_, a, b)| is_own(b) && !is_own(a))
}

/// Puts a real copy of its target in place of `link`. The link stays until the copy is complete.
fn unshare(link: &Path, a: &Account, b: &Account, ctx: &Ctx) -> io::Result<bool> {
    let target = real_path(link);
    let tmp = tmp_sibling(link);
    if lexists(&tmp) {
        fs::remove_dir_all(&tmp)?; // ours, from a pass that was cut off
    }
    if tree_entries(&target)?
        .values()
        .any(|e| matches!(e, Ent::Special))
    {
        return Err(io::Error::other("it holds a special file"));
    }
    copy_tree(&target, &tmp)?;
    // The copy can take long: a window that opened meanwhile, or a file that changed, waits for the next pass.
    if ctx.is_running(&a.data_dir)
        || ctx.is_running(&b.data_dir)
        || copy_unsafe(&target, &tmp).is_some()
    {
        fs::remove_dir_all(&tmp)?;
        return Ok(false);
    }
    let was = fs::read_link(link)?;
    fs::remove_file(link)?;
    if let Err(e) = fs::rename(&tmp, link) {
        (ctx.link)(&was, link)?;
        return Err(e);
    }
    Ok(true)
}

/// Accounts that left a group keep links into the other accounts' folders: each becomes a real copy, so what one
/// account writes no longer shows in the other. A link that cannot be split is logged and tried again next pass.
/// `removed`: folders of accounts that are gone from Lydra. They left every group, so their links are split too.
pub fn split_groups(accts: &[Account], removed: &[PathBuf], ctx: &Ctx, c: &mut Counts) {
    for (link, a, b) in cross_links(&with_removed(accts, removed), &ctx.paths.claude_projects) {
        if ctx.is_running(&a.data_dir) || ctx.is_running(&b.data_dir) {
            ctx.say(&format!(
                "split deferred while a window is open: {}",
                link.display()
            ));
            c.deferred += 1;
            continue;
        }
        if !link.exists() {
            // Nothing to copy, and Claude cannot create its folder over a link that leads nowhere.
            ctx.say(&format!("remove dead link {}", link.display()));
            if !ctx.dry {
                if let Err(e) = fs::remove_file(&link) {
                    ctx.say(&format!("split failed {}: {e}", link.display()));
                    continue;
                }
            }
            c.repaired += 1;
            continue;
        }
        ctx.say(&format!(
            "split {}: {:?} and {:?} are not in one group",
            link.display(),
            a.id,
            b.id
        ));
        if ctx.dry {
            c.repaired += 1;
            continue;
        }
        match unshare(&link, a, b, ctx) {
            Ok(true) => c.repaired += 1,
            Ok(false) => c.deferred += 1,
            Err(e) => {
                let _ = fs::remove_dir_all(tmp_sibling(&link));
                ctx.say(&format!("split failed {}: {e}", link.display()));
            }
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::claude::testutil::*;
    use crate::claude::{symlink_dir, SyncPaths};
    use crate::sync::sync_pairs;
    use serde_json::json;
    use std::os::unix::fs::symlink;

    fn now() -> f64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs_f64()
    }

    struct Env {
        _t: tempfile::TempDir,
        t: PathBuf,
        paths: SyncPaths,
        ra: PathBuf,
        a: PathBuf,
        rb: PathBuf,
        b: PathBuf,
        sa: PathBuf,
        sb: PathBuf,
    }

    impl Env {
        fn new() -> Env {
            let td = tmp();
            let t = td.path().to_path_buf();
            let (ra, a) = mk_root(&t, "A", "acctA");
            let (rb, b) = mk_root(&t, "B", "acctB");
            let (sa, sb) = (
                ra.join("scratch-workspaces/acctA/org"),
                rb.join("scratch-workspaces/acctB/org"),
            );
            Env {
                paths: paths_in(&t),
                t,
                _t: td,
                ra,
                a,
                rb,
                b,
                sa,
                sb,
            }
        }
        fn pairs(&self) -> Vec<Pair> {
            vec![
                pair("personal", &self.ra, &self.a),
                pair("company", &self.rb, &self.b),
            ]
        }
        fn pass(&self, running: &[&Path]) -> Counts {
            let mut ctx = Ctx::new(&self.paths, now(), &quiet);
            ctx.running = running_of(running);
            sync_pairs(&self.pairs(), &ctx).unwrap()
        }
        fn proj(&self, p: &Path) -> PathBuf {
            self.paths.claude_projects.join(enc(&p.to_string_lossy()))
        }
        fn dupes(&self) -> PathBuf {
            self.paths.dupes().join("company")
        }
    }

    fn same(a: &Path, b: &Path) -> bool {
        real_path(a) == real_path(b)
    }

    // py: copy rewrites scratch paths to the dst root
    #[test]
    fn copy_rewrites_scratch_paths_to_the_dst_root() {
        let e = Env::new();
        mkdir(&e.sa.join("scratch-s1"), &[("f", "x")]);
        mkdir(
            &e.proj(&e.sa.join("scratch-s1")),
            &[("chat.jsonl", "line\n")],
        );
        let s = e.sa.join("scratch-s1");
        let pa1 = rec(
            &e.a,
            "s1",
            json!({"cwd": s, "originCwd": s, "other": "keep"}),
        );
        set_mtime(&pa1, now() - 1000.0);
        e.pass(&[]);
        let r1 = read(&e.b.join("local_s1.json"));
        let want = e.sb.join("scratch-s1");
        assert_eq!(
            (
                r1["cwd"].as_str().unwrap(),
                r1["originCwd"].as_str().unwrap()
            ),
            (want.to_str().unwrap(), want.to_str().unwrap())
        );
        assert_eq!(r1["other"], "keep");
    }

    // py: rewritten copy keeps mtime
    #[test]
    fn rewritten_copy_keeps_mtime() {
        let e = Env::new();
        let p = rec(&e.a, "s1", json!({"cwd": e.sa.join("scratch-s1")}));
        set_mtime(&p, now() - 1000.0);
        e.pass(&[]);
        assert!((get_mtime(&e.b.join("local_s1.json")) - get_mtime(&p)).abs() < 0.01);
    }

    // py: symlink created for missing scratch dir / projects dir / links are stable on the next run
    #[test]
    fn links_for_missing_scratch_and_projects_dirs_and_stable() {
        let e = Env::new();
        mkdir(&e.sa.join("scratch-s1"), &[("f", "x")]);
        mkdir(
            &e.proj(&e.sa.join("scratch-s1")),
            &[("chat.jsonl", "line\n")],
        );
        rec(&e.a, "s1", json!({"cwd": e.sa.join("scratch-s1")}));
        let c = e.pass(&[]);
        let (lb, pb) = (e.sb.join("scratch-s1"), e.proj(&e.sb.join("scratch-s1")));
        assert!(
            lb.is_symlink() && same(&lb, &e.sa.join("scratch-s1")),
            "scratch link"
        );
        assert!(
            pb.is_symlink() && same(&pb, &e.proj(&e.sa.join("scratch-s1"))),
            "projects link"
        );
        assert_eq!(c.linked, 2);
        assert!(!e.pass(&[]).any(), "stable on the next run");
    }

    // py: repair deferred while its root runs / repair rewrites in place and keeps mtime / repair backs up the old record
    #[test]
    fn repair_defers_then_rewrites_in_place_with_backup() {
        let e = Env::new();
        let pb2 = rec(&e.b, "s2", json!({"cwd": e.sa.join("scratch-s2")}));
        set_mtime(&pb2, now() - 500.0);
        let m0 = get_mtime(&pb2);
        e.pass(&[&e.rb]);
        assert_eq!(
            read(&pb2)["cwd"].as_str().unwrap(),
            e.sa.join("scratch-s2").to_str().unwrap(),
            "deferred"
        );
        let c = e.pass(&[]);
        assert_eq!(c.repaired, 1);
        assert_eq!(
            read(&pb2)["cwd"].as_str().unwrap(),
            e.sb.join("scratch-s2").to_str().unwrap()
        );
        assert!((get_mtime(&pb2) - m0).abs() < 0.01, "mtime kept");
        let bks: Vec<_> = fs::read_dir(e.paths.overwritten().join("company"))
            .unwrap()
            .flatten()
            .filter(|x| x.file_name().to_string_lossy().ends_with("-local_s2.json"))
            .collect();
        assert_eq!(bks.len(), 1);
    }

    // The record stays byte-identical when nothing in it points into another root.
    #[test]
    fn an_untouched_record_stays_byte_identical() {
        let roots = vec![PathBuf::from("/r/A"), PathBuf::from("/r/B")];
        let raw = br#"{ "sessionId" : "local_1",  "z":1.50, "a":[1e3, 12345678901234567890123], "cwd":"/r/B/scratch-workspaces/x/y/s", "note":"\u00e9 \/ x" }"#;
        let out = rewrite_record(
            raw,
            &roots,
            Path::new("/r/B"),
            Path::new("/r/B/claude-code-sessions/x/y"),
        );
        assert_eq!(out, raw.to_vec(), "own root: no change, same bytes");
        let nothing = br#"{"sessionId":"local_1","cwd":"/elsewhere/s"}"#;
        assert_eq!(
            rewrite_record(nothing, &roots, Path::new("/r/B"), Path::new("/r/B/c/x/y")),
            nothing.to_vec()
        );
        assert_eq!(
            rewrite_record(b"{nope", &roots, Path::new("/r/B"), Path::new("/r/B/c/x/y")),
            b"{nope".to_vec()
        );
    }

    // review F1: only the changed string's bytes differ; spacing, escapes, numbers and a lone surrogate stay
    #[test]
    fn a_rewrite_keeps_every_byte_except_the_changed_path() {
        let roots = vec![PathBuf::from("/r/A"), PathBuf::from("/r/B")];
        let raw = "{ \"sessionId\" : \"local_1\",\n  \"t\": \"\\ud83d \\/ \\u00e9\",  \"n\": 1.50e3,\n  \"cwd\":\t\"/r/A/scratch-workspaces/p/q/s\" }";
        let out = rewrite_record(
            raw.as_bytes(),
            &roots,
            Path::new("/r/B"),
            Path::new("/r/B/claude-code-sessions/acctB/org"),
        );
        let want = raw.replace(
            "/r/A/scratch-workspaces/p/q/",
            "/r/B/scratch-workspaces/acctB/org/",
        );
        assert_eq!(String::from_utf8(out).unwrap(), want);
    }

    #[test]
    fn rewrite_edits_string_values_only_and_keeps_key_order() {
        let roots = vec![PathBuf::from("/r/A"), PathBuf::from("/r/B")];
        let raw = br#"{"zeta":1,"sessionId":"local_1","/r/A/scratch-workspaces/p/q/key":"/r/A/scratch-workspaces/p/q/s","list":["/r/A/scratch-workspaces/p/q/t",7],"alpha":{"w":"/r/A/scratch-workspaces/p/q/u/v"}}"#;
        let out = rewrite_record(
            raw,
            &roots,
            Path::new("/r/B"),
            Path::new("/r/B/claude-code-sessions/acctB/org"),
        );
        let s = String::from_utf8(out).unwrap();
        let n = "/r/B/scratch-workspaces/acctB/org/";
        assert_eq!(
            s,
            format!(
                r#"{{"zeta":1,"sessionId":"local_1","/r/A/scratch-workspaces/p/q/key":"{n}s","list":["{n}t",7],"alpha":{{"w":"{n}u/v"}}}}"#
            ),
            "key text and key order kept, only values rewritten"
        );
    }

    // py: dedupe replaces identical and prefix copies with symlinks / copy moved to scratch-dupes, original kept
    #[test]
    fn dedupe_replaces_identical_and_prefix_copies_and_keeps_the_copy() {
        let e = Env::new();
        for s in [&e.sa, &e.sb] {
            mkdir(&s.join("scratch-s3"), &[("f", "hello"), ("sub/g", "world")]);
        }
        mkdir(
            &e.proj(&e.sa.join("scratch-s3")),
            &[("c.jsonl", "one\ntwo\n")],
        );
        mkdir(&e.proj(&e.sb.join("scratch-s3")), &[("c.jsonl", "one\n")]);
        rec(&e.a, "s3", json!({"cwd": e.sa.join("scratch-s3")}));
        let c = e.pass(&[]);
        assert_eq!(c.deduped, 2);
        assert!(
            e.sb.join("scratch-s3").is_symlink() && e.proj(&e.sb.join("scratch-s3")).is_symlink()
        );
        assert_eq!(
            fs::read_to_string(e.dupes().join("scratch-s3/sub/g")).unwrap(),
            "world"
        );
        assert!(e.sa.join("scratch-s3").is_dir() && !e.sa.join("scratch-s3").is_symlink());
    }

    // py: dedupe refused for extra file and non-prefix jsonl
    #[test]
    fn dedupe_refused_for_an_extra_file_and_a_non_prefix_jsonl() {
        let e = Env::new();
        mkdir(&e.sa.join("scratch-s4"), &[("f", "hello"), ("other", "y")]);
        mkdir(
            &e.sb.join("scratch-s4"),
            &[("f", "hello"), ("extra", "mine")],
        );
        mkdir(&e.proj(&e.sa.join("scratch-s4")), &[("c.jsonl", "one\n")]);
        mkdir(&e.proj(&e.sb.join("scratch-s4")), &[("c.jsonl", "other\n")]);
        rec(&e.a, "s4", json!({"cwd": e.sa.join("scratch-s4")}));
        let c = e.pass(&[]);
        assert_eq!(c.deduped, 0);
        assert!(
            !e.sb.join("scratch-s4").is_symlink() && !e.proj(&e.sb.join("scratch-s4")).is_symlink()
        );
        assert!(e.sb.join("scratch-s4/extra").exists());
    }

    // py: undecided direction keeps the superset tree
    #[test]
    fn undecided_direction_keeps_the_superset_tree() {
        let e = Env::new();
        mkdir(&e.sa.join("scratch-s7"), &[("f", "hello")]);
        mkdir(
            &e.sb.join("scratch-s7"),
            &[("f", "hello"), ("extra", "mine")],
        );
        rec(&e.a, "s7", json!({"cwd": e.sa.join("scratch-s7")}));
        let c = e.pass(&[]);
        assert_eq!(c.deduped, 1);
        assert!(
            e.sa.join("scratch-s7").is_symlink()
                && e.sb.join("scratch-s7").is_dir()
                && !e.sb.join("scratch-s7").is_symlink()
        );
        assert!(e.sa.join("scratch-s7/extra").exists());
    }

    // py: dedupe deferred while the copy's root runs / deferred dedupe applies after the window quits
    #[test]
    fn dedupe_waits_while_the_copy_root_runs() {
        let e = Env::new();
        for s in [&e.sa, &e.sb] {
            mkdir(&s.join("scratch-s8"), &[("f", "same")]);
        }
        rec(&e.a, "s8", json!({"cwd": e.sa.join("scratch-s8")}));
        let c = e.pass(&[&e.rb]);
        assert_eq!((c.deferred, c.deduped), (1, 0));
        assert!(!e.sb.join("scratch-s8").is_symlink());
        assert_eq!(e.pass(&[]).deduped, 1);
        assert!(e.sb.join("scratch-s8").is_symlink());
    }

    // py: dangling link replaced by a correct link
    #[test]
    fn dangling_link_is_replaced() {
        let e = Env::new();
        mkdir(&e.sa.join("scratch-s9"), &[("f", "x")]);
        fs::create_dir_all(&e.sb).unwrap();
        symlink(e.t.join("nowhere"), e.sb.join("scratch-s9")).unwrap();
        rec(&e.a, "s9", json!({"cwd": e.sa.join("scratch-s9")}));
        let c = e.pass(&[]);
        assert_eq!(c.linked, 1);
        assert!(same(&e.sb.join("scratch-s9"), &e.sa.join("scratch-s9")));
    }

    fn mkfifo(p: &Path) {
        let c = std::ffi::CString::new(p.to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
    }

    // py: dedupe refused for a FIFO, without hanging / copy_unsafe names the special file
    #[test]
    fn a_fifo_is_never_opened_and_makes_the_copy_unsafe() {
        let e = Env::new();
        for s in [&e.sa, &e.sb] {
            mkdir(&s.join("scratch-s10"), &[("f", "x")]);
            mkfifo(&s.join("scratch-s10/ff"));
        }
        rec(&e.a, "s10", json!({"cwd": e.sa.join("scratch-s10")}));
        let c = e.pass(&[]);
        assert_eq!(c.deduped, 0);
        assert!(!e.sb.join("scratch-s10").is_symlink());
        assert!(
            copy_unsafe(&e.sb.join("scratch-s10"), &e.sa.join("scratch-s10"))
                .unwrap()
                .starts_with("special")
        );
    }

    // py: fresh scratch-dupes entry kept / old scratch-dupes entry pruned
    #[test]
    fn scratch_dupes_pruned_after_the_keep_window() {
        let e = Env::new();
        mkdir(&e.dupes().join("scratch-s3"), &[("f", "x")]);
        let mut ctx = Ctx::new(&e.paths, now(), &quiet);
        crate::claude::records::prune_dupes(&ctx).unwrap();
        assert!(e.dupes().join("scratch-s3").exists(), "fresh entry kept");
        ctx.keep_secs = -5.0;
        crate::claude::records::prune_dupes(&ctx).unwrap();
        assert!(!e.dupes().join("scratch-s3").exists(), "old entry pruned");
    }

    fn three() -> (
        tempfile::TempDir,
        Vec<Pair>,
        Vec<PathBuf>,
        Vec<PathBuf>,
        SyncPaths,
    ) {
        let td = tmp();
        let t = td.path().to_path_buf();
        let (mut pairs, mut sc, mut ff) = (vec![], vec![], vec![]);
        for (n, id) in ["X", "Y", "Z"].iter().zip(["a", "b", "c"]) {
            let (r, f) = mk_root(&t, n, &format!("acct{n}"));
            sc.push(r.join(format!("scratch-workspaces/acct{n}/org")));
            pairs.push(pair(id, &r, &f));
            ff.push(f);
        }
        let paths = paths_in(&t);
        (td, pairs, sc, ff, paths)
    }

    // py: 3 accounts: one real dir, the others linked, paths rewritten
    #[test]
    fn three_accounts_one_real_dir_others_linked_paths_rewritten() {
        let (_t, pairs, sc, ff, paths) = three();
        mkdir(&sc[0].join("scratch-q1"), &[("f", "x")]);
        rec(&ff[0], "q1", json!({"cwd": sc[0].join("scratch-q1")}));
        let ctx = Ctx::new(&paths, now(), &quiet);
        let c = sync_pairs(&pairs, &ctx).unwrap();
        assert_eq!(c.linked, 2);
        assert!(sc[1..]
            .iter()
            .all(|x| same(&x.join("scratch-q1"), &sc[0].join("scratch-q1"))));
        assert_eq!(
            read(&ff[2].join("local_q1.json"))["cwd"].as_str().unwrap(),
            sc[2].join("scratch-q1").to_str().unwrap()
        );
    }

    // py: 3 accounts: dedupe among real dirs and link the missing one / second run changes nothing
    #[test]
    fn three_accounts_dedupe_among_real_dirs_and_link_the_missing_one() {
        let (_t, pairs, sc, ff, paths) = three();
        for x in [&sc[0], &sc[2]] {
            mkdir(&x.join("scratch-q2"), &[("f", "same")]);
        }
        rec(&ff[0], "q2", json!({"cwd": sc[0].join("scratch-q2")}));
        let ctx = Ctx::new(&paths, now(), &quiet);
        let c = sync_pairs(&pairs, &ctx).unwrap();
        assert_eq!((c.deduped, c.linked), (1, 1));
        assert!(sc[1..]
            .iter()
            .all(|x| same(&x.join("scratch-q2"), &sc[0].join("scratch-q2"))));
        assert!(!sc[0].join("scratch-q2").is_symlink());
        assert!(
            !sync_pairs(&pairs, &ctx).unwrap().any(),
            "second run changes nothing"
        );
    }

    // py: share_dir: three real dirs keep the superset, others link directly to it
    #[test]
    fn share_dir_three_real_dirs_keep_the_superset() {
        let (_t, pairs, sc, _ff, paths) = three();
        let q3: Vec<PathBuf> = sc.iter().map(|x| x.join("scratch-q3")).collect();
        mkdir(&q3[0], &[("f", "a")]);
        mkdir(&q3[1], &[("f", "a"), ("e1", "b")]);
        mkdir(&q3[2], &[("f", "a"), ("e1", "b"), ("e2", "c")]);
        let ctx = Ctx::new(&paths, now(), &quiet);
        let mut c = Counts::default();
        share_dir(&q3, &pairs, &BTreeMap::new(), &ctx, &mut c).unwrap();
        assert_eq!(c.deduped, 2);
        assert!(!q3[2].is_symlink());
        assert!(q3[..2]
            .iter()
            .all(|x| x.is_symlink() && fs::read_link(x).unwrap() == real_path(&q3[2])));
    }

    // py: share_dir: same real directory twice is skipped
    #[test]
    fn share_dir_same_real_directory_twice_is_skipped() {
        let (_t, pairs, sc, _ff, paths) = three();
        let q = sc[0].join("scratch-q3");
        mkdir(&q, &[("f", "a")]);
        let ctx = Ctx::new(&paths, now(), &quiet);
        let mut c = Counts::default();
        share_dir(
            &[q.clone(), q.clone()],
            &pairs,
            &BTreeMap::new(),
            &ctx,
            &mut c,
        )
        .unwrap();
        assert_eq!(c.deduped, 0);
        assert!(q.is_dir() && !q.is_symlink());
    }

    #[test]
    fn the_oldest_session_owns_the_original() {
        let (_t, pairs, sc, _ff, paths) = three();
        let q: Vec<PathBuf> = sc.iter().take(2).map(|x| x.join("scratch-q5")).collect();
        for p in &q {
            mkdir(p, &[("f", "same")]);
        }
        let ctx = Ctx::new(&paths, now(), &quiet);
        let mut c = Counts::default();
        let created: BTreeMap<usize, Option<f64>> = [(0, Some(200.0)), (1, Some(100.0))].into();
        share_dir(&q, &pairs[..2], &created, &ctx, &mut c).unwrap();
        assert!(
            q[0].is_symlink() && !q[1].is_symlink(),
            "index 1 is older and stays real"
        );
    }

    // A failed link puts the folder back.
    #[test]
    fn a_failed_link_restores_the_folder() {
        let e = Env::new();
        for s in [&e.sa, &e.sb] {
            mkdir(&s.join("scratch-r1"), &[("f", "same")]);
        }
        let mut ctx = Ctx::new(&e.paths, now(), &quiet);
        ctx.link = |_, _| Err(io::Error::new(io::ErrorKind::PermissionDenied, "no links"));
        let paths = vec![e.sa.join("scratch-r1"), e.sb.join("scratch-r1")];
        let mut c = Counts::default();
        assert!(share_dir(&paths, &e.pairs(), &BTreeMap::new(), &ctx, &mut c).is_err());
        assert_eq!(
            fs::read_to_string(e.sb.join("scratch-r1/f")).unwrap(),
            "same"
        );
        assert!(!e.sb.join("scratch-r1").is_symlink());
        let _ = symlink_dir;
    }

    // review F2: a second clash in scratch-dupes in the same second keeps both copies
    #[test]
    fn a_second_dupe_clash_in_the_same_second_keeps_every_copy() {
        let e = Env::new();
        let ctx = Ctx::new(&e.paths, now(), &quiet);
        let dupes = e.dupes();
        mkdir(&dupes.join("scratch-r1"), &[("f", "first")]);
        mkdir(
            &dupes.join(format!("scratch-r1-{}", ctx.now as i64)),
            &[("f", "second")],
        );
        for s in [&e.sa, &e.sb] {
            mkdir(&s.join("scratch-r1"), &[("f", "third")]);
        }
        let paths = vec![e.sa.join("scratch-r1"), e.sb.join("scratch-r1")];
        let mut c = Counts::default();
        share_dir(&paths, &e.pairs(), &BTreeMap::new(), &ctx, &mut c).unwrap();
        assert_eq!(c.deduped, 1);
        let read1 = |n: &str| fs::read_to_string(dupes.join(n).join("f")).unwrap();
        assert_eq!(read1("scratch-r1"), "first");
        assert_eq!(read1(&format!("scratch-r1-{}", ctx.now as i64)), "second");
        assert_eq!(read1(&format!("scratch-r1-{}-1", ctx.now as i64)), "third");
    }

    // review F4: the link failed, so the folder is back and scratch-dupes holds nothing
    #[test]
    fn a_failed_link_leaves_scratch_dupes_empty() {
        let e = Env::new();
        for s in [&e.sa, &e.sb] {
            mkdir(&s.join("scratch-r1"), &[("f", "same")]);
        }
        let mut ctx = Ctx::new(&e.paths, now(), &quiet);
        ctx.link = |_, _| Err(io::Error::new(io::ErrorKind::PermissionDenied, "no links"));
        let paths = vec![e.sa.join("scratch-r1"), e.sb.join("scratch-r1")];
        assert!(share_dir(
            &paths,
            &e.pairs(),
            &BTreeMap::new(),
            &ctx,
            &mut Counts::default()
        )
        .is_err());
        assert!(e.sb.join("scratch-r1/f").exists());
        assert_eq!(
            fs::read_dir(e.dupes()).unwrap().count(),
            0,
            "scratch-dupes is empty"
        );
    }

    // review F3 / py: dry run reports scratch work and changes nothing
    #[test]
    fn dry_run_reports_scratch_work_and_changes_nothing() {
        let e = Env::new();
        mkdir(&e.sa.join("scratch-s1"), &[("f", "x")]);
        mkdir(&e.sa.join("scratch-r1"), &[("f", "same")]);
        mkdir(&e.sb.join("scratch-r1"), &[("f", "same")]);
        let pb = rec(&e.b, "s2", json!({"cwd": e.sa.join("scratch-s2")}));
        rec(
            &e.a,
            "s1",
            json!({"cwd": e.sa.join("scratch-s1"), "o": e.sa.join("scratch-r1")}),
        );
        let before = fs::read(&pb).unwrap();
        let lines = std::cell::RefCell::new(vec![]);
        let log = |m: &str| lines.borrow_mut().push(m.to_string());
        let mut ctx = Ctx::new(&e.paths, now(), &log);
        ctx.dry = true;
        let c = sync_pairs(&e.pairs(), &ctx).unwrap();
        assert!(
            c.copied == 2 && c.repaired == 1 && c.linked >= 1 && c.deduped == 1,
            "{c:?}"
        );
        assert!(!e.b.join("local_s1.json").exists() && !e.sb.join("scratch-s1").exists());
        assert!(
            !e.sb.join("scratch-r1").is_symlink()
                && !e.paths.dupes().exists()
                && !e.paths.overwritten().exists()
        );
        assert_eq!(fs::read(&pb).unwrap(), before);
        let l = lines.borrow();
        assert!(
            l.iter().any(|m| m.starts_with("would link"))
                && l.iter().any(|m| m.starts_with("would rewrite"))
        );
    }

    #[test]
    fn enc_replaces_every_non_alphanumeric_char() {
        assert_eq!(enc("/a b/c_é"), "-a-b-c--");
    }
}
