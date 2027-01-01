//! Add and remove accounts. The only writer of `accounts.json` stays `accounts::save` (atomic); this module decides
//! what to write. It never touches the contents of an existing data folder. It moves a folder Lydra created to the
//! Trash only when the owner chooses that on removal.
use super::accounts::{self, Account, AccountKind};
use super::process::{running_roots, ProcessSource};
use super::runctl::{acquire, State};
use super::scratch::{links_into, split_groups};
use super::{real_path, root_key, Counts, Ctx, SyncPaths};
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

/// Where Lydra creates account folders. `os` is `std::env::consts::OS`.
/// Windows: `<home>/.lydra`, because Windows sends what the packaged Claude writes under `AppData` to a private copy
/// that Lydra does not see. Elsewhere: next to Claude's own folder (macOS: `~/Library/Application Support`).
pub fn accounts_dir(os: &str, default_root: &Path, home: &Path) -> PathBuf {
    if os == "windows" {
        home.join(".lydra")
    } else {
        default_root.parent().unwrap_or(default_root).to_path_buf()
    }
}

/// `<accounts_dir>/Claude-<id>`.
pub fn data_dir_for(accounts_dir: &Path, id: &str) -> PathBuf {
    data_dir_for_kind(accounts_dir, AccountKind::Claude, id)
}

/// `<accounts_dir>/Claude-<id>`, `<accounts_dir>/Gemini-<id>`, or `<accounts_dir>/Antigravity-<id>`.
pub fn data_dir_for_kind(accounts_dir: &Path, kind: AccountKind, id: &str) -> PathBuf {
    let prefix = match kind {
        AccountKind::Claude => "Claude",
        AccountKind::Gemini => "Gemini",
        AccountKind::Antigravity => "Antigravity",
    };
    accounts_dir.join(format!("{prefix}-{id}"))
}

/// Windows: Lydra 0.7.0 stored folders that Claude does not use. Repoints an entry on one of Claude's default folders
/// to `default_root`, and one at the old `<roaming>/Claude-<id>` to `accounts_dir`. An entry whose folder holds a
/// profile (`config.json`) stays, and so does a folder Lydra did not choose. Returns true when it changed an entry.
pub fn repair_windows_dirs(
    accounts: &mut [Account],
    roaming: &Path,
    local: &Path,
    default_root: &Path,
    accounts_dir: &Path,
) -> bool {
    let claude_roots = crate::state::windows_claude_roots(roaming, local);
    let same = |a: &Path, b: &Path| real_path(a) == real_path(b);
    let mut changed = false;
    for a in accounts {
        if a.data_dir.join("config.json").is_file() {
            continue;
        }
        let to = if claude_roots.iter().any(|r| same(r, &a.data_dir)) {
            default_root.to_path_buf()
        } else if same(&a.data_dir, &data_dir_for(roaming, &a.id)) {
            let to = data_dir_for(accounts_dir, &a.id);
            // Without its new folder the entry stays; the next start tries again.
            if std::fs::create_dir_all(&to).is_err() {
                continue;
            }
            to
        } else {
            continue;
        };
        if !same(&to, &a.data_dir) {
            a.data_dir = to;
            changed = true;
        }
    }
    changed
}

/// A data folder Lydra created: exactly where `add_account` puts it. One rule for the status flag and the removal.
pub fn is_lydra_folder(a: &Account, accounts_dir: &Path, default_root: &Path) -> bool {
    real_path(&a.data_dir) == real_path(&data_dir_for_kind(accounts_dir, a.kind, &a.id))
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
    let none = crate::choices::word("/words/notSynced");
    if key == accounts::group_key(none) {
        return Err(format!("{none} means no group. Choose another name."));
    }
    let known = existing
        .iter()
        .filter_map(|a| a.group.as_deref())
        .find(|g| accounts::group_key(g) == key);
    Ok(Some(known.unwrap_or(s).to_string()))
}

/// Sets or clears an account's sync group and saves.
pub fn set_group(accounts_path: &Path, id: &str, group: Option<&str>) -> Result<Account, String> {
    set_groups(accounts_path, &[(id.to_string(), group.map(String::from))])?.pop().ok_or_else(|| "Nothing to move.".into())
}

/// Moves several accounts in one save, so no sync pass ever sees a half-done swap. One bad move writes nothing.
/// Returns the moved accounts.
pub fn set_groups(accounts_path: &Path, moves: &[(String, Option<String>)]) -> Result<Vec<Account>, String> {
    let mut list = accounts::load(accounts_path).map_err(|e| e.to_string())?;
    // The spellings of the groups as they were: one that is empty between two moves keeps its own.
    let before = list.clone();
    let mut moved = vec![];
    for (id, group) in moves {
        let at = list
            .iter()
            .position(|a| a.id == *id)
            .ok_or_else(|| format!("Unknown account {id:?}."))?;
        if !list[at].is_claude() && group.as_deref().is_some_and(|g| !g.trim().is_empty()) {
            return Err("Sync groups are for Claude accounts only.".into());
        }
        let known: Vec<Account> = before.iter().chain(&list).cloned().collect();
        list[at].group = validate_group(group.as_deref().unwrap_or(""), &known)?;
        moved.push(at);
    }
    accounts::save(accounts_path, &list).map_err(|e| e.to_string())?;
    Ok(moved.into_iter().map(|at| list[at].clone()).collect())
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

/// Saves the accounts in the order of `ids`. One that `ids` does not name (just added) goes last; an unknown id is ignored.
pub fn reorder(accounts_path: &Path, ids: &[String]) -> Result<(), String> {
    let mut list = accounts::load(accounts_path).map_err(|e| e.to_string())?;
    accounts::pin_colors(&mut list);
    list.sort_by_key(|a| ids.iter().position(|id| *id == a.id).unwrap_or(usize::MAX));
    accounts::save(accounts_path, &list).map_err(|e| e.to_string())
}

/// Appends a new Claude account and creates its data folder when missing. An existing folder is left as it is.
/// `folder`: Claude's default folder, for an account that takes it back. None: a folder of its own.
pub fn add_account(
    accounts_path: &Path,
    accounts_dir: &Path,
    name: &str,
    folder: Option<&Path>,
) -> Result<Account, String> {
    add_account_kind(accounts_path, accounts_dir, name, folder, AccountKind::Claude)
}

/// Appends a new Claude, Gemini CLI, or Antigravity account and creates its data folder when missing.
pub fn add_account_kind(
    accounts_path: &Path,
    accounts_dir: &Path,
    name: &str,
    folder: Option<&Path>,
    kind: AccountKind,
) -> Result<Account, String> {
    let mut list = accounts::load(accounts_path).map_err(|e| e.to_string())?;
    let name = validate_name(name, &list)?;
    let id = unique_id(&slug(&name), &list);
    let data_dir = match kind {
        AccountKind::Claude | AccountKind::Antigravity => {
            folder.map_or_else(|| data_dir_for_kind(accounts_dir, kind, &id), Path::to_path_buf)
        }
        AccountKind::Gemini => data_dir_for_kind(accounts_dir, kind, &id),
    };
    let account = Account {
        data_dir,
        id,
        name,
        group: None,
        color_slot: (0..).find(|n| list.iter().enumerate().all(|(i, a)| a.color_slot.unwrap_or(i) != *n)),
        kind,
    };
    list.push(account.clone());
    accounts::validate(&list).map_err(|e| e.to_string())?;
    // Only a missing folder is created; an existing one is used as it is.
    if !account.data_dir.exists() {
        std::fs::create_dir_all(&account.data_dir).map_err(|e| e.to_string())?;
    }
    if matches!(kind, AccountKind::Gemini | AccountKind::Antigravity) && folder.is_none() {
        let gdir = account.data_dir.join(".gemini");
        if !gdir.exists() {
            std::fs::create_dir_all(&gdir).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&gdir, std::fs::Permissions::from_mode(0o700));
            }
        }
    }
    accounts::save(accounts_path, &list).map_err(|e| e.to_string())?;
    Ok(account)
}

/// Removes the `accounts.json` entry and Lydra's state for it. The data folder and Claude's files stay,
/// unless `trash_folder` is set: then a folder Lydra created, with no Claude running on it, moves to the Trash
/// (never deleted for good).
pub fn remove_account(
    accounts_path: &Path,
    default_root: &Path,
    accounts_dir: &Path,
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
    if trash_folder {
        let dir = &list[at].data_dir;
        if !is_lydra_folder(&list[at], accounts_dir, default_root) {
            return Err("Lydra did not create this folder, so it will not move it to the Trash.".into());
        }
        // Any detection error counts as running (Claude desktop windows only).
        if list[at].is_claude() && !running_roots(procs, std::slice::from_ref(dir), default_root).is_empty() {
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
    accounts::pin_colors(&mut list);
    let removed = list.remove(at);
    let mut st = State::load(&paths.state_file());
    if !st.removed.contains(&removed.data_dir) {
        st.removed.push(removed.data_dir.clone());
    }
    if trash_folder {
        // The others, removed ones too, get their own copy of what they share with this folder first.
        let roots: Vec<PathBuf> = list.iter().map(|a| a.data_dir.clone()).chain(st.removed.iter().cloned()).collect();
        let probe = || running_roots(procs, &roots, default_root);
        let mut ctx = Ctx::new(paths, 0.0, &|_| {});
        ctx.probe = Some(&probe);
        split_groups(&list, &st.removed, &ctx, &mut Counts::default());
        if links_into(&list, &st.removed, &removed.data_dir, &paths.claude_projects) {
            return Err("Another account still uses files in this folder. Quit all Claude windows, then try again.".into());
        }
    }
    let key = root_key(&removed.data_dir);
    st.resolved_roots.retain(|r| *r != key);
    st.written.remove(&key);
    // Back in a group later, it joins as a new account.
    st.folders.remove(&key);
    // Before the list: a removal that fails here can be tried again, and a listed account in `removed` changes nothing.
    st.save(&paths.state_file()).map_err(|e| e.to_string())?;
    accounts::save(accounts_path, &list).map_err(|e| e.to_string())?;
    if removed.is_antigravity() {
        super::antigravity::remove_cache(&paths.state_dir, &removed.id);
    }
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
            color_slot: None,
            kind: AccountKind::Claude,
        }
    }

    #[test]
    fn add_antigravity_account_supports_default_and_isolated_folders() {
        let f = Fx::new();
        f.seed_default();
        let home = f.t.path().join("home");
        std::fs::create_dir_all(&home).unwrap();
        let def = add_account_kind(&f.file(), &f.accounts_dir(), "Antigravity Main", Some(&home), AccountKind::Antigravity).unwrap();
        assert_eq!(def.kind, AccountKind::Antigravity);
        assert_eq!(def.data_dir, home);
        assert!(!is_lydra_folder(&def, &f.accounts_dir(), &f.default_root()));
        let iso = add_account_kind(&f.file(), &f.accounts_dir(), "Antigravity Work", None, AccountKind::Antigravity).unwrap();
        assert_eq!(iso.data_dir, f.t.path().join("Support/Antigravity-antigravity-work"));
        assert!(iso.data_dir.join(".gemini").is_dir());
        assert!(is_lydra_folder(&iso, &f.accounts_dir(), &f.default_root()));
        assert!(set_group(&f.file(), &iso.id, Some("Main")).is_err());
    }

    #[test]
    fn add_gemini_account_creates_isolated_gemini_home_and_rejects_sync_group() {
        let f = Fx::new();
        f.seed_default();
        let g = add_account_kind(&f.file(), &f.accounts_dir(), "Gemini Work", None, AccountKind::Gemini).unwrap();
        assert_eq!(g.kind, AccountKind::Gemini);
        assert_eq!(g.data_dir, f.t.path().join("Support/Gemini-gemini-work"));
        assert!(g.data_dir.join(".gemini").is_dir());
        assert!(is_lydra_folder(&g, &f.accounts_dir(), &f.default_root()));
        assert!(set_group(&f.file(), &g.id, Some("Main")).is_err());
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
        fn accounts_dir(&self) -> PathBuf {
            accounts_dir("macos", &self.default_root(), self.t.path())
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
        let got = data_dir_for(&f.accounts_dir(), "work");
        assert_eq!(got, f.t.path().join("Support").join("Claude-work"));
    }

    #[test]
    fn windows_accounts_live_outside_appdata() {
        let (root, home) = (Path::new("/data/Claude"), Path::new("/home/u"));
        assert_eq!(accounts_dir("windows", root, home), home.join(".lydra"));
        assert_eq!(accounts_dir("macos", root, home), Path::new("/data"));
        assert_eq!(accounts_dir("linux", root, home), Path::new("/data"));
    }

    #[test]
    fn repair_moves_only_entries_without_a_profile() {
        let t = tmp();
        let at = |rel: &str| t.path().join(rel);
        let (roaming, local, dir) = (at("Roaming"), at("Local"), at("home/.lydra"));
        let roots = crate::state::windows_claude_roots(&roaming, &local);
        let work = roaming.join("Claude-work");
        // (id, its folder, has a profile, expected folder)
        for (id, from, profile, want) in [
            ("default", &roots[2], false, &roots[0]),
            ("default", &roots[2], true, &roots[2]),
            ("default", &roots[1], false, &roots[0]),
            ("work", &work, false, &dir.join("Claude-work")),
            ("work", &work, true, &work),
            ("own", &at("elsewhere"), false, &at("elsewhere")),
        ] {
            let _ = fs::remove_dir_all(from);
            fs::create_dir_all(from).unwrap();
            if profile {
                fs::write(from.join("config.json"), "{}").unwrap();
            }
            let mut list = [acct(id, id, from)];
            let changed = repair_windows_dirs(&mut list, &roaming, &local, &roots[0], &dir);
            assert_eq!((changed, &list[0].data_dir), (from != want, want), "{id} {from:?}");
            assert!(!repair_windows_dirs(&mut list, &roaming, &local, &roots[0], &dir));
        }
        assert!(dir.join("Claude-work").is_dir());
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
        assert!(validate_group(" not SYNCED ", &g).is_err());
        // Several moves are one save: a swap lands whole, and one bad move writes nothing.
        let t = tmp();
        let p = t.path().join("accounts.json");
        let in_group = |id: &str, g: &str| Account { group: Some(g.into()), ..acct(id, id, &t.path().join(id)) };
        accounts::save(&p, &[in_group("a", "Work"), in_group("b", "Home")]).unwrap();
        let to = |id: &str, g: &str| (id.to_string(), Some(g.to_string()));
        assert!(set_groups(&p, &[to("a", "Home"), to("gone", "Work")]).is_err());
        assert_eq!(accounts::load(&p).unwrap()[0].group.as_deref(), Some("Work"));
        set_groups(&p, &[to("a", "home"), to("b", "work")]).unwrap();
        let got: Vec<_> = accounts::load(&p).unwrap().into_iter().filter_map(|a| a.group).collect();
        assert_eq!(got, ["Home", "Work"]);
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
        let a = add_account(&f.file(), &f.accounts_dir(), "  Work Account ", None).unwrap();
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
        let a = add_account(&f.file(), &f.accounts_dir(), "First", None).unwrap();
        assert_eq!(accounts::load(&f.file()).unwrap(), [a]);
    }

    #[test]
    fn an_existing_folder_is_reused_and_its_files_are_untouched() {
        let f = Fx::new();
        f.seed_default();
        let dir = f.t.path().join("Support/Claude-work");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("config.json"), "keep me").unwrap();
        add_account(&f.file(), &f.accounts_dir(), "Work", None).unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("config.json")).unwrap(),
            "keep me"
        );
    }

    #[test]
    fn a_duplicate_name_is_refused_and_nothing_is_written() {
        let f = Fx::new();
        f.seed_default();
        add_account(&f.file(), &f.accounts_dir(), "Work", None).unwrap();
        let before = fs::read(f.file()).unwrap();
        let e = add_account(&f.file(), &f.accounts_dir(), "WORK", None).unwrap_err();
        assert!(e.contains("already exists"), "{e}");
        assert_eq!(fs::read(f.file()).unwrap(), before);
        assert!(!f.t.path().join("Support/Claude-work-2").exists());
    }

    #[test]
    fn two_names_with_one_slug_get_distinct_ids_and_folders() {
        let f = Fx::new();
        f.seed_default();
        let a = add_account(&f.file(), &f.accounts_dir(), "Work!", None).unwrap();
        let b = add_account(&f.file(), &f.accounts_dir(), "Work?", None).unwrap();
        assert_eq!((a.id.as_str(), b.id.as_str()), ("work", "work-2"));
        assert_ne!(a.data_dir, b.data_dir);
    }

    #[test]
    fn remove_drops_the_entry_and_state_but_keeps_the_folder() {
        let f = Fx::new();
        f.seed_default();
        let a = add_account(&f.file(), &f.accounts_dir(), "Work", None).unwrap();
        fs::write(a.data_dir.join("config.json"), "mine").unwrap();
        let paths = paths_in(f.t.path());
        let key = root_key(&a.data_dir);
        let mut st = State {
            resolved_roots: vec![key.clone(), "other".into()],
            ..State::default()
        };
        st.record_written(&[(key.clone(), "s1".into())], 10.0, 1e9);
        st.save(&paths.state_file()).unwrap();

        remove_account(&f.file(), &f.default_root(), &f.accounts_dir(), "work", &paths, false, &NoProcs).unwrap();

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
    fn the_default_account_can_go_and_come_back_and_the_order_is_kept() {
        let f = Fx::new();
        f.seed_default();
        fs::write(f.default_root().join("config.json"), "mine").unwrap();
        let paths = paths_in(f.t.path());
        let remove = |id: &str| remove_account(&f.file(), &f.default_root(), &f.accounts_dir(), id, &paths, false, &NoProcs).unwrap();
        let list = || accounts::load(&f.file()).unwrap().into_iter().map(|a| (a.id, a.color_slot)).collect::<Vec<_>>();
        let at = |id: &str, slot| (id.to_string(), Some(slot));
        add_account(&f.file(), &f.accounts_dir(), "Work", None).unwrap();
        // The list was read before Work was added, and names an account that is gone.
        reorder(&f.file(), &["gone".into(), "default".into()]).unwrap();
        assert_eq!(list(), [at("default", 0), at("work", 1)]);
        reorder(&f.file(), &["work".into(), "default".into()]).unwrap();
        assert_eq!(list(), [at("work", 1), at("default", 0)], "each keeps its color");
        remove("default");
        assert_eq!(list(), [at("work", 1)]);
        let back = add_account(&f.file(), &f.accounts_dir(), "Personal", Some(&f.default_root())).unwrap();
        assert_eq!((&back.data_dir, back.color_slot), (&f.default_root(), Some(0)));
        assert!(add_account(&f.file(), &f.accounts_dir(), "Again", Some(&f.default_root())).is_err());
        remove("work");
        remove("personal");
        assert_eq!(list(), []);
        assert_eq!(fs::read_to_string(f.default_root().join("config.json")).unwrap(), "mine");
    }

    #[test]
    fn an_unknown_id_is_an_error() {
        let f = Fx::new();
        f.seed_default();
        assert!(
            remove_account(&f.file(), &f.default_root(), &f.accounts_dir(), "nope", &paths_in(f.t.path()), false, &NoProcs).is_err()
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_running_sync_blocks_the_removal_and_changes_nothing() {
        let f = Fx::new();
        f.seed_default();
        add_account(&f.file(), &f.accounts_dir(), "Work", None).unwrap();
        let paths = paths_in(f.t.path());
        let _held = acquire(&[&paths.lock_file()], Duration::ZERO)
            .unwrap()
            .unwrap();
        let before = fs::read(f.file()).unwrap();
        let e = remove_account(&f.file(), &f.default_root(), &f.accounts_dir(), "work", &paths, false, &NoProcs).unwrap_err();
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
            let e = remove_account(&f.file(), &f.default_root(), &f.accounts_dir(), id, &paths, true, &NoProcs).unwrap_err();
            assert!(!e.is_empty());
        }
        assert_eq!(fs::read(f.file()).unwrap(), before);
        assert!(f.default_root().is_dir());
        assert_eq!(fs::read_to_string(custom.join("config.json")).unwrap(), "mine");
    }
}
