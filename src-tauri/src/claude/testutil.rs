//! Fixture helpers. Everything lives under a `tempfile` root: tests never touch real Claude folders.
use super::*;
use serde_json::{json, Value};
use std::fs;

pub fn tmp() -> tempfile::TempDir {
    tempfile::tempdir().unwrap()
}

pub fn paths_in(t: &Path) -> SyncPaths {
    SyncPaths {
        state_dir: t.join("state"),
        old_lock: t.join("old/session-sync.lock"),
        claude_projects: t.join("home/.claude/projects"),
    }
}

/// `<t>/<name>` data root with `config.json` and `claude-code-sessions/<acct>/org`. Returns (root, folder).
pub fn mk_root(t: &Path, name: &str, acct: &str) -> (PathBuf, PathBuf) {
    let root = t.join(name);
    let d = root.join("claude-code-sessions").join(acct).join("org");
    fs::create_dir_all(&d).unwrap();
    fs::write(
        root.join("config.json"),
        json!({"lastKnownAccountUuid": acct}).to_string(),
    )
    .unwrap();
    (root, d)
}

pub fn pair(id: &str, root: &Path, folder: &Path) -> Pair {
    Pair {
        id: id.into(),
        root: root.into(),
        folder: folder.into(),
    }
}

pub fn rec(d: &Path, u: &str, extra: Value) -> PathBuf {
    let mut o = serde_json::Map::new();
    o.insert("sessionId".into(), json!(format!("local_{u}")));
    for (k, v) in extra.as_object().cloned().unwrap_or_default() {
        o.insert(k, v);
    }
    let p = d.join(format!("local_{u}.json"));
    fs::write(&p, Value::Object(o).to_string()).unwrap();
    p
}

pub fn set_mtime(p: &Path, secs: f64) {
    let ft = filetime::FileTime::from_unix_time(
        secs.floor() as i64,
        ((secs - secs.floor()) * 1e9) as u32,
    );
    filetime::set_file_mtime(p, ft).unwrap();
}

pub fn get_mtime(p: &Path) -> f64 {
    secs(mtime(p).unwrap())
}

pub fn read(p: &Path) -> Value {
    serde_json::from_slice(&fs::read(p).unwrap()).unwrap()
}

pub fn mkdir(p: &Path, files: &[(&str, &str)]) {
    fs::create_dir_all(p).unwrap();
    for (n, text) in files {
        let f = p.join(n);
        fs::create_dir_all(f.parent().unwrap()).unwrap();
        fs::write(f, text).unwrap();
    }
}

pub fn quiet(_: &str) {}

pub fn running_of(roots: &[&Path]) -> BTreeSet<PathBuf> {
    roots.iter().map(|r| real_path(r)).collect()
}

pub const NOW: f64 = 1_800_000_000.0;

/// The parity fixture shared with usage-band's repo (`tests/fixtures/usage-band-parity.json`).
pub fn parity() -> Value {
    fixture("usage-band-parity.json")
}

pub fn fixture(name: &str) -> Value {
    let p = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("tests")
        .join("fixtures")
        .join(name);
    serde_json::from_slice(&fs::read(p).unwrap()).unwrap()
}
