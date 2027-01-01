//! First-run setup, before the scheduler starts: the accounts file, the frame colors, and the old agent-setup state.
//! Every step is idempotent. A step that fails is reported and the rest still run (a missing file never blocks launch).
use crate::claude::accounts::{self, Account, ImportReport};
use crate::claude::frames::{self, Side};
use crate::claude::{manage, SyncPaths};
use std::path::Path;

pub struct Bootstrap<'a> {
    /// `<app config>/accounts.json`.
    pub accounts_path: &'a Path,
    /// `$CLAUDE_CONFIG_DIR` or `~/.claude`: where frame files live.
    pub config_dir: &'a Path,
    pub home: &'a Path,
    /// `~/.local/state/agent-setup`.
    pub old_state_dir: &'a Path,
    pub paths: &'a SyncPaths,
    pub default_root: &'a Path,
    pub accounts_dir: &'a Path,
    /// Windows: `%APPDATA%` and `%LOCALAPPDATA%`. Only the folder repair reads them.
    pub roaming: &'a Path,
    pub local: &'a Path,
    /// The agent-setup accounts file (`SESSION_SYNC_ACCOUNTS`), when the env names one.
    pub agent_setup_accounts: Option<&'a Path>,
    pub now_ms: i64,
}

#[derive(Debug, Default, PartialEq)]
pub struct Report {
    pub imported_accounts: bool,
    pub seeded_frames: usize,
    pub old_state: Option<ImportReport>,
    pub default_written: bool,
    pub errors: Vec<String>,
}

pub fn run(b: &Bootstrap) -> Report {
    let mut r = Report::default();
    let missing = !b.accounts_path.exists();
    // (a) Accounts from agent-setup, only while Lydra has none of its own.
    if let (true, Some(src)) = (missing, b.agent_setup_accounts) {
        match accounts::import_agent_setup(src, b.accounts_path, b.home) {
            Ok(did) => r.imported_accounts = did,
            Err(e) => r.errors.push(format!("import of {}: {e}", src.display())),
        }
        // (b) Frame files from the imported colors. `seed` writes only where no frame exists.
        if r.imported_accounts {
            match seed_frames(b, src) {
                Ok(n) => r.seeded_frames = n,
                Err(e) => r.errors.push(format!("frame colors: {e}")),
            }
        }
    }
    // (c) The old agent-setup state, once (its marker stops a second import).
    match accounts::import_old_state(b.old_state_dir, b.paths) {
        Ok(rep) => r.old_state = Some(rep),
        Err(e) => r.errors.push(format!("old state import: {e}")),
    }
    // (d) Still no accounts file: one account for the default Claude folder, so the window is not empty.
    if !b.accounts_path.exists() {
        let default = Account {
            id: "default".into(),
            name: "Claude".into(),
            data_dir: b.default_root.to_path_buf(),
            group: None,
            color_slot: None,
            kind: accounts::AccountKind::Claude,
        };
        match accounts::save(b.accounts_path, &[default]) {
            Ok(()) => r.default_written = true,
            Err(e) => r.errors.push(format!("default account: {e}")),
        }
    }
    // (e) Windows: folders that 0.7.0 got wrong, or that a Claude update moved.
    if cfg!(windows) {
        if let Err(e) = repair_dirs(b) {
            r.errors.push(format!("account folders: {e}"));
        }
    }
    r
}

fn repair_dirs(b: &Bootstrap) -> Result<(), accounts::AccountsError> {
    let mut list = accounts::load(b.accounts_path)?;
    if manage::repair_windows_dirs(&mut list, b.roaming, b.local, b.default_root, b.accounts_dir) {
        accounts::save(b.accounts_path, &list)?;
    }
    Ok(())
}

/// The `color` of each agent-setup account (the shared `Account` type has none), by id.
fn agent_colors(text: &str) -> Vec<(String, String)> {
    let v: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    let list = v.get("accounts").and_then(|a| a.as_array());
    list.into_iter()
        .flatten()
        .filter_map(|a| {
            let s = |k: &str| a.get(k)?.as_str().map(String::from);
            Some((s("id")?, s("color")?))
        })
        .collect()
}

fn seed_frames(b: &Bootstrap, src: &Path) -> Result<usize, String> {
    let text = std::fs::read_to_string(src).map_err(|e| e.to_string())?;
    let colors = agent_colors(&text);
    let accts = accounts::load(b.accounts_path).map_err(|e| e.to_string())?;
    let mut n = 0;
    for a in &accts {
        // No uuid yet: the account has not signed in, so there is no frame file to name.
        let (Some(uuid), Some((_, color))) =
            (accounts::uuid(a), colors.iter().find(|(id, _)| *id == a.id))
        else {
            continue;
        };
        let path = frames::frame_path(b.config_dir, &uuid);
        let seeded = frames::seed(&path, &a.name, color, Side::Right, b.now_ms);
        if matches!(seeded, Ok(Some(_))) {
            n += 1;
        } else if let Err(e) = seeded {
            return Err(e.to_string());
        }
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::{paths_in, tmp};
    use serde_json::json;
    use std::fs;
    use std::path::PathBuf;

    struct Fx {
        t: tempfile::TempDir,
        paths: SyncPaths,
    }

    impl Fx {
        fn new() -> Fx {
            let t = tmp();
            let paths = paths_in(t.path());
            Fx { t, paths }
        }
        fn p(&self, rel: &str) -> PathBuf {
            self.t.path().join(rel)
        }
        /// An agent-setup accounts file with `~/` data dirs under the fixture home.
        fn agent_setup(&self, list: serde_json::Value) -> PathBuf {
            let p = self.p("agent-setup/accounts.json");
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(&p, json!({ "accounts": list }).to_string()).unwrap();
            p
        }
        /// A data root whose config.json names `uuid`.
        fn root_with_uuid(&self, rel: &str, uuid: &str) {
            let d = self.p(&format!("home/{rel}"));
            fs::create_dir_all(&d).unwrap();
            fs::write(
                d.join("config.json"),
                json!({"lastKnownAccountUuid": uuid}).to_string(),
            )
            .unwrap();
        }
        fn run(&self, env: Option<&Path>) -> Report {
            run(&Bootstrap {
                accounts_path: &self.p("cfg/accounts.json"),
                config_dir: &self.p("claude-cfg"),
                home: &self.p("home"),
                old_state_dir: &self.p("home/.local/state/agent-setup"),
                paths: &self.paths,
                default_root: &self.p("default-root"),
                accounts_dir: &self.p("home/.lydra"),
                roaming: &self.p("roaming"),
                local: &self.p("local"),
                agent_setup_accounts: env,
                now_ms: 1_000,
            })
        }
        fn saved(&self) -> Vec<Account> {
            accounts::load(&self.p("cfg/accounts.json")).unwrap()
        }
    }

    fn two() -> serde_json::Value {
        json!([
            {"id": "work", "name": "Work", "dataDir": "~/work", "color": "#9333ea"},
            {"id": "home", "name": "Home", "dataDir": "~/home-acct", "color": "teal"},
        ])
    }

    #[test]
    fn imports_the_agent_setup_accounts_when_the_file_is_missing() {
        let f = Fx::new();
        let src = f.agent_setup(two());
        let r = f.run(Some(&src));
        assert!(r.imported_accounts && !r.default_written, "{r:?}");
        let got: Vec<_> = f.saved().into_iter().map(|a| a.id).collect();
        assert_eq!(got, ["work", "home"]);
        assert_eq!(f.saved()[0].data_dir, f.p("home/work"));
    }

    #[test]
    fn an_existing_accounts_file_is_never_replaced() {
        let f = Fx::new();
        let src = f.agent_setup(two());
        fs::create_dir_all(f.p("cfg")).unwrap();
        let mine = vec![Account {
            id: "mine".into(),
            name: "Mine".into(),
            data_dir: f.p("m"),
            group: None,
            color_slot: None,
            kind: accounts::AccountKind::Claude,
        }];
        accounts::save(&f.p("cfg/accounts.json"), &mine).unwrap();
        let r = f.run(Some(&src));
        assert!(!r.imported_accounts && !r.default_written);
        assert_eq!(f.saved(), mine);
    }

    #[test]
    fn seeds_frames_from_the_imported_colors_only_where_the_uuid_is_known_and_no_frame_exists() {
        let f = Fx::new();
        let src = f.agent_setup(two());
        f.root_with_uuid("work", "u-work");
        // "home" has no config.json yet: no uuid, so no frame.
        let existing = frames::frame_path(&f.p("claude-cfg"), "u-work");
        let r = f.run(Some(&src));
        assert_eq!(r.seeded_frames, 1, "{r:?}");
        let fr = frames::read(&existing).expect("frame written");
        assert_eq!((fr.label.as_str(), fr.color.as_str()), ("WORK", "#9333ea"));
        // A second run (accounts exist now) leaves an edited frame alone.
        frames::set(&existing, "#16a34a", Some("MINE"), 5).unwrap();
        f.run(Some(&src));
        assert_eq!(frames::read(&existing).unwrap().label, "MINE");
    }

    #[test]
    fn a_color_name_is_read_like_a_hex_and_a_bad_one_falls_back_to_gray() {
        let f = Fx::new();
        let src = f.agent_setup(json!([
            {"id": "a", "name": "A", "dataDir": "~/a", "color": "teal"},
            {"id": "b", "name": "B", "dataDir": "~/b", "color": "nonsense"},
        ]));
        f.root_with_uuid("a", "u-a");
        f.root_with_uuid("b", "u-b");
        f.run(Some(&src));
        let c = |u| {
            frames::read(&frames::frame_path(&f.p("claude-cfg"), u))
                .unwrap()
                .color
        };
        assert_eq!(
            (c("u-a").as_str(), c("u-b").as_str()),
            ("#0d9488", "#6b7280")
        );
    }

    #[test]
    fn the_old_state_is_imported_once() {
        let f = Fx::new();
        let old = f.p("home/.local/state/agent-setup");
        fs::create_dir_all(&old).unwrap();
        fs::write(
            old.join("session-sync-state.json"),
            json!({"resolved_roots": ["/r1", "/r2"]}).to_string(),
        )
        .unwrap();
        let first = f.run(None);
        assert_eq!(first.old_state.as_ref().map(|r| r.resolved_roots), Some(2));
        let again = f.run(None);
        assert_eq!(again.old_state, Some(ImportReport::default()));
    }

    #[test]
    fn without_any_accounts_a_default_one_is_written_for_the_default_root() {
        let f = Fx::new();
        let r = f.run(None);
        assert!(r.default_written && !r.imported_accounts, "{r:?}");
        assert_eq!(
            f.saved(),
            [Account {
                id: "default".into(),
                name: "Claude".into(),
                data_dir: f.p("default-root"),
                group: None,
                color_slot: None,
                kind: accounts::AccountKind::Claude,
            }]
        );
        let text = fs::read_to_string(f.p("cfg/accounts.json")).unwrap();
        assert!(text.contains("\"version\": 2") && !text.contains("group"), "{text}");
        // Not again.
        assert!(!f.run(None).default_written);
    }

    #[test]
    fn an_unreadable_agent_setup_file_is_reported_and_the_default_still_lands() {
        let f = Fx::new();
        let bad = f.p("agent-setup/accounts.json");
        fs::create_dir_all(bad.parent().unwrap()).unwrap();
        fs::write(&bad, "not json").unwrap();
        let r = f.run(Some(&bad));
        assert!(!r.errors.is_empty() && r.default_written, "{r:?}");
    }

    #[test]
    fn a_missing_env_file_is_not_an_error() {
        let f = Fx::new();
        let r = f.run(Some(&f.p("nope.json")));
        assert!(r.default_written, "{r:?}");
    }
}
