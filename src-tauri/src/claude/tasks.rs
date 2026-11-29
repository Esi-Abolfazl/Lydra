//! Scheduled tasks, read only. Claude keeps them in `scheduled-tasks.json` under each account folder of
//! `claude-code-sessions/` (Code) and `local-agent-mode-sessions/` (Cowork). Lydra never writes or copies them:
//! a copied task would fire in two accounts.
use serde::Serialize;
use std::path::Path;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    /// "code" or "cowork".
    pub kind: String,
    /// ISO text as Claude wrote it.
    pub last_run_at: Option<String>,
    /// One-off fire time, ms since the epoch.
    pub fire_at: Option<i64>,
    /// Cron text as is. Lydra does not compute the next run.
    pub cron: Option<String>,
    /// The file sits in an account folder other than `lastKnownAccountUuid`: Claude never runs it.
    pub stale: bool,
}

fn subdirs(d: &Path) -> Vec<std::path::PathBuf> {
    let mut v: Vec<_> = std::fs::read_dir(d)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    v.sort();
    v
}

fn parse(item: &serde_json::Value, kind: &str, stale: bool) -> Option<Task> {
    let id = item.get("id")?.as_str()?.to_string();
    let text = |k: &str| {
        item.get(k)?
            .as_str()
            .filter(|s| !s.is_empty())
            .map(String::from)
    };
    Some(Task {
        name: text("displayName").unwrap_or_else(|| id.clone()),
        id,
        enabled: item
            .get("enabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        kind: kind.into(),
        last_run_at: text("lastRunAt"),
        fire_at: item
            .get("fireAt")
            .and_then(|v| v.as_f64())
            .map(|f| f as i64),
        cron: text("cronExpression"),
        stale,
    })
}

/// Every task under one data root: the current account folder and the other account folders.
/// An account without `lastKnownAccountUuid` has none: "stale" is undefined until it signs in.
pub fn list(root: &Path) -> Vec<Task> {
    let Some(current) = std::fs::read(root.join("config.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("lastKnownAccountUuid")?.as_str().map(String::from))
        .filter(|s| !s.is_empty())
    else {
        return vec![];
    };
    let mut out = vec![];
    for (tree, kind) in [
        ("claude-code-sessions", "code"),
        ("local-agent-mode-sessions", "cowork"),
    ] {
        for acct in subdirs(&root.join(tree)) {
            let stale = acct
                .file_name()
                .is_none_or(|n| n.to_string_lossy() != current);
            for org in subdirs(&acct) {
                let Some(v) = std::fs::read(org.join("scheduled-tasks.json"))
                    .ok()
                    .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
                else {
                    continue;
                };
                let items = v.get("scheduledTasks").and_then(|l| l.as_array());
                out.extend(
                    items
                        .into_iter()
                        .flatten()
                        .filter_map(|i| parse(i, kind, stale)),
                );
            }
        }
    }
    out
}

fn join_names(n: &[&str]) -> String {
    match n {
        [] => String::new(),
        [one] => (*one).to_string(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// Plain-text warnings over all accounts: `(account name, its tasks)`.
/// - The same task id on in two or more accounts runs once per account.
/// - An enabled task in a stale folder never runs (a disabled one is only listed).
pub fn warnings(accounts: &[(&str, &[Task])]) -> Vec<String> {
    let mut out = vec![];
    let mut seen: Vec<(&str, &str, Vec<&str>)> = vec![];
    for (acct, tasks) in accounts {
        for t in tasks.iter().filter(|t| t.enabled) {
            if t.stale {
                let line = format!(
                    "Task {} is in an old account folder of {acct}. It never runs.",
                    t.name
                );
                if !out.contains(&line) {
                    out.push(line);
                }
            } else if let Some((_, _, who)) = seen.iter_mut().find(|(id, _, _)| *id == t.id) {
                if !who.contains(acct) {
                    who.push(acct);
                }
            } else {
                seen.push((&t.id, &t.name, vec![acct]));
            }
        }
    }
    for (_, name, who) in seen.iter().filter(|(_, _, w)| w.len() > 1) {
        out.push(format!(
            "Task {name} is on in {}. It runs twice.",
            join_names(who)
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::*;
    use crate::claude::Ctx;
    use serde_json::json;
    use std::fs;
    use std::path::PathBuf;

    const A: &str = "00000000-0000-0000-0000-00000000000a";
    const B: &str = "00000000-0000-0000-0000-00000000000b";

    fn task(id: &str, name: &str, enabled: bool) -> serde_json::Value {
        json!({"id": id, "displayName": name, "enabled": enabled, "cronExpression": "0 9 * * *",
               "lastRunAt": "2026-11-01T09:00:00.000Z", "filePath": "x", "cwd": "/x", "extra": [1]})
    }

    fn put(root: &Path, tree: &str, acct: &str, org: &str, tasks: serde_json::Value) -> PathBuf {
        let d = root.join(tree).join(acct).join(org);
        fs::create_dir_all(&d).unwrap();
        let f = d.join("scheduled-tasks.json");
        fs::write(
            &f,
            json!({"scheduledTasks": tasks, "recordedSkips": {}}).to_string(),
        )
        .unwrap();
        f
    }

    fn root(t: &Path, name: &str, acct: &str) -> PathBuf {
        let r = t.join(name);
        fs::create_dir_all(&r).unwrap();
        fs::write(
            r.join("config.json"),
            json!({"lastKnownAccountUuid": acct}).to_string(),
        )
        .unwrap();
        r
    }

    #[test]
    fn both_trees_parse_with_kind_and_fields() {
        let t = tmp();
        let r = root(t.path(), "r", A);
        put(
            &r,
            "claude-code-sessions",
            A,
            "org1",
            json!([task("t1", "Daily", true)]),
        );
        put(
            &r,
            "local-agent-mode-sessions",
            A,
            "org1short",
            json!([{"id": "t2", "displayName": "Once", "enabled": false, "fireAt": 1_800_000_000_000i64}]),
        );
        let got = list(&r);
        assert_eq!(got.len(), 2);
        let (c, w) = (&got[0], &got[1]);
        assert_eq!(
            (c.kind.as_str(), c.name.as_str(), c.enabled, c.stale),
            ("code", "Daily", true, false)
        );
        assert_eq!(c.cron.as_deref(), Some("0 9 * * *"));
        assert_eq!(c.last_run_at.as_deref(), Some("2026-11-01T09:00:00.000Z"));
        assert_eq!(
            (w.kind.as_str(), w.fire_at, w.cron.clone()),
            ("cowork", Some(1_800_000_000_000), None)
        );
    }

    #[test]
    fn bad_json_and_bad_items_are_skipped() {
        let t = tmp();
        let r = root(t.path(), "r", A);
        put(
            &r,
            "claude-code-sessions",
            A,
            "o1",
            json!([task("t1", "Ok", true)]),
        );
        let d2 = r.join("claude-code-sessions").join(A).join("o2");
        fs::create_dir_all(&d2).unwrap();
        fs::write(d2.join("scheduled-tasks.json"), "{ not json").unwrap();
        put(
            &r,
            "local-agent-mode-sessions",
            A,
            "o3",
            json!([{"displayName": "no id"}, 5, task("t3", "Fine", false)]),
        );
        let ids: Vec<_> = list(&r).into_iter().map(|x| x.id).collect();
        assert_eq!(ids, ["t1", "t3"]);
    }

    #[test]
    fn a_folder_of_another_account_is_stale() {
        let t = tmp();
        let r = root(t.path(), "r", A);
        put(
            &r,
            "claude-code-sessions",
            A,
            "o",
            json!([task("t1", "Live", true)]),
        );
        put(
            &r,
            "claude-code-sessions",
            B,
            "o",
            json!([task("t2", "Old", true)]),
        );
        let got = list(&r);
        let stale: Vec<_> = got.iter().map(|x| (x.id.as_str(), x.stale)).collect();
        assert_eq!(stale, [("t1", false), ("t2", true)]);
        let w = warnings(&[("Work", &got)]);
        assert_eq!(
            w,
            ["Task Old is in an old account folder of Work. It never runs."]
        );
    }

    #[test]
    fn a_disabled_task_in_a_stale_folder_gives_no_warning() {
        let t = tmp();
        let r = root(t.path(), "r", A);
        put(
            &r,
            "claude-code-sessions",
            B,
            "o",
            json!([task("t2", "Old", false)]),
        );
        let got = list(&r);
        assert!(got[0].stale);
        assert!(warnings(&[("Work", &got)]).is_empty());
    }

    #[test]
    fn one_task_id_enabled_in_two_accounts_warns_once() {
        let t = tmp();
        let (ra, rb) = (root(t.path(), "a", A), root(t.path(), "b", B));
        put(
            &ra,
            "claude-code-sessions",
            A,
            "o",
            json!([task("t1", "Daily", true)]),
        );
        put(
            &rb,
            "claude-code-sessions",
            B,
            "o",
            json!([task("t1", "Daily", true)]),
        );
        let (ta, tb) = (list(&ra), list(&rb));
        let w = warnings(&[("Home", &ta), ("Work", &tb)]);
        assert_eq!(w, ["Task Daily is on in Home and Work. It runs twice."]);
        // Off in one of them: no warning.
        put(
            &rb,
            "claude-code-sessions",
            B,
            "o",
            json!([task("t1", "Daily", false)]),
        );
        let tb = list(&rb);
        assert!(warnings(&[("Home", &ta), ("Work", &tb)]).is_empty());
    }

    #[test]
    fn an_account_without_a_uuid_has_no_tasks() {
        let t = tmp();
        let r = t.path().join("r");
        fs::create_dir_all(&r).unwrap();
        put(
            &r,
            "claude-code-sessions",
            A,
            "o",
            json!([task("t1", "X", true)]),
        );
        assert!(list(&r).is_empty());
    }

    #[test]
    fn a_sync_pass_leaves_task_grant_and_space_files_untouched() {
        let t = tmp();
        let (ra, a) = mk_root(t.path(), "A", "acctA");
        let (rb, b) = mk_root(t.path(), "B", "acctB");
        let mut files = vec![];
        for (r, acct) in [(&ra, "acctA"), (&rb, "acctB")] {
            files.push(put(
                r,
                "claude-code-sessions",
                acct,
                "org",
                json!([task("t1", "Daily", true)]),
            ));
            files.push(put(
                r,
                "local-agent-mode-sessions",
                acct,
                "org8",
                json!([task("t2", "Co", true)]),
            ));
            for p in [
                format!("scheduled-task-grants/{acct}/org/grant.json"),
                format!("spaces-present/{acct}/org8/marker"),
                format!("local-agent-mode-sessions/{acct}/org8/spaces.json"),
            ] {
                let f = r.join(p);
                fs::create_dir_all(f.parent().unwrap()).unwrap();
                fs::write(&f, format!("fake {acct}")).unwrap();
                files.push(f);
            }
        }
        rec(&a, "1", json!({"title": "x", "interruptedByQuitAt": 1}));
        rec(&b, "2", json!({}));
        let before: Vec<_> = files.iter().map(|f| fs::read(f).unwrap()).collect();
        let paths = paths_in(t.path());
        let ctx = Ctx::new(&paths, NOW, &quiet);
        let pairs = vec![pair("a", &ra, &a), pair("b", &rb, &b)];
        let c = crate::sync::sync_pairs(&pairs, &ctx).unwrap();
        assert_eq!(c.copied, 2, "records still sync");
        let after: Vec<_> = files.iter().map(|f| fs::read(f).unwrap()).collect();
        assert_eq!(before, after);
        for r in [&ra, &rb] {
            let n = fs::read_dir(r.join("scheduled-task-grants"))
                .unwrap()
                .count();
            assert_eq!(n, 1, "no grant folder was copied across");
        }
    }
}
