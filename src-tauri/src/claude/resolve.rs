//! Picks the active session folder of one root.
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

#[derive(Debug, PartialEq)]
pub enum Resolution {
    /// `<root>/claude-code-sessions/<acct>/<org>` holding the newest record.
    Folder(PathBuf),
    /// Not usable yet (new account, no sessions). The rest of the sync carries on.
    Skipped(String),
    /// The layout changed: the whole sync pauses.
    Paused(String),
}

fn newest(d: &Path) -> std::time::SystemTime {
    std::fs::read_dir(d)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            let n = e.file_name().to_string_lossy().into_owned();
            n.starts_with("local_") && n.ends_with(".json")
        })
        .filter_map(|e| e.metadata().ok()?.modified().ok())
        .max()
        .unwrap_or(std::time::UNIX_EPOCH)
}

/// `resolved`: `root_key`s of roots that resolved on an earlier run. Only such a root, or one whose
/// `claude-code-sessions/` exists without its account folder, pauses the sync.
pub fn resolve(root: &Path, resolved: &BTreeSet<String>) -> Resolution {
    let cfg = root.join("config.json");
    if !root.is_dir() || !cfg.is_file() {
        return Resolution::Skipped(format!(
            "skip {}: no data folder or config.json",
            root.display()
        ));
    }
    let acct = std::fs::read(&cfg)
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("lastKnownAccountUuid")?.as_str().map(String::from))
        .filter(|s| !s.is_empty());
    let sessions = root.join("claude-code-sessions");
    let base = acct.as_ref().map(|a| sessions.join(a));
    match base.filter(|b| b.is_dir()) {
        None => {
            if resolved.contains(&super::root_key(root)) || (acct.is_some() && sessions.is_dir()) {
                Resolution::Paused(format!("layout changed under {}", root.display()))
            } else {
                Resolution::Skipped(format!(
                    "skip {}: not resolved yet (new account)",
                    root.display()
                ))
            }
        }
        Some(base) => {
            let mut orgs: Vec<PathBuf> = std::fs::read_dir(&base)
                .into_iter()
                .flatten()
                .flatten()
                .filter(|e| e.path().is_dir())
                .map(|e| e.path())
                .collect();
            orgs.sort();
            let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
            for o in orgs {
                let n = newest(&o);
                if best.as_ref().is_none_or(|(b, _)| n > *b) {
                    best = Some((n, o));
                }
            }
            match best {
                Some((_, f)) => Resolution::Folder(f),
                None => Resolution::Skipped(format!("skip {}: no session folder", root.display())),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::*;
    use serde_json::json;
    use std::fs;

    fn none() -> BTreeSet<String> {
        BTreeSet::new()
    }

    #[test]
    fn picks_the_org_folder_with_the_newest_record() {
        let t = tmp();
        let (root, org) = mk_root(t.path(), "A", "acct");
        let org2 = org.parent().unwrap().join("org2");
        fs::create_dir(&org2).unwrap();
        set_mtime(&rec(&org, "1", json!({})), NOW - 100.0);
        set_mtime(&rec(&org2, "2", json!({})), NOW);
        assert_eq!(resolve(&root, &none()), Resolution::Folder(org2));
        set_mtime(&org.join("local_1.json"), NOW + 50.0);
        assert_eq!(resolve(&root, &none()), Resolution::Folder(org));
    }

    #[test]
    fn missing_folder_or_config_is_skipped() {
        let t = tmp();
        assert!(matches!(
            resolve(&t.path().join("none"), &none()),
            Resolution::Skipped(_)
        ));
        fs::create_dir(t.path().join("X")).unwrap();
        assert!(matches!(
            resolve(&t.path().join("X"), &none()),
            Resolution::Skipped(_)
        ));
    }

    // py: resolve: new account without uuid is skipped
    #[test]
    fn new_account_without_uuid_is_skipped() {
        let t = tmp();
        let r = t.path().join("NEW");
        fs::create_dir(&r).unwrap();
        fs::write(r.join("config.json"), "{}").unwrap();
        assert!(matches!(resolve(&r, &none()), Resolution::Skipped(_)));
    }

    // py: resolve: new account without claude-code-sessions is skipped
    #[test]
    fn new_account_without_sessions_folder_is_skipped() {
        let t = tmp();
        let r = t.path().join("NEW");
        fs::create_dir(&r).unwrap();
        fs::write(r.join("config.json"), r#"{"lastKnownAccountUuid":"u"}"#).unwrap();
        assert!(matches!(resolve(&r, &none()), Resolution::Skipped(_)));
    }

    // py: resolve: claude-code-sessions without the account folder pauses
    #[test]
    fn sessions_folder_without_the_account_folder_pauses() {
        let t = tmp();
        let r = t.path().join("NEW");
        fs::create_dir_all(r.join("claude-code-sessions")).unwrap();
        fs::write(r.join("config.json"), r#"{"lastKnownAccountUuid":"u"}"#).unwrap();
        assert!(matches!(resolve(&r, &none()), Resolution::Paused(_)));
    }

    // py: resolve: a root that resolved before and now fails pauses
    #[test]
    fn a_root_that_resolved_before_and_now_fails_pauses() {
        let t = tmp();
        let r = t.path().join("NEW");
        fs::create_dir(&r).unwrap();
        fs::write(r.join("config.json"), r#"{"lastKnownAccountUuid":"u"}"#).unwrap();
        let seen: BTreeSet<String> = [crate::claude::root_key(&r)].into();
        assert!(matches!(resolve(&r, &seen), Resolution::Paused(_)));
    }

    #[test]
    fn account_folder_without_org_is_skipped() {
        let t = tmp();
        let r = t.path().join("A");
        fs::create_dir_all(r.join("claude-code-sessions/acct")).unwrap();
        fs::write(r.join("config.json"), r#"{"lastKnownAccountUuid":"acct"}"#).unwrap();
        assert!(matches!(resolve(&r, &none()), Resolution::Skipped(_)));
    }
}
