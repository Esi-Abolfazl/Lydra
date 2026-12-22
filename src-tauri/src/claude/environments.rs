//! Environment sync: the saved environments of Claude's new-session menu (`ccd-session-presets.json`).
//!
//! The file has no delete markers, so Lydra keeps two things per sync group in `environments.json`: the shared
//! list, and what each account held after the last pass. What an account changed since then is the user's change
//! and goes into the shared list; the shared list then goes to each account whose window is closed. Claude saves
//! its whole list at once, so a write under an open window would be lost.
//!
//! Only `local` environments sync: cloud and Remote Control ones belong to a login, SSH ones need a connection
//! saved in that window. Environment variables live in another, encrypted file that Lydra never opens.
//! Each account keeps its own order and `lastUsedAt`.
//! Claude refuses to save a list over its limits, so what does not fit waits in the shared list until there is room.
use super::accounts::group_key;
use super::{mtime, root_key, utc_stamp, write_bytes_atomic, Counts, Ctx, Pair, SyncPaths};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub const FILE: &str = "ccd-session-presets.json";
const OWN_KEY: &str = "lastUsedAt";
/// Claude's limits for one login: every kind of environment counts, and the bytes are those of its whole entry.
const MAX_ENVIRONMENTS: usize = 200;
const MAX_BYTES: usize = 512 * 1024;

type Environment = Map<String, Value>;
/// Environment id -> environment.
type Catalog = BTreeMap<String, Environment>;

#[derive(Serialize, Deserialize, Default, Clone, PartialEq)]
struct Group {
    shared: Catalog,
    /// Account key -> what it held after the last pass.
    held: BTreeMap<String, Catalog>,
}

/// Group key -> group.
#[derive(Serialize, Deserialize, Default, Clone, PartialEq)]
struct Store(BTreeMap<String, Group>);

impl Store {
    fn path(paths: &SyncPaths) -> PathBuf {
        paths.state_dir.join("environments.json")
    }
    /// A missing or unreadable file is an empty store: the next pass is then a union and deletes nothing.
    fn load(paths: &SyncPaths) -> Store {
        fs::read(Self::path(paths))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }
    fn save(&self, paths: &SyncPaths) -> io::Result<()> {
        fs::create_dir_all(&paths.state_dir)?;
        let path = Self::path(paths);
        write_bytes_atomic(&serde_json::to_vec(self)?, filetime::FileTime::now(), &path)?;
        // Claude keeps its own list private to the user.
        #[cfg(unix)]
        fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
        Ok(())
    }
}

/// The login a pair syncs: its session folder is `claude-code-sessions/<login>/<org>`.
fn login(p: &Pair) -> String {
    p.folder
        .parent()
        .and_then(Path::file_name)
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

fn account_key(p: &Pair) -> String {
    format!("{}|{}", root_key(&p.root), login(p))
}

/// Forgets each group and account that no longer syncs. An account that comes back later joins as a new one, so
/// what it deleted while it was away is not deleted in the others.
pub fn forget_left<'a>(
    paths: &SyncPaths,
    groups: impl Iterator<Item = &'a (String, Vec<Pair>)>,
) -> io::Result<()> {
    let mut store = Store::load(paths);
    let before = store.clone();
    let now: BTreeMap<String, BTreeSet<String>> = groups
        .map(|(n, pairs)| (group_key(n), pairs.iter().map(account_key).collect()))
        .collect();
    store.0.retain(|name, g| {
        g.held
            .retain(|k, _| now.get(name).is_some_and(|keys| keys.contains(k)));
        !g.held.is_empty()
    });
    if store != before {
        store.save(paths)?;
    }
    Ok(())
}

/// Keeps a renamed group's lists. Without them a delete that still waits for a window would come back.
pub fn rename_group(paths: &SyncPaths, from: &str, to: &str) -> io::Result<()> {
    let mut store = Store::load(paths);
    let Some(g) = store.0.remove(&group_key(from)) else {
        return Ok(());
    };
    store.0.insert(group_key(to), g);
    store.save(paths)
}

struct Side<'a> {
    pair: &'a Pair,
    key: String,
    login: String,
    file: PathBuf,
    raw: Vec<u8>,
    doc: Value,
    mtime: filetime::FileTime,
    catalog: Catalog,
}

/// Id of an environment that syncs.
fn synced_id(v: &Value) -> Option<&str> {
    (v["target"]["kind"] == "local").then(|| v["id"].as_str())?
}

fn catalog_of(list: &[Value]) -> Catalog {
    list.iter()
        .filter_map(|v| Some((synced_id(v)?.to_string(), v.as_object()?.clone())))
        .collect()
}

/// `Ok(None)`: Claude has saved no list for this login yet.
fn read_side(pair: &Pair) -> io::Result<Option<Side<'_>>> {
    let file = pair.root.join(FILE);
    let raw = match fs::read(&file) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        r => r?,
    };
    let doc: Value = serde_json::from_slice(&raw)?;
    let login = login(pair);
    let Some(entry) = doc.get("byAccount").and_then(|b| b.get(&login)) else {
        return Ok(None);
    };
    let list = entry
        .get("presets")
        .and_then(Value::as_array)
        .filter(|l| l.iter().all(Value::is_object))
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "unknown layout"))?;
    let catalog = catalog_of(list);
    Ok(Some(Side {
        pair,
        key: account_key(pair),
        login,
        mtime: mtime(&file)?,
        file,
        raw,
        doc,
        catalog,
    }))
}

fn json_len(v: &impl Serialize) -> usize {
    serde_json::to_vec(v).map_or(usize::MAX / 4, |b| b.len())
}

/// Brings the synced environments of `entry` to `shared`: own order, own `lastUsedAt`, new ones last.
/// Stays within Claude's limits and returns how many changes wait for room. What the account has is never cut.
fn apply(shared: &Catalog, entry: &mut Value) -> usize {
    let list = entry["presets"].as_array().cloned().unwrap_or_default();
    let mut size = json_len(entry);
    let mut seen = BTreeSet::new();
    let (mut out, mut waiting) = (vec![], 0);
    for v in &list {
        let Some(id) = synced_id(v) else {
            out.push(v.clone());
            continue;
        };
        let was = json_len(v);
        let Some(e) = shared.get(id).filter(|_| seen.insert(id)) else {
            size -= was;
            continue;
        };
        let mut e = e.clone();
        match v.get(OWN_KEY) {
            Some(t) => e.insert(OWN_KEY.into(), t.clone()),
            None => e.remove(OWN_KEY),
        };
        let now = json_len(&e);
        if now > was && size - was + now > MAX_BYTES {
            waiting += 1;
            out.push(v.clone());
            continue;
        }
        size = size - was + now;
        out.push(Value::Object(e));
    }
    for (_, e) in shared.iter().filter(|(id, _)| !seen.contains(id.as_str())) {
        // 1 for the comma.
        let grown = size + json_len(e) + 1;
        if out.len() >= MAX_ENVIRONMENTS || grown > MAX_BYTES {
            waiting += 1;
            continue;
        }
        size = grown;
        out.push(Value::Object(e.clone()));
    }
    entry["presets"] = Value::Array(out);
    waiting
}

/// Takes what each account changed since the last pass into `shared`. Deletes go first, so an edit in one account
/// beats a delete in another. The account whose file is newest wins a key that two accounts changed.
fn collect(g: &mut Group, sides: &mut [Side]) {
    let nothing = Catalog::new();
    sides.sort_by_key(|s| s.mtime);
    for s in sides.iter() {
        for id in g.held.get(&s.key).unwrap_or(&nothing).keys() {
            if !s.catalog.contains_key(id) {
                g.shared.remove(id);
            }
        }
    }
    for s in sides.iter() {
        let held = g.held.get(&s.key).unwrap_or(&nothing);
        for (id, new) in &s.catalog {
            let Some(old) = held.get(id) else { continue };
            let changed: Vec<&String> = new
                .keys()
                .chain(old.keys().filter(|k| !new.contains_key(*k)))
                .filter(|k| *k != OWN_KEY && new.get(*k) != old.get(*k))
                .collect();
            if changed.is_empty() {
                continue;
            }
            let to = g.shared.entry(id.clone()).or_insert_with(|| new.clone());
            for k in changed {
                match new.get(k) {
                    Some(v) => to.insert(k.clone(), v.clone()),
                    None => to.remove(k),
                };
            }
        }
    }
    // Newest file first: the first one to add an id wins, and an id already shared stays as it is.
    for s in sides.iter().rev() {
        let held = g.held.get(&s.key).unwrap_or(&nothing);
        for (id, new) in s.catalog.iter().filter(|(id, _)| !held.contains_key(*id)) {
            g.shared.entry(id.clone()).or_insert_with(|| new.clone());
        }
    }
}

fn backup(ctx: &Ctx, s: &Side) -> io::Result<()> {
    let dir = ctx.paths.overwritten().join(&s.pair.id);
    fs::create_dir_all(&dir)?;
    let to = dir.join(format!("{}-{FILE}", utc_stamp(ctx.now)));
    fs::copy(&s.file, &to)?;
    // prune_overwritten ages a backup by its mtime, from now.
    let now = filetime::FileTime::from_unix_time(ctx.now.floor() as i64, 0);
    filetime::set_file_mtime(&to, now)
}

pub fn sync_environments(group: &str, pairs: &[Pair], ctx: &Ctx, c: &mut Counts) -> io::Result<()> {
    let mut store = Store::load(ctx.paths);
    let before = store.clone();
    let g = store.0.entry(group_key(group)).or_default();
    let mut sides = vec![];
    for p in pairs {
        match read_side(p) {
            Ok(Some(s)) => {
                // Claude starts over with an empty or new list when its file is damaged. That is no delete.
                let held = g.held.get(&s.key);
                if held.is_some_and(|h| {
                    h.len() > 1 && !h.keys().any(|id| s.catalog.contains_key(id))
                }) {
                    ctx.say(&format!("restore environments of {}: its list was reset", p.id));
                    g.held.insert(s.key.clone(), Catalog::new());
                }
                sides.push(s);
            }
            Ok(None) => {
                g.held.insert(account_key(p), Catalog::new());
            }
            Err(e) => {
                ctx.say(&format!("skip {}: {e}", p.root.join(FILE).display()));
                c.invalid += 1;
            }
        }
    }
    collect(g, &mut sides);
    for mut s in sides {
        let entry = &mut s.doc["byAccount"][&s.login];
        let had = entry["presets"].clone();
        let waiting = apply(&g.shared, entry);
        if waiting > 0 {
            ctx.say(&format!(
                "{waiting} environment changes wait: {} is at Claude's limit",
                s.pair.id
            ));
        }
        if entry["presets"] == had {
            g.held.insert(s.key, s.catalog);
            continue;
        }
        let holds = catalog_of(entry["presets"].as_array().map_or(&[], Vec::as_slice));
        // The second check covers a window that opened, saved and closed since the read.
        if ctx.is_running(&s.pair.root) || fs::read(&s.file)? != s.raw {
            ctx.say(&format!(
                "update of {} deferred: {} running",
                s.file.display(),
                s.pair.root.display()
            ));
            c.deferred += 1;
            g.held.insert(s.key, s.catalog);
            continue;
        }
        ctx.say(&format!("update environments in {}", s.file.display()));
        c.updated += 1;
        if ctx.dry {
            continue;
        }
        backup(ctx, &s)?;
        write_bytes_atomic(
            &serde_json::to_vec_pretty(&s.doc)?,
            filetime::FileTime::now(),
            &s.file,
        )?;
        // Not `shared`: one that waits for room must not read as deleted on the next pass.
        g.held.insert(s.key, holds);
    }
    if !ctx.dry && store != before {
        store.save(ctx.paths)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::*;
    use serde_json::json;

    // Every way this sync could lose an environment, over one pair of accounts.
    #[test]
    fn a_delete_waits_for_the_window_and_a_reset_list_is_restored() {
        let t = tmp();
        let paths = paths_in(t.path());
        let (ra, fa) = mk_root(t.path(), "A", "acctA");
        let (rb, fb) = mk_root(t.path(), "B", "acctB");
        let group = std::cell::RefCell::new("Main".to_string());
        let env = |id: &str, name: &str| json!({"id": id, "name": name, "target": {"kind": "local", "cwd": "/x"}, "lastUsedAt": 1});
        let put = |r: &Path, acct: &str, list: Value| {
            let doc = json!({"byAccount": {acct: {"presets": list}, "other": {"presets": [env("o", "o")]}}});
            fs::write(r.join(FILE), doc.to_string()).unwrap();
        };
        let names = |r: &Path, acct: &str| -> Vec<String> {
            let doc = read(&r.join(FILE));
            assert_eq!(doc["byAccount"]["other"]["presets"][0]["name"], "o", "other login kept");
            let list = doc["byAccount"][acct]["presets"].as_array().unwrap();
            let mut n: Vec<_> = list.iter().map(|e| e["name"].as_str().unwrap().to_string()).collect();
            n.sort();
            n
        };
        let pass = |running: &[&Path]| {
            let mut ctx = Ctx::new(&paths, NOW, &quiet);
            ctx.running = running_of(running);
            let mut c = Counts::default();
            let g = (group.borrow().clone(), vec![pair("a", &ra, &fa), pair("b", &rb, &fb)]);
            forget_left(&paths, std::iter::once(&g)).unwrap();
            sync_environments(&g.0, &g.1, &ctx, &mut c).unwrap();
            (c.updated, c.deferred)
        };

        let cloud = json!({"id": "c", "name": "cloud", "target": {"kind": "cloud"}});
        put(&ra, "acctA", json!([env("1", "one"), env("2", "two"), cloud]));
        put(&rb, "acctB", json!([env("3", "three")]));
        assert_eq!(pass(&[]), (2, 0));
        assert_eq!(names(&ra, "acctA"), ["cloud", "one", "three", "two"]);
        assert_eq!(names(&rb, "acctB"), ["one", "three", "two"], "cloud stays with its login");
        assert_eq!(pass(&[]), (0, 0), "settled");

        // A deletes "one" and renames "two" while B is open: B waits, and its old copies bring nothing back.
        put(&ra, "acctA", json!([env("2", "TWO"), env("3", "three")]));
        assert_eq!(pass(&[&rb]), (0, 1));
        assert_eq!(pass(&[&rb]), (0, 1));
        assert_eq!(names(&ra, "acctA"), ["TWO", "three"]);
        assert_eq!(names(&rb, "acctB"), ["one", "three", "two"]);
        // A rename keeps the waiting delete.
        rename_group(&paths, "Main", "Team").unwrap();
        *group.borrow_mut() = "Team".into();
        assert_eq!(pass(&[]), (1, 0));
        assert_eq!(names(&rb, "acctB"), ["TWO", "three"]);

        // Claude resets B's list: A keeps its environments and B gets them back.
        put(&rb, "acctB", json!([]));
        assert_eq!(pass(&[]), (1, 0));
        assert_eq!(names(&ra, "acctA"), ["TWO", "three"]);
        assert_eq!(names(&rb, "acctB"), ["TWO", "three"]);
        assert!(paths.overwritten().join("b").read_dir().unwrap().count() > 0);

        // B is one below Claude's limit: one of A's two new ones waits, and A keeps both.
        let mut full: Vec<Value> = read(&rb.join(FILE))["byAccount"]["acctB"]["presets"].as_array().unwrap().clone();
        full.extend((full.len()..MAX_ENVIRONMENTS - 1).map(|i| json!({"id": format!("c{i}"), "name": "c", "target": {"kind": "cloud"}})));
        put(&rb, "acctB", json!(full));
        put(&ra, "acctA", json!([env("2", "TWO"), env("3", "three"), env("4", "four"), env("5", "five")]));
        assert_eq!(pass(&[]), (1, 0));
        assert_eq!(names(&rb, "acctB").len(), MAX_ENVIRONMENTS);
        assert_eq!(pass(&[]), (0, 0), "waiting is no delete");
        assert_eq!(names(&ra, "acctA"), ["TWO", "five", "four", "three"]);
        // Room again: the one that waited arrives.
        full.truncate(2);
        full.push(env("4", "four"));
        put(&rb, "acctB", json!(full));
        assert_eq!(pass(&[]), (1, 0));
        assert_eq!(names(&rb, "acctB"), ["TWO", "five", "four", "three"]);
    }
}
