//! Add and remove accounts. The only writer of `accounts.json` stays `accounts::save` (atomic); this module decides
//! what to write. It never touches the contents of an existing data folder. It moves a folder Lydra created to the
//! Trash only when the owner chooses that on removal.
use super::accounts::{self, Account};
use super::process::{running_roots, ProcessSource};
use super::runctl::{acquire, State};
use super::{real_path, root_key, SyncPaths};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const MAX_NAME_CHARS: usize = 32;

/// Lowercase ASCII letters, digits and single hyphens. A name with none of those becomes "account".
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let out = out.trim_matches('-');
    if out.is_empty() {
        "account".into()
    } else {
        out.into()
    }
}

/// `base`, or `base-2`, `base-3`, ... when an id is taken.
pub fn unique_id(base: &str, existing: &[Account]) -> String {
    let taken = |id: &str| existing.iter().any(|a| a.id == id);
    if !taken(base) {
        return base.into();
    }
    (2..)
        .map(|n| format!("{base}-{n}"))
        .find(|id| !taken(id))
        .expect("an unbounded range has a free id")
}

/// `<parent of the default root>/Claude-<id>`: next to Claude's own folder (macOS: `~/Library/Application Support`).
pub fn data_dir_for(default_root: &Path, id: &str) -> PathBuf {
    default_root
        .parent()
        .unwrap_or(default_root)
        .join(format!("Claude-{id}"))
}

/// A data folder Lydra created: exactly where `add_account` puts it. One rule for the status flag and the removal.
pub fn is_lydra_folder(a: &Account, default_root: &Path) -> bool {
    real_path(&a.data_dir) == real_path(&data_dir_for(default_root, &a.id))
        && real_path(&a.data_dir) != real_path(default_root)
}

/// The trimmed name, or the line to show: 1 to 32 characters, unique ignoring case.
pub fn validate_name(name: &str, existing: &[Account]) -> Result<String, String> {
    let name = name.trim();
    match name.chars().count() {
        0 => return Err("Enter a name.".into()),
        n if n > MAX_NAME_CHARS => {
            return Err(format!("Use {MAX_NAME_CHARS} characters or fewer."))
        }
        _ => {}
    }
    let lower = name.to_lowercase();
    if existing
        .iter()
        .any(|a| a.name.trim().to_lowercase() == lower)
    {
        return Err("An account with this name already exists.".into());
    }
    Ok(name.to_string())
}

/// The group to store: None for empty, else the trimmed name in the spelling an existing group already uses.
pub fn validate_group(s: &str, existing: &[Account]) -> Result<Option<String>, String> {
    let s = s.trim();
    if s.is_empty() {
        return Ok(None);
    }
    if s.chars().count() > MAX_NAME_CHARS {
        return Err(format!("Use {MAX_NAME_CHARS} characters or fewer."));
    }
    if s.chars().any(char::is_control) {
        return Err("Use letters, numbers and spaces.".into());
    }
    let key = accounts::group_key(s);
    let known = existing
        .iter()
        .filter_map(|a| a.group.as_deref())
        .find(|g| accounts::group_key(g) == key);
    Ok(Some(known.unwrap_or(s).to_string()))
}

/// Sets or clears an account's sync group and saves.
pub fn set_group(accounts_path: &Path, id: &str, group: Option<&str>) -> Result<Account, String> {
    let mut list = accounts::load(accounts_path).map_err(|e| e.to_string())?;
    let at = list
        .iter()
        .position(|a| a.id == id)
        .ok_or_else(|| format!("Unknown account {id:?}."))?;
    list[at].group = validate_group(group.unwrap_or(""), &list)?;
    accounts::save(accounts_path, &list).map_err(|e| e.to_string())?;
    Ok(list[at].clone())
}

/// Renames a sync group on every account that has it and saves. Returns the stored name.
/// The name of another group is refused: that would merge the two and sync accounts that were apart.
pub fn rename_group(accounts_path: &Path, from: &str, to: &str) -> Result<String, String> {
    let mut list = accounts::load(accounts_path).map_err(|e| e.to_string())?;
    let is_from = |a: &Account| {
        let key = a.group.as_deref().map(accounts::group_key);
        key == Some(accounts::group_key(from))
    };
    let others: Vec<Account> = list.iter().filter(|a| !is_from(a)).cloned().collect();
    if others.len() == list.len() {
        return Err(format!("There is no group {from:?}."));
    }
    let to = validate_group(to, &others)?.ok_or("Enter a name.")?;
    let key = accounts::group_key(&to);
    if let Some(g) = others
        .iter()
        .filter_map(|a| a.group.as_deref())
        .find(|g| accounts::group_key(g) == key)
    {
        return Err(format!("{g} already exists."));
    }
    for a in list.iter_mut().filter(|a| is_from(a)) {
        a.group = Some(to.clone());
    }
    accounts::save(accounts_path, &list).map_err(|e| e.to_string())?;
    Ok(to)
}

/// Appends a new account and creates its data folder when missing. An existing folder is left as it is.
pub fn add_account(
    accounts_path: &Path,
    default_root: &Path,
    name: &str,
) -> Result<Account, String> {
    let mut list = accounts::load(accounts_path).map_err(|e| e.to_string())?;
    let name = validate_name(name, &list)?;
    let id = unique_id(&slug(&name), &list);
    let account = Account {
        data_dir: data_dir_for(default_root, &id),
        id,
        name,
        group: None,
    };
    list.push(account.clone());
    accounts::validate(&list).map_err(|e| e.to_string())?;
    // Only a missing folder is created; an existing one is used as it is.
    if !account.data_dir.exists() {
        std::fs::create_dir_all(&account.data_dir).map_err(|e| e.to_string())?;
    }
    accounts::save(accounts_path, &list).map_err(|e| e.to_string())?;
    Ok(account)
}

/// Removes the `accounts.json` entry and Lydra's state for it. The data folder and Claude's files stay,
/// unless `trash_folder` is set: then a folder Lydra created, with no Claude running on it, moves to the Trash
/// (never deleted for good). The default account cannot be removed.
pub fn remove_account(
    accounts_path: &Path,
    default_root: &Path,
    id: &str,
    paths: &SyncPaths,
    trash_folder: bool,
    procs: &dyn ProcessSource,
) -> Result<(), String> {
    let mut list = accounts::load(accounts_path).map_err(|e| e.to_string())?;
    let at = list
        .iter()
        .position(|a| a.id == id)
        .ok_or_else(|| format!("Unknown account {id:?}."))?;
    if real_path(&list[at].data_dir) == real_path(default_root) {
        return Err("The default account cannot be removed.".into());
    }
    if trash_folder {
        let dir = &list[at].data_dir;
        if !is_lydra_folder(&list[at], default_root) {
            return Err("Lydra did not create this folder, so it will not move it to the Trash.".into());
        }
        // Any detection error counts as running.
        if !running_roots(procs, std::slice::from_ref(dir), default_root).is_empty() {
            return Err("Close this account's Claude window first, then remove it.".into());
        }
        if !dir.is_dir() {
            return Err("The folder is missing, so there is nothing to move to the Trash.".into());
        }
    }
    // The sync lock keeps a running pass from writing state for a root while it is dropped.
    let _lock = acquire(
        &[&paths.lock_file(), &paths.old_lock],
        Duration::from_secs(1),
    )
    .map_err(|e| e.to_string())?
    .ok_or("A sync is running. Try again in a moment.")?;
    let removed = list.remove(at);
    accounts::save(accounts_path, &list).map_err(|e| e.to_string())?;
    let key = root_key(&removed.data_dir);
    let mut st = State::load(&paths.state_file());
    st.resolved_roots.retain(|r| *r != key);
    st.written.remove(&key);
    st.save(&paths.state_file()).map_err(|e| e.to_string())?;
    if trash_folder {
        move_to_trash(&removed.data_dir)
            .map_err(|e| format!("Removed from Lydra. The folder could not be moved to the Trash: {e}"))?;
    }
    Ok(())
}

/// macOS uses NSFileManager (no Finder automation prompt); other systems use the crate's default.
fn move_to_trash(dir: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let mut ctx = trash::TrashContext::default();
        ctx.set_delete_method(DeleteMethod::NsFileManager);
        return ctx.delete(dir).map_err(|e| e.to_string());
    }
    #[cfg(not(target_os = "macos"))]
    trash::delete(dir).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::{paths_in, tmp};
    use std::fs;

    struct NoProcs;
    impl ProcessSource for NoProcs {
        fn list(&self) -> Result<Vec<super::super::process::ProcInfo>, String> {
            Ok(vec![])
        }
    }

    fn acct(id: &str, name: &str, dir: &Path) -> Account {
        Account {
            id: id.into(),
            name: name.into(),
            data_dir: dir.to_path_buf(),
            group: None,
        }
    }

    /// `<t>/Support/Claude` is the default root; the accounts file is `<t>/cfg/accounts.json`.
    struct Fx {
        t: tempfile::TempDir,
    }
    impl Fx {
        fn new() -> Fx {
            let t = tmp();
            fs::create_dir_all(t.path().join("Support/Claude")).unwrap();
            Fx { t }
        }
        fn default_root(&self) -> PathBuf {
            self.t.path().join("Support/Claude")
        }
        fn file(&self) -> PathBuf {
            self.t.path().join("cfg/accounts.json")
        }
        fn seed_default(&self) {
            accounts::save(
                &self.file(),
                &[acct("default", "Claude", &self.default_root())],
            )
            .unwrap();
        }
    }

    #[test]
    fn slugs_are_lowercase_ascii_with_single_hyphens() {
        for (name, want) in [
            ("Work", "work"),
            ("Work Account!", "work-account"),
            ("  --A__B  ", "a-b"),
            ("Client 42", "client-42"),
            ("Éclair", "clair"),
            ("日本", "account"),
            ("---", "account"),
        ] {
            assert_eq!(slug(name), want, "{name:?}");
        }
    }

    #[test]
    fn a_taken_id_gets_the_next_number() {
        let d = Path::new("d");
        let list = [acct("work", "Work", d), acct("work-2", "W2", d)];
        assert_eq!(unique_id("home", &list), "home");
        assert_eq!(unique_id("work", &list), "work-3");
        assert_eq!(unique_id("work", &list[..1]), "work-2");
    }

    #[test]
    fn the_data_dir_sits_next_to_the_default_root() {
        let f = Fx::new();
        let got = data_dir_for(&f.default_root(), "work");
        assert_eq!(got, f.t.path().join("Support").join("Claude-work"));
    }

    #[test]
    fn names_are_trimmed_bounded_and_unique_ignoring_case() {
        let d = Path::new("d");
        let list = [acct("work", "Work", d)];
        assert_eq!(validate_name("  Home  ", &list), Ok("Home".into()));
        assert!(validate_name("   ", &list).is_err());
        assert!(validate_name("", &list).is_err());
        assert!(validate_name(&"x".repeat(33), &list).is_err());
        assert_eq!(
            validate_name(&"x".repeat(32), &list).map(|n| n.len()),
            Ok(32)
        );
        // Characters, not bytes.
        assert!(validate_name(&"é".repeat(32), &list).is_ok());
        assert!(validate_name("WORK", &list).is_err());
        assert!(validate_name(" work ", &list).is_err());
        // Groups: empty clears, trimmed, bounded, no control characters, existing spelling wins.
        let mut g = list.clone();
        g[0].group = Some("Work".into());
        assert_eq!(validate_group("  ", &g), Ok(None));
        assert_eq!(validate_group(" home ", &g), Ok(Some("home".into())));
        assert_eq!(validate_group(" WORK", &g), Ok(Some("Work".into())));
        assert!(validate_group(&"x".repeat(33), &g).is_err());
        assert!(validate_group("a\nb", &g).is_err());
        // A rename reaches every member, may change only the case, and never merges into another group.
        let t = tmp();
        let p = t.path().join("accounts.json");
        let in_group = |id: &str, g: &str| Account { group: Some(g.into()), ..acct(id, id, &t.path().join(id)) };
        accounts::save(&p, &[in_group("a", "Main"), in_group("b", "main"), in_group("c", "Team")]).unwrap();
        assert!(rename_group(&p, "Main", " TEAM ").is_err());
        assert!(rename_group(&p, "Main", " ").is_err());
        assert_eq!(rename_group(&p, "Main", "MAIN"), Ok("MAIN".into()));
        assert_eq!(rename_group(&p, "Main", " Home "), Ok("Home".into()));
        let now: Vec<_> = accounts::load(&p).unwrap().into_iter().map(|a| a.group.unwrap()).collect();
        assert_eq!(now, ["Home", "Home", "Team"]);
    }

    #[test]
    fn add_creates_the_folder_and_appends_atomically() {
        let f = Fx::new();
        f.seed_default();
        let a = add_account(&f.file(), &f.default_root(), "  Work Account ").unwrap();
        assert_eq!(
            (a.id.as_str(), a.name.as_str()),
            ("work-account", "Work Account")
        );
        assert_eq!(a.data_dir, f.t.path().join("Support/Claude-work-account"));
        assert!(a.data_dir.is_dir());
        let saved = accounts::load(&f.file()).unwrap();
        assert_eq!(saved.len(), 2);
        assert_eq!(saved[1], a);
        // The atomic write leaves no temp file behind.
        let names: Vec<_> = fs::read_dir(f.file().parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["accounts.json"]);
    }

    #[test]
    fn add_works_when_there_is_no_accounts_file_yet() {
        let f = Fx::new();
        let a = add_account(&f.file(), &f.default_root(), "First").unwrap();
        assert_eq!(accounts::load(&f.file()).unwrap(), [a]);
    }

    #[test]
    fn an_existing_folder_is_reused_and_its_files_are_untouched() {
        let f = Fx::new();
        f.seed_default();
        let dir = f.t.path().join("Support/Claude-work");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("config.json"), "keep me").unwrap();
        add_account(&f.file(), &f.default_root(), "Work").unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("config.json")).unwrap(),
            "keep me"
        );
    }

    #[test]
    fn a_duplicate_name_is_refused_and_nothing_is_written() {
        let f = Fx::new();
        f.seed_default();
        add_account(&f.file(), &f.default_root(), "Work").unwrap();
        let before = fs::read(f.file()).unwrap();
        let e = add_account(&f.file(), &f.default_root(), "WORK").unwrap_err();
        assert!(e.contains("already exists"), "{e}");
        assert_eq!(fs::read(f.file()).unwrap(), before);
        assert!(!f.t.path().join("Support/Claude-work-2").exists());
    }

    #[test]
    fn two_names_with_one_slug_get_distinct_ids_and_folders() {
        let f = Fx::new();
        f.seed_default();
        let a = add_account(&f.file(), &f.default_root(), "Work!").unwrap();
        let b = add_account(&f.file(), &f.default_root(), "Work?").unwrap();
        assert_eq!((a.id.as_str(), b.id.as_str()), ("work", "work-2"));
        assert_ne!(a.data_dir, b.data_dir);
    }

    #[test]
    fn remove_drops_the_entry_and_state_but_keeps_the_folder() {
        let f = Fx::new();
        f.seed_default();
        let a = add_account(&f.file(), &f.default_root(), "Work").unwrap();
        fs::write(a.data_dir.join("config.json"), "mine").unwrap();
        let paths = paths_in(f.t.path());
        let key = root_key(&a.data_dir);
        let mut st = State {
            resolved_roots: vec![key.clone(), "other".into()],
            ..State::default()
        };
        st.record_written(&[(key.clone(), "s1".into())], 10.0, 1e9);
        st.save(&paths.state_file()).unwrap();

        remove_account(&f.file(), &f.default_root(), "work", &paths, false, &NoProcs).unwrap();

        let ids: Vec<_> = accounts::load(&f.file())
            .unwrap()
            .into_iter()
            .map(|a| a.id)
            .collect();
        assert_eq!(ids, ["default"]);
        assert_eq!(
            fs::read_to_string(a.data_dir.join("config.json")).unwrap(),
            "mine"
        );
        let st = State::load(&paths.state_file());
        assert_eq!(st.resolved_roots, ["other"]);
        assert!(!st.written.contains_key(&key));
    }

    #[test]
    fn the_default_account_cannot_be_removed() {
        let f = Fx::new();
        f.seed_default();
        let before = fs::read(f.file()).unwrap();
        let e = remove_account(
            &f.file(),
            &f.default_root(),
            "default",
            &paths_in(f.t.path()),
            false,
            &NoProcs,
        )
        .unwrap_err();
        assert!(e.contains("default"), "{e}");
        assert_eq!(fs::read(f.file()).unwrap(), before);
    }

    #[test]
    fn an_unknown_id_is_an_error() {
        let f = Fx::new();
        f.seed_default();
        assert!(
            remove_account(&f.file(), &f.default_root(), "nope", &paths_in(f.t.path()), false, &NoProcs).is_err()
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_running_sync_blocks_the_removal_and_changes_nothing() {
        let f = Fx::new();
        f.seed_default();
        add_account(&f.file(), &f.default_root(), "Work").unwrap();
        let paths = paths_in(f.t.path());
        let _held = acquire(&[&paths.lock_file()], Duration::ZERO)
            .unwrap()
            .unwrap();
        let before = fs::read(f.file()).unwrap();
        let e = remove_account(&f.file(), &f.default_root(), "work", &paths, false, &NoProcs).unwrap_err();
        assert!(e.contains("sync is running"), "{e}");
        assert_eq!(fs::read(f.file()).unwrap(), before);
    }

    #[test]
    fn trash_is_refused_for_the_default_folder_and_folders_lydra_did_not_make() {
        let f = Fx::new();
        f.seed_default();
        let custom = f.t.path().join("elsewhere/MyClaude");
        fs::create_dir_all(&custom).unwrap();
        fs::write(custom.join("config.json"), "mine").unwrap();
        let mut list = accounts::load(&f.file()).unwrap();
        list.push(acct("work", "Work", &custom));
        accounts::save(&f.file(), &list).unwrap();
        let before = fs::read(f.file()).unwrap();
        let paths = paths_in(f.t.path());
        for id in ["default", "work"] {
            let e = remove_account(&f.file(), &f.default_root(), id, &paths, true, &NoProcs).unwrap_err();
            assert!(!e.is_empty());
        }
        assert_eq!(fs::read(f.file()).unwrap(), before);
        assert!(f.default_root().is_dir());
        assert_eq!(fs::read_to_string(custom.join("config.json")).unwrap(), "mine");
    }
}
