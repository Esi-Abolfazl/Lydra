//! Environment sync: the saved environments of Claude's new-session menu.
//!
//! Claude keeps them in its browser storage and copies each change to `ccd-session-presets.json`. It reads that file
//! back only once per login (`fileMirrored`), so a write goes to both. The file is what Lydra reads while a window is
//! open; the browser storage is the truth when it is closed.
//!
//! The list has no delete markers, so Lydra keeps two things per sync group in `environments.json`: the shared
//! list, and what each account held after the last pass. What an account changed since then is the user's change
//! and goes into the shared list; the shared list then goes to each account whose window is closed. Claude saves
//! its whole list at once, so a write under an open window would be lost.
//!
//! Only `local` environments sync: cloud and Remote Control ones belong to a login, SSH ones need a connection
//! saved in that window. Environment variables live in another, encrypted file that Lydra never opens.
//! Each account keeps its own order, `lastUsedAt`, and model choice: Claude sets the model and effort of a list to what
//! suits the login when its window opens, so a synced choice would undo the one of another account.
//! Claude refuses to save a list over its limits, so what does not fit waits in the shared list until there is room.
use super::accounts::group_key;
use super::local_storage::{self, Item};
use super::{mtime, root_key, utc_stamp, write_bytes_atomic, Counts, Ctx, Pair, SyncPaths};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub const FILE: &str = "ccd-session-presets.json";
const OWN_KEY: &str = "lastUsedAt";
/// The parts of an environment's `settings` that stay with the account.
const OWN_SETTINGS: [&str; 5] = ["modelId", "modelPickedAt", "modelPicked", "effort", "fastMode"];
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

#[derive(Serialize, Deserialize, Clone, PartialEq)]
struct Store {
    version: u32,
    /// Group key -> group.
    groups: BTreeMap<String, Group>,
}

/// The first build of 0.6.0 had no version. Its `held` lists what it wrote to the file, which Claude never loaded:
/// compared with the browser storage, each of those would read as deleted.
const VERSION: u32 = 2;

impl Default for Store {
    fn default() -> Store {
        Store { version: VERSION, groups: BTreeMap::new() }
    }
}

impl Store {
    fn path(paths: &SyncPaths) -> PathBuf {
        paths.state_dir.join("environments.json")
    }
    /// A missing, unreadable or older file is an empty store: the next pass is then a union and deletes nothing.
    fn load(paths: &SyncPaths) -> Store {
        fs::read(Self::path(paths))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .filter(|s: &Store| s.version == VERSION)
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
    store.groups.retain(|name, g| {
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
    let Some(g) = store.groups.remove(&group_key(from)) else {
        return Ok(());
    };
    store.groups.insert(group_key(to), g);
    store.save(paths)
}

struct Side<'a> {
    pair: &'a Pair,
    key: String,
    login: String,
    file: PathBuf,
    raw: Vec<u8>,
    /// The file, with this login's list as Claude will load it.
    doc: Value,
    /// Claude's own copy. `None`: the window is open, or Claude has yet to load the file.
    item: Option<Item>,
    /// The list in the file.
    filed: Value,
    mtime: filetime::FileTime,
    catalog: Catalog,
}

/// Id of an environment that syncs.
fn synced_id(v: &Value) -> Option<&str> {
    (v["target"]["kind"] == "local").then(|| v["id"].as_str())?
}

/// `e` without what stays with the account.
fn common(e: &Environment) -> Environment {
    let mut e = e.clone();
    e.remove(OWN_KEY);
    if let Some(s) = e.get_mut("settings").and_then(Value::as_object_mut) {
        s.retain(|k, _| !OWN_SETTINGS.contains(&k.as_str()));
        if s.is_empty() {
            e.remove("settings");
        }
    }
    e
}

/// `e` with what stays with the account taken from `own`.
fn with_own(e: &Environment, own: &Environment) -> Environment {
    let mut e = common(e);
    if let Some(t) = own.get(OWN_KEY) {
        e.insert(OWN_KEY.into(), t.clone());
    }
    if let Some(from) = own.get("settings").and_then(Value::as_object) {
        let to = e.entry("settings").or_insert_with(|| Map::new().into());
        for k in OWN_SETTINGS {
            if let Some(v) = from.get(k) {
                to[k] = v.clone();
            }
        }
    }
    e
}

fn catalog_of(list: &[Value]) -> Catalog {
    list.iter()
        .filter_map(|v| Some((synced_id(v)?.to_string(), v.as_object()?.clone())))
        .collect()
}

/// Claude's own copy of the list of `login`, for a closed window.
fn stored(root: &Path, login: &str) -> io::Result<Option<Item>> {
    let item = local_storage::read(root, &format!("persisted.ccd-session-presets.{login}"))?;
    match &item {
        Some(i) if i.value["version"] != 4 || !is_list(&i.value["state"]["presets"]) => Err(unknown()),
        _ => Ok(item),
    }
}

fn is_list(v: &Value) -> bool {
    v.as_array().is_some_and(|l| l.iter().all(Value::is_object))
}

fn unknown() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "unknown layout")
}

/// `Ok(None)`: Claude has saved no list for this login yet, or has yet to join its own with the file's.
fn read_side<'a>(pair: &'a Pair, ctx: &Ctx) -> io::Result<Option<Side<'a>>> {
    let file = pair.root.join(FILE);
    let raw = match fs::read(&file) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        r => r?,
    };
    let mut doc: Value = serde_json::from_slice(&raw)?;
    let login = login(pair);
    let Some(entry) = doc.get_mut("byAccount").and_then(|b| b.get_mut(&login)) else {
        return Ok(None);
    };
    if !entry.get("presets").is_some_and(is_list) {
        return Err(unknown());
    }
    let item = if ctx.is_running(&pair.root) { None } else { stored(&pair.root, &login)? };
    let filed = entry["presets"].clone();
    if let Some(i) = &item {
        if i.value["state"]["fileMirrored"] != true {
            return Ok(None);
        }
        // Claude saves the file at once and its browser storage seconds later. After a crash the file alone has the
        // last change, so its version of an environment wins, and what only the file has is kept. A real delete is
        // gone from both.
        let mut list = i.value["state"]["presets"].as_array().cloned().unwrap_or_default();
        for v in filed.as_array().into_iter().flatten() {
            let Some(id) = synced_id(v) else { continue };
            match list.iter_mut().find(|l| synced_id(l) == Some(id)) {
                Some(l) => *l = v.clone(),
                None => list.push(v.clone()),
            }
        }
        entry["presets"] = Value::Array(list);
    }
    let catalog = catalog_of(entry["presets"].as_array().map_or(&[], Vec::as_slice));
    Ok(Some(Side {
        pair,
        key: account_key(pair),
        login,
        mtime: mtime(&file)?,
        file,
        raw,
        doc,
        item,
        filed,
        catalog,
    }))
}

fn json_len(v: &impl Serialize) -> usize {
    serde_json::to_vec(v).map_or(usize::MAX / 4, |b| b.len())
}

/// Brings the synced environments of `entry` to `shared`: own order, own `lastUsedAt` and model, new ones last.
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
        let e = v.as_object().map_or_else(|| e.clone(), |own| with_own(e, own));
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
            let (was, now) = (common(old), common(new));
            let changed: Vec<&String> = now
                .keys()
                .chain(was.keys().filter(|k| !now.contains_key(*k)))
                .filter(|k| now.get(*k) != was.get(*k))
                .collect();
            if changed.is_empty() {
                continue;
            }
            let to = g.shared.entry(id.clone()).or_insert_with(|| new.clone());
            let mut e = common(to);
            for k in changed {
                match now.get(k) {
                    Some(v) => e.insert(k.clone(), v.clone()),
                    None => e.remove(k),
                };
            }
            *to = with_own(&e, to);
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

fn backup(ctx: &Ctx, s: &Side, old: &Value) -> io::Result<()> {
    let dir = ctx.paths.overwritten().join(&s.pair.id);
    fs::create_dir_all(&dir)?;
    let to = dir.join(format!("{}-{FILE}", utc_stamp(ctx.now)));
    // A copy of the file for its mode, then the list as Claude had it.
    fs::copy(&s.file, &to)?;
    // prune_overwritten ages a backup by its mtime, from now.
    let now = filetime::FileTime::from_unix_time(ctx.now.floor() as i64, 0);
    write_bytes_atomic(&serde_json::to_vec_pretty(old)?, now, &to)
}

pub fn sync_environments(group: &str, pairs: &[Pair], ctx: &Ctx, c: &mut Counts) -> io::Result<()> {
    let mut store = Store::load(ctx.paths);
    let before = store.clone();
    let g = store.groups.entry(group_key(group)).or_default();
    let mut sides = vec![];
    for p in pairs {
        match read_side(p, ctx) {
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
        let old = s.doc.clone();
        let entry = &mut s.doc["byAccount"][&s.login];
        let waiting = apply(&g.shared, entry);
        if waiting > 0 {
            ctx.say(&format!(
                "{waiting} environment changes wait: {} is at Claude's limit",
                s.pair.id
            ));
        }
        let list = entry["presets"].clone();
        let store_it = s.item.as_ref().filter(|i| i.value["state"]["presets"] != list);
        if store_it.is_none() && s.filed == list {
            g.held.insert(s.key, s.catalog);
            continue;
        }
        let holds = catalog_of(list.as_array().map_or(&[], Vec::as_slice));
        let defer = |c: &mut Counts, g: &mut Group| {
            ctx.say(&format!(
                "update of {} deferred: {} running",
                s.file.display(),
                s.pair.root.display()
            ));
            c.deferred += 1;
            // What Claude had, not what it was to get: a list that never arrived must not read as deleted.
            let had = s.item.as_ref().and_then(|i| i.value["state"]["presets"].as_array());
            g.held.insert(s.key.clone(), had.map_or_else(|| s.catalog.clone(), |l| catalog_of(l)));
        };
        if ctx.is_running(&s.pair.root) {
            defer(c, g);
            continue;
        }
        if !ctx.dry {
            backup(ctx, &s, &old)?;
        }
        // Right before the write. The other checks cover a window that opened, saved and closed since the read.
        if ctx.is_running(&s.pair.root)
            || fs::read(&s.file)? != s.raw
            || !match (&s.item, stored(&s.pair.root, &s.login)?) {
                (Some(a), Some(b)) => a.same_as(&b),
                (a, b) => a.is_none() && b.is_none(),
            }
        {
            defer(c, g);
            continue;
        }
        ctx.say(&format!("update environments in {}", s.file.display()));
        if ctx.dry {
            c.updated += 1;
            continue;
        }
        // Claude's copy goes first: with only the file written, Claude would undo it.
        if let Some(i) = store_it {
            let mut v = i.value.clone();
            v["state"]["presets"] = list.clone();
            i.write(&v)?;
            // A window that opened during the write may have missed it.
            if ctx.is_running(&s.pair.root) {
                defer(c, g);
                continue;
            }
        }
        write_bytes_atomic(
            &serde_json::to_vec_pretty(&s.doc)?,
            filetime::FileTime::now(),
            &s.file,
        )?;
        // The same for a login that has yet to load the file.
        if ctx.is_running(&s.pair.root) {
            defer(c, g);
            continue;
        }
        c.updated += 1;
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

        // Claude sets its own model for each login when a window opens. Only the rest of the settings is shared.
        let set = |r: &Path, acct: &str, settings: Value| {
            let mut doc = read(&r.join(FILE));
            let list = doc["byAccount"][acct]["presets"].as_array_mut().unwrap();
            list.iter_mut().find(|e| e["id"] == "2").unwrap()["settings"] = settings;
            fs::write(r.join(FILE), doc.to_string()).unwrap();
        };
        let get = |r: &Path, acct: &str| {
            let doc = read(&r.join(FILE));
            let list = doc["byAccount"][acct]["presets"].as_array().unwrap().clone();
            list.iter().find(|e| e["id"] == "2").unwrap()["settings"].clone()
        };
        set(&ra, "acctA", json!({"modelId": "big", "effort": "high", "modelPicked": true, "worktree": false}));
        set(&rb, "acctB", json!({"modelId": "small", "effort": "medium", "worktree": false}));
        assert_eq!(pass(&[]), (0, 0));
        set(&ra, "acctA", json!({"modelId": "big", "effort": "high", "modelPicked": true, "worktree": true}));
        assert_eq!(pass(&[]), (1, 0));
        assert_eq!(get(&ra, "acctA"), json!({"modelId": "big", "effort": "high", "modelPicked": true, "worktree": true}));
        assert_eq!(get(&rb, "acctB"), json!({"modelId": "small", "effort": "medium", "worktree": true}));
    }

    // The storage is one that Chrome wrote (fake data): "three" for acctB, in a compressed table, and a log behind it.
    // Claude undoes a write to the file alone, and a bad write here would lose the window's other data.
    #[test]
    fn a_closed_window_gets_the_list_in_its_browser_storage() {
        let t = tmp();
        let paths = paths_in(t.path());
        let (ra, fa) = mk_root(t.path(), "A", "acctA");
        let (rb, fb) = mk_root(t.path(), "B", "acctB");
        let db = rb.join("Local Storage/leveldb");
        fs::create_dir_all(&db).unwrap();
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/browser-storage");
        for f in ["CURRENT", "MANIFEST-000001", "000003.ldb"] {
            fs::copy(fixture.join(f), db.join(f)).unwrap();
        }
        let log = db.join("000004.log");
        fs::copy(fixture.join("000004.log.bin"), &log).unwrap();
        let env = |id: &str, name: &str| json!({"id": id, "name": name, "createdAt": 1, "target": {"kind": "local", "cwd": "/x"}, "lastUsedAt": 1});
        let put = |r: &Path, acct: &str, list: Value| {
            fs::write(r.join(FILE), json!({"byAccount": {acct: {"presets": list}}}).to_string()).unwrap();
        };
        let listed = |v: &Value| -> Vec<String> {
            let mut n: Vec<_> = v.as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap().to_string()).collect();
            n.sort();
            n
        };
        let in_file = |r: &Path, acct: &str| listed(&read(&r.join(FILE))["byAccount"][acct]["presets"]);
        let in_storage = || listed(&stored(&rb, "acctB").unwrap().unwrap().value["state"]["presets"]);
        let pass = |running: &[&Path]| {
            let mut ctx = Ctx::new(&paths, NOW, &quiet);
            ctx.running = running_of(running);
            let mut c = Counts::default();
            sync_environments("Main", &[pair("a", &ra, &fa), pair("b", &rb, &fb)], &ctx, &mut c).unwrap();
            (c.updated, c.deferred, c.invalid)
        };

        // B's file has lost what its storage has. The long name needs two bytes a letter and more than one log block.
        let long = "\u{0633}".repeat(20_000);
        put(&ra, "acctA", json!([env("1", "one"), env("2", &long)]));
        put(&rb, "acctB", json!([]));
        let before = fs::read(&log).unwrap();
        assert_eq!(pass(&[&rb]), (0, 1, 0));
        assert_eq!(fs::read(&log).unwrap(), before, "an open window is left alone");
        assert_eq!(pass(&[]), (2, 0, 0));
        let all = ["one", "three", long.as_str()];
        assert_eq!(in_storage(), all);
        assert_eq!(in_file(&rb, "acctB"), all);
        assert_eq!(in_file(&ra, "acctA"), all);
        assert!(fs::read(&log).unwrap().starts_with(&before), "only added to");
        assert_eq!(pass(&[]), (0, 0, 0), "settled");

        // A delete in A reaches the storage of B, over the record that the last pass added.
        put(&ra, "acctA", json!([env("1", "one"), env("3", "three")]));
        assert_eq!(pass(&[]), (1, 0, 0));
        assert_eq!(in_storage(), ["one", "three"]);

        // Claude saved "new" and a rename to the file and crashed before its storage had them. That is no delete.
        let mut list = read(&rb.join(FILE))["byAccount"]["acctB"]["presets"].as_array().unwrap().clone();
        list.push(env("4", "new"));
        list.retain(|e| e["id"] != "1");
        list.push(env("1", "ONE"));
        put(&rb, "acctB", json!(list));
        assert_eq!(pass(&[]), (2, 0, 0));
        assert_eq!(in_storage(), ["ONE", "new", "three"]);
        assert_eq!(in_file(&ra, "acctA"), ["ONE", "new", "three"]);

        // The first 0.6.0 noted what it wrote to the files. Its notes are no reason to delete either.
        let mut old = read(&Store::path(&paths))["groups"].clone();
        old["main"]["held"][account_key(&pair("a", &ra, &fa))]["9"] = env("9", "nine");
        old["main"]["held"][account_key(&pair("b", &rb, &fb))]["1"] = env("1", "one");
        put(&ra, "acctA", json!([env("3", "three")]));
        fs::write(Store::path(&paths), old.to_string()).unwrap();
        assert_eq!(pass(&[]), (1, 0, 0));
        assert_eq!(in_file(&ra, "acctA"), ["ONE", "new", "three"]);

        // A log that does not end where it should is not written to, and its account is no reason to delete.
        let mut torn = fs::read(&log).unwrap();
        torn.truncate(torn.len() - 3);
        fs::write(&log, &torn).unwrap();
        put(&ra, "acctA", json!([env("1", "last"), env("3", "three"), env("4", "new")]));
        assert_eq!(pass(&[]), (0, 0, 1));
        assert_eq!(fs::read(&log).unwrap(), torn);
        assert_eq!(in_file(&ra, "acctA"), ["last", "new", "three"]);
    }
}
