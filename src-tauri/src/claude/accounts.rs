//! Accounts config: id, name, data dir. The uuid is read from `<dataDir>/config.json`, nobody types it.
use super::runctl::State;
use super::{copy_tree, real_path, SyncPaths};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AccountKind {
    #[default]
    Claude,
    Gemini,
    Antigravity,
}

impl AccountKind {
    pub fn is_claude(&self) -> bool {
        *self == Self::Claude
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Account {
    pub id: String,
    pub name: String,
    #[serde(rename = "dataDir")]
    pub data_dir: PathBuf,
    /// Accounts with the same group (ignoring case) sync with each other. None never syncs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// The place in `PALETTE` of its default color. None: its place in the list. See `pin_colors`.
    #[serde(default, rename = "colorSlot", skip_serializing_if = "Option::is_none")]
    pub color_slot: Option<usize>,
    /// Which tool owns this account folder. Missing in older files means Claude.
    #[serde(default, skip_serializing_if = "AccountKind::is_claude")]
    pub kind: AccountKind,
}

impl Account {
    pub fn is_claude(&self) -> bool {
        self.kind == AccountKind::Claude
    }
    pub fn is_gemini(&self) -> bool {
        self.kind == AccountKind::Gemini
    }
    pub fn is_antigravity(&self) -> bool {
        self.kind == AccountKind::Antigravity
    }
}

/// Call it before an account changes its place in the list, so each one keeps the color it has now.
pub fn pin_colors(accts: &mut [Account]) {
    for (i, a) in accts.iter_mut().enumerate() {
        a.color_slot.get_or_insert(i);
    }
}

pub const ACCOUNTS_VERSION: u32 = 2;
pub const MIGRATED_GROUP: &str = "Main";

/// The one rule for matching group names.
pub fn group_key(s: &str) -> String {
    s.trim().to_lowercase()
}

/// Groups with 2 or more Claude accounts, sorted by key. The name is the first member's spelling.
pub fn sync_groups(accts: &[Account]) -> Vec<(String, Vec<&Account>)> {
    let mut by: std::collections::BTreeMap<String, (String, Vec<&Account>)> = Default::default();
    for a in accts.iter().filter(|a| a.is_claude()) {
        if let Some(g) = a.group.as_deref().filter(|g| !group_key(g).is_empty()) {
            by.entry(group_key(g))
                .or_insert_with(|| (g.to_string(), vec![]))
                .1
                .push(a);
        }
    }
    by.into_values().filter(|(_, m)| m.len() > 1).collect()
}

#[derive(Debug, PartialEq)]
pub enum AccountsError {
    DuplicateId(String),
    DuplicateFolder(String, String),
    Invalid(String),
}

impl fmt::Display for AccountsError {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::DuplicateId(i) => write!(f, "duplicate account id {i:?}"),
            Self::DuplicateFolder(a, b) => {
                write!(f, "accounts {a:?} and {b:?} share one data folder")
            }
            Self::Invalid(m) => write!(f, "{m}"),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct File {
    version: u32,
    accounts: Vec<Account>,
}

/// Refuses a duplicate id and two accounts on one real folder (symlinks and `..` included).
pub fn validate(accts: &[Account]) -> Result<(), AccountsError> {
    for (i, a) in accts.iter().enumerate() {
        let ra = real_path(&a.data_dir);
        for b in &accts[..i] {
            if a.id == b.id {
                return Err(AccountsError::DuplicateId(a.id.clone()));
            }
            if ra == real_path(&b.data_dir) {
                return Err(AccountsError::DuplicateFolder(b.id.clone(), a.id.clone()));
            }
        }
    }
    Ok(())
}

pub fn load(path: &Path) -> Result<Vec<Account>, AccountsError> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(AccountsError::Invalid(e.to_string())),
    };
    let mut f: File =
        serde_json::from_str(&text).map_err(|e| AccountsError::Invalid(e.to_string()))?;
    for a in &mut f.accounts {
        let d = a.data_dir.to_string_lossy();
        a.data_dir = PathBuf::from(if d.len() > 1 {
            d.trim_end_matches('/')
        } else {
            &d
        });
    }
    if f.version < ACCOUNTS_VERSION {
        // Files before v2 synced every account, so they all start in one group.
        for a in f.accounts.iter_mut().filter(|a| a.group.is_none()) {
            a.group = Some(MIGRATED_GROUP.into());
        }
    }
    validate(&f.accounts)?;
    Ok(f.accounts)
}

pub fn save(path: &Path, accts: &[Account]) -> Result<(), AccountsError> {
    validate(accts)?;
    let io = |e: std::io::Error| AccountsError::Invalid(e.to_string());
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p).map_err(io)?;
    }
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_vec_pretty(&File {
        version: ACCOUNTS_VERSION,
        accounts: accts.to_vec(),
    })
    .map_err(|e| AccountsError::Invalid(e.to_string()))?;
    std::fs::write(&tmp, body).map_err(io)?;
    std::fs::rename(&tmp, path).map_err(io)
}

/// The account's uuid: `lastKnownAccountUuid` of its `config.json` (Claude), or None while unknown or signed out.
pub fn uuid(a: &Account) -> Option<String> {
    if !a.is_claude() {
        return None;
    }
    login(&a.data_dir).map(|(uuid, _)| uuid)
}

fn config(root: &Path) -> Option<serde_json::Value> {
    serde_json::from_slice(&std::fs::read(root.join("config.json")).ok()?).ok()
}

/// Claude keeps `lastKnownAccountUuid` after a sign-out. It clears only this flag, and only once it knows the sign-in
/// state (not while offline). A file without the flag counts as signed in, as in Claude itself.
pub fn signed_out(root: &Path) -> bool {
    config(root).is_some_and(|v| says_signed_out(&v))
}

fn says_signed_out(config: &serde_json::Value) -> bool {
    config.get("windowSizeWasSignedIn") == Some(&false.into())
}

/// Active Google email of a Gemini CLI profile from `<dataDir>/.gemini/google_accounts.json`.
/// Never reads `oauth_creds.json` or any token.
pub fn gemini_email(a: &Account) -> Option<String> {
    let bytes = std::fs::read(a.data_dir.join(".gemini").join("google_accounts.json")).ok()?;
    let v: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    v.get("active")?
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// Number of saved Gemini CLI chat sessions under `<dataDir>/.gemini/tmp/*/chats/` and newest mtime (ms).
pub fn gemini_sessions(a: &Account) -> (u32, Option<i64>) {
    let tmp_dir = a.data_dir.join(".gemini").join("tmp");
    let Ok(projects) = std::fs::read_dir(tmp_dir) else {
        return (0, None);
    };
    let mut count = 0u32;
    let mut newest: Option<i64> = None;
    for proj in projects.flatten() {
        let Ok(chats) = std::fs::read_dir(proj.path().join("chats")) else {
            continue;
        };
        for file in chats.flatten() {
            let name = file.file_name();
            let Some(name) = name.to_str() else { continue };
            if !(name.starts_with("session-") && (name.ends_with(".jsonl") || name.ends_with(".json"))) {
                continue;
            }
            count += 1;
            if let Ok(md) = file.metadata() {
                if let Ok(mt) = md.modified() {
                    if let Ok(d) = mt.duration_since(std::time::UNIX_EPOCH) {
                        let ms = d.as_millis() as i64;
                        newest = Some(newest.map_or(ms, |cur| cur.max(ms)));
                    }
                }
            }
        }
    }
    (count, newest)
}

/// Number of saved Antigravity transcripts under `<dataDir>/.gemini/{antigravity,antigravity-cli,antigravity-ide}/brain/*/.system_generated/logs/transcript.jsonl`.
/// Reads directory metadata only, never opens token or conversation content.
pub fn antigravity_sessions(a: &Account) -> (u32, Option<i64>) {
    let gdir = a.data_dir.join(".gemini");
    let mut count = 0u32;
    let mut newest: Option<i64> = None;
    for sub in ["antigravity", "antigravity-cli", "antigravity-ide"] {
        let Ok(convs) = std::fs::read_dir(gdir.join(sub).join("brain")) else {
            continue;
        };
        for conv in convs.flatten() {
            let log = conv.path().join(".system_generated").join("logs").join("transcript.jsonl");
            let Ok(md) = std::fs::metadata(&log) else {
                continue;
            };
            if !md.is_file() {
                continue;
            }
            count += 1;
            if let Ok(mt) = md.modified() {
                if let Ok(d) = mt.duration_since(std::time::UNIX_EPOCH) {
                    let ms = d.as_millis() as i64;
                    newest = Some(newest.map_or(ms, |cur| cur.max(ms)));
                }
            }
        }
    }
    (count, newest)
}

/// The account's uuid and its workspace. One email can own two workspaces, so the uuid alone is not a whole login.
/// None when signed out.
pub fn login(root: &Path) -> Option<(String, Option<String>)> {
    let v = config(root).filter(|v| !says_signed_out(v))?;
    let text = |k: &str| v.get(k)?.as_str().filter(|s| !s.is_empty()).map(String::from);
    Some((text("lastKnownAccountUuid")?, text("lastActiveOrgUuid")))
}

/// The first other account of the same kind signed in to the same login.
pub fn same_login<'a>(all: impl IntoIterator<Item = &'a Account>, a: &Account) -> Option<&'a Account> {
    if a.is_antigravity() {
        return None;
    }
    if a.is_gemini() {
        let own = gemini_email(a)?.to_lowercase();
        return all.into_iter().find(|o| {
            o.id != a.id
                && o.is_gemini()
                && gemini_email(o).is_some_and(|e| e.to_lowercase() == own)
        });
    }
    let own = login(&a.data_dir)?;
    all.into_iter().find(|o| {
        // An unknown workspace counts as the same one (fail closed).
        o.id != a.id
            && o.is_claude()
            && login(&o.data_dir).is_some_and(|l| l.0 == own.0 && (l.1 == own.1 || l.1.is_none() || own.1.is_none()))
    })
}

fn expand(s: &str, home: &Path) -> PathBuf {
    let s = if s.len() > 1 {
        s.trim_end_matches('/')
    } else {
        s
    };
    match s.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None if s == "~" => home.to_path_buf(),
        None => PathBuf::from(s),
    }
}

/// Reads agent-setup `claude/accounts.json` (id, name, dataDir; the rest is ignored).
pub fn parse_agent_setup(text: &str, home: &Path) -> Result<Vec<Account>, AccountsError> {
    let v: serde_json::Value =
        serde_json::from_str(text).map_err(|e| AccountsError::Invalid(e.to_string()))?;
    let list = v
        .get("accounts")
        .and_then(|a| a.as_array())
        .ok_or_else(|| AccountsError::Invalid("no accounts list".into()))?;
    let mut out = vec![];
    for a in list {
        let s = |k: &str| a.get(k).and_then(|x| x.as_str()).map(String::from);
        match (s("id"), s("name"), s("dataDir")) {
            (Some(id), Some(name), Some(d)) => out.push(Account {
                id,
                name,
                data_dir: expand(&d, home),
                group: None,
                color_slot: None,
                kind: AccountKind::Claude,
            }),
            _ => {
                return Err(AccountsError::Invalid(
                    "account without id, name or dataDir".into(),
                ))
            }
        }
    }
    validate(&out)?;
    Ok(out)
}

/// First run: when `config` does not exist yet, copy the accounts of agent-setup. Returns whether it imported.
pub fn import_agent_setup(src: &Path, config: &Path, home: &Path) -> Result<bool, AccountsError> {
    if config.exists() || !src.exists() {
        return Ok(false);
    }
    let text = std::fs::read_to_string(src).map_err(|e| AccountsError::Invalid(e.to_string()))?;
    let mut accts = parse_agent_setup(&text, home)?;
    // The old script synced every account.
    for a in &mut accts {
        a.group = Some(MIGRATED_GROUP.into());
    }
    save(config, &accts)?;
    Ok(true)
}

#[derive(Debug, Default, PartialEq)]
pub struct ImportReport {
    pub resolved_roots: usize,
    pub written_roots: usize,
    pub copied_dirs: Vec<String>,
}

/// One-time import of `~/.local/state/agent-setup`: `session-sync-state.json` and the `removed/`,
/// `overwritten/`, `scratch-dupes/` folders. Copies; the old folder stays in place for 30 days.
pub fn import_old_state(old_dir: &Path, paths: &SyncPaths) -> std::io::Result<ImportReport> {
    let marker = paths.state_dir.join("imported-from-agent-setup");
    let mut rep = ImportReport::default();
    if marker.exists() {
        return Ok(rep);
    }
    std::fs::create_dir_all(&paths.state_dir)?;
    if let Ok(bytes) = std::fs::read(old_dir.join("session-sync-state.json")) {
        if let Ok(old) = serde_json::from_slice::<serde_json::Value>(&bytes) {
            let mut st = State::load(&paths.state_file());
            if let Some(r) = old.get("resolved_roots").and_then(|v| v.as_array()) {
                for r in r.iter().filter_map(|x| x.as_str()) {
                    if !st.resolved_roots.iter().any(|x| x == r) {
                        st.resolved_roots.push(r.to_string());
                    }
                }
                rep.resolved_roots = r.len();
            }
            if let Some(w) = old.get("written").and_then(|v| v.as_object()) {
                for (root, keys) in w {
                    for (k, t) in keys.as_object().into_iter().flatten() {
                        if let Some(t) = t.as_f64() {
                            st.written
                                .entry(root.clone())
                                .or_default()
                                .entry(k.clone())
                                .or_insert(t);
                        }
                    }
                }
                rep.written_roots = w.len();
            }
            st.resolved_roots.sort();
            st.save(&paths.state_file())?;
        }
    }
    for name in ["removed", "overwritten", "scratch-dupes"] {
        let from = old_dir.join("session-sync").join(name);
        if from.is_dir() {
            merge_tree(&from, &paths.state_dir.join(name))?;
            rep.copied_dirs.push(name.to_string());
        }
    }
    std::fs::write(marker, b"")?;
    Ok(rep)
}

/// Copies `src` into `dst`, never overwriting an existing file.
fn merge_tree(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for e in std::fs::read_dir(src)? {
        let e = e?;
        let to = dst.join(e.file_name());
        if e.file_type()?.is_dir() {
            merge_tree(&e.path(), &to)?;
        } else if !to.exists() {
            copy_tree(&e.path(), &to)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::*;

    fn acct(id: &str, dir: &Path) -> Account {
        Account {
            id: id.into(),
            name: id.into(),
            data_dir: dir.to_path_buf(),
            group: None,
            color_slot: None,
            kind: AccountKind::Claude,
        }
    }

    #[test]
    fn gemini_accounts_read_email_detect_duplicates_and_skip_sync_groups() {
        let t = tmp();
        let make = |id: &str, email: Option<&str>| {
            let dir = t.path().join(id);
            let gdir = dir.join(".gemini");
            std::fs::create_dir_all(gdir.join("tmp/proj/chats")).unwrap();
            if let Some(e) = email {
                std::fs::write(gdir.join("google_accounts.json"), format!(r#"{{"active":"{e}"}}"#)).unwrap();
                std::fs::write(gdir.join("tmp/proj/chats/session-2026-01-01-a1b2c3d4.jsonl"), "{}\n").unwrap();
            }
            Account { id: id.into(), name: id.to_uppercase(), data_dir: dir, group: Some("Team".into()), color_slot: None, kind: AccountKind::Gemini }
        };
        let a = make("g1", Some("Dev@Example.com"));
        let b = make("g2", Some("dev@example.com"));
        let c = make("g3", None);
        assert_eq!(gemini_email(&a).as_deref(), Some("Dev@Example.com"));
        assert_eq!(gemini_email(&c), None);
        assert_eq!(gemini_sessions(&a).0, 1);
        assert_eq!(same_login([&a, &b, &c], &a).map(|x| x.id.as_str()), Some("g2"));
        assert!(sync_groups(&[a, b, c]).is_empty());
    }

    // py: accounts: duplicate id refused
    #[test]
    fn duplicate_id_refused() {
        let t = tmp();
        let r = validate(&[
            acct("a", &t.path().join("X")),
            acct("a", &t.path().join("Y")),
        ]);
        assert_eq!(r, Err(AccountsError::DuplicateId("a".into())));
    }

    // py: accounts: duplicate data folder (by realpath) refused
    #[test]
    fn duplicate_folder_by_realpath_refused() {
        let t = tmp();
        let x = t.path().join("X");
        std::fs::create_dir(&x).unwrap();
        let r = validate(&[acct("a", &x), acct("b", &t.path().join("X/../X/"))]);
        assert!(matches!(r, Err(AccountsError::DuplicateFolder(..))));
    }

    // py: accounts: symlinked duplicate data folder refused
    #[cfg(unix)]
    #[test]
    fn symlinked_duplicate_folder_refused() {
        let t = tmp();
        let x = t.path().join("X");
        std::fs::create_dir(&x).unwrap();
        std::os::unix::fs::symlink(&x, t.path().join("Xlink")).unwrap();
        let r = validate(&[acct("a", &x), acct("b", &t.path().join("Xlink"))]);
        assert!(matches!(r, Err(AccountsError::DuplicateFolder(..))));
    }

    // py: accounts: distinct entries accepted
    #[test]
    fn load_trims_a_trailing_slash_from_the_data_dir() {
        let t = tmp();
        let p = t.path().join("accounts.json");
        std::fs::write(
            &p,
            r#"{"version":1,"accounts":[{"id":"a","name":"A","dataDir":"/x/y/"}]}"#,
        )
        .unwrap();
        assert_eq!(load(&p).unwrap()[0].data_dir, PathBuf::from("/x/y"));
    }

    #[test]
    fn distinct_entries_accepted() {
        let t = tmp();
        assert_eq!(
            validate(&[
                acct("a", &t.path().join("X")),
                acct("b", &t.path().join("Y"))
            ]),
            Ok(())
        );
    }

    // py: accounts: parsed from the accounts file in order
    #[test]
    fn parsed_in_order_and_roundtrip() {
        let t = tmp();
        let f = t.path().join("accounts.json");
        let list = vec![
            acct("personal", &t.path().join("P")),
            acct("company", &t.path().join("C")),
        ];
        save(&f, &list).unwrap();
        assert_eq!(load(&f).unwrap(), list);
        assert_eq!(load(&t.path().join("none.json")).unwrap(), vec![]);
        // v1 loads in "Main"; v2 without a group stays None; a group survives save and load.
        std::fs::write(&f, r#"{"version":1,"accounts":[{"id":"a","name":"a","dataDir":"/x"}]}"#)
            .unwrap();
        assert_eq!(load(&f).unwrap()[0].group.as_deref(), Some("Main"));
        std::fs::write(&f, r#"{"version":2,"accounts":[{"id":"a","name":"a","dataDir":"/x"}]}"#)
            .unwrap();
        assert_eq!(load(&f).unwrap()[0].group, None);
        let mut g = list.clone();
        g[0].group = Some("Work".into());
        save(&f, &g).unwrap();
        assert_eq!(load(&f).unwrap(), g);
    }

    #[test]
    fn save_refuses_duplicates_and_load_rejects_them() {
        let t = tmp();
        let f = t.path().join("a.json");
        assert!(save(
            &f,
            &[
                acct("a", &t.path().join("X")),
                acct("a", &t.path().join("Y"))
            ]
        )
        .is_err());
        std::fs::write(&f, r#"{"version":1,"accounts":[{"id":"a","name":"a","dataDir":"/x"},{"id":"a","name":"b","dataDir":"/y"}]}"#).unwrap();
        assert!(load(&f).is_err());
    }

    #[test]
    fn uuid_comes_from_config_json() {
        let t = tmp();
        let a = acct("a", t.path());
        assert_eq!(uuid(&a), None);
        std::fs::write(
            t.path().join("config.json"),
            r#"{"lastKnownAccountUuid":"u-1"}"#,
        )
        .unwrap();
        assert_eq!(uuid(&a), Some("u-1".into()));
        // A sign-out keeps the uuid and clears only the flag.
        for (flag, want) in [(true, Some("u-1".into())), (false, None)] {
            let v = serde_json::json!({"lastKnownAccountUuid": "u-1", "windowSizeWasSignedIn": flag});
            std::fs::write(t.path().join("config.json"), v.to_string()).unwrap();
            assert_eq!(uuid(&a), want);
        }
        std::fs::write(
            t.path().join("config.json"),
            r#"{"lastKnownAccountUuid":""}"#,
        )
        .unwrap();
        assert_eq!(uuid(&a), None);
    }

    #[test]
    fn imports_agent_setup_accounts_once() {
        let t = tmp();
        let home = t.path().join("home");
        let src = t.path().join("accounts.json");
        std::fs::write(&src, r##"{"accountLabel":"left","accounts":[
          {"id":"personal","name":"Personal","dataDir":"~/Library/Application Support/Claude/","uuid":"x","color":"#111"},
          {"id":"company","name":"Company","dataDir":"/abs/C","color":"#222"}]}"##).unwrap();
        let cfg = t.path().join("lydra/accounts.json");
        assert!(import_agent_setup(&src, &cfg, &home).unwrap());
        let got = load(&cfg).unwrap();
        assert_eq!(
            got[0].data_dir,
            home.join("Library/Application Support/Claude")
        );
        assert_eq!(got[1].data_dir, PathBuf::from("/abs/C"));
        assert!(
            !import_agent_setup(&src, &cfg, &home).unwrap(),
            "second run keeps the user's file"
        );
    }

    #[test]
    fn import_of_duplicate_accounts_writes_nothing() {
        let t = tmp();
        let src = t.path().join("accounts.json");
        std::fs::write(&src, r#"{"accounts":[{"id":"a","name":"a","dataDir":"/x"},{"id":"a","name":"b","dataDir":"/y"}]}"#).unwrap();
        let cfg = t.path().join("cfg.json");
        assert!(import_agent_setup(&src, &cfg, t.path()).is_err());
        assert!(!cfg.exists());
    }

    #[test]
    fn imports_old_state_and_folders_and_leaves_the_old_ones() {
        let t = tmp();
        let old = t.path().join("old");
        std::fs::create_dir_all(old.join("session-sync/removed/personal")).unwrap();
        std::fs::write(old.join("session-sync/removed/personal/local_1.json"), "{}").unwrap();
        std::fs::create_dir_all(old.join("session-sync/overwritten/B")).unwrap();
        std::fs::create_dir_all(old.join("session-sync/scratch-dupes/B/scratch-x")).unwrap();
        std::fs::write(old.join("session-sync-state.json"), r#"{"resolved_roots":["/r/B","/r/A"],"written":{"/r/A":{"w1":1700000000.5}},"pins_base":["p"]}"#).unwrap();
        let paths = paths_in(t.path());
        let rep = import_old_state(&old, &paths).unwrap();
        assert_eq!((rep.resolved_roots, rep.written_roots), (2, 1));
        let st = State::load(&paths.state_file());
        assert_eq!(st.resolved_roots, vec!["/r/A", "/r/B"]);
        assert_eq!(st.written["/r/A"]["w1"], 1700000000.5);
        assert!(paths.removed().join("personal/local_1.json").exists());
        assert!(paths.dupes().join("B/scratch-x").is_dir());
        assert!(
            old.join("session-sync/removed/personal/local_1.json")
                .exists(),
            "old folder stays"
        );
        assert_eq!(
            import_old_state(&old, &paths).unwrap(),
            ImportReport::default(),
            "runs once"
        );
    }

    #[test]
    fn old_state_missing_is_fine() {
        let t = tmp();
        let rep = import_old_state(&t.path().join("nope"), &paths_in(t.path())).unwrap();
        assert_eq!(rep, ImportReport::default());
    }
}
