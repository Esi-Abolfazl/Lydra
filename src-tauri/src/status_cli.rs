//! The logic behind `lydra-status`: the same statuses the window gets, printed for scripts.
//! Read-only by design: it takes no sync lock and writes no file. No tokens, no network.
use crate::claude::accounts;
use crate::claude::limits::LimitRow;
use crate::claude::manage::accounts_dir;
use crate::claude::process::ProcessSource;
use crate::claude::runctl::State;
use crate::claude::status::{self, AccountStatus, StatusInput};
use crate::state;
use std::path::PathBuf;

/// Must equal `identifier` in `tauri.conf.json` (a test checks it): the app's folder name under the config dir.
pub const IDENTIFIER: &str = "io.github.esi-abolfazl.lydra";

/// Where the app keeps what the status reads.
#[derive(Debug, PartialEq)]
pub struct Dirs {
    pub accounts_file: PathBuf,
    pub state_file: PathBuf,
    /// `$CLAUDE_CONFIG_DIR` or `~/.claude`.
    pub claude_config: PathBuf,
    pub home: PathBuf,
    pub default_root: PathBuf,
    pub accounts_dir: PathBuf,
}

/// Mirrors the paths Tauri's resolver gives the app (`app_config_dir`, `app_data_dir`, `data_dir`, `config_dir`).
/// `os` is `std::env::consts::OS`; `get` reads an environment variable.
pub fn dirs(os: &str, get: &dyn Fn(&str) -> Option<String>) -> Option<Dirs> {
    let var = |k: &str| get(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let (home, config_base, data_base, local_base) = match os {
        "windows" => {
            let roaming = var("APPDATA")?;
            (var("USERPROFILE")?, roaming.clone(), roaming, var("LOCALAPPDATA")?)
        }
        "macos" => {
            let home = var("HOME")?;
            let support = home.join("Library/Application Support");
            (home, support.clone(), support.clone(), support)
        }
        _ => {
            let home = var("HOME")?;
            let config = var("XDG_CONFIG_HOME").unwrap_or_else(|| home.join(".config"));
            let data = var("XDG_DATA_HOME").unwrap_or_else(|| home.join(".local/share"));
            (home, config, data.clone(), data)
        }
    };
    let claude_config =
        crate::claude::limits::config_dir(get("CLAUDE_CONFIG_DIR").as_deref(), &home);
    let default_root = state::default_claude_root(&data_base, &config_base, &local_base);
    Some(Dirs {
        accounts_file: config_base.join(IDENTIFIER).join("accounts.json"),
        state_file: data_base.join(IDENTIFIER).join("state.json"),
        claude_config,
        accounts_dir: accounts_dir(os, &default_root, &home),
        home,
        default_root,
    })
}

fn pct(rows: &[LimitRow], kind: &str) -> String {
    rows.iter()
        .find(|r| r.kind == kind)
        .map_or("-".into(), |r| format!("{}%", r.pct))
}

/// "3d 4h", "2h 5m", "9m".
fn left(ms: i64) -> String {
    let m = ms.max(0) / 60_000;
    match (m / 1440, m / 60 % 24, m % 60) {
        (0, 0, m) => format!("{m}m"),
        (0, h, m) => format!("{h}h {m}m"),
        (d, h, _) => format!("{d}d {h}h"),
    }
}

/// One line per account: label, plan, 5-hour, 7-day, 7-day reset, and "use next" on the chosen one.
pub fn table(accounts: &[AccountStatus]) -> String {
    let lines: Vec<[String; 6]> = accounts
        .iter()
        .map(|a| {
            let week_reset = a
                .limits
                .iter()
                .find(|r| r.kind == "seven_day")
                .and_then(|r| r.left_ms);
            [
                if a.label.is_empty() {
                    &a.name
                } else {
                    &a.label
                }
                .clone(),
                a.plan.clone().unwrap_or_else(|| "-".into()),
                format!("5h {}", pct(&a.limits, "five_hour")),
                format!("7d {}", pct(&a.limits, "seven_day")),
                format!("resets {}", week_reset.map_or("-".into(), left)),
                if a.use_next { "use next" } else { "" }.into(),
            ]
        })
        .collect();
    let width = |c: usize| {
        lines
            .iter()
            .map(|l| l[c].chars().count())
            .max()
            .unwrap_or(0)
    };
    let w: Vec<usize> = (0..5).map(width).collect();
    lines
        .iter()
        .map(|l| {
            let cells: Vec<String> = (0..5).map(|c| format!("{:<1$}", l[c], w[c])).collect();
            format!("{}  {}", cells.join("  "), l[5])
                .trim_end()
                .to_string()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// What the binary prints and returns: (stdout, stderr, exit code).
pub fn run(json: bool, d: &Dirs, now_ms: i64, procs: &dyn ProcessSource) -> (String, String, i32) {
    if !d.accounts_file.exists() {
        let msg = format!("accounts file not found: {}", d.accounts_file.display());
        return (String::new(), msg, 1);
    }
    let accts = match accounts::load(&d.accounts_file) {
        Ok(a) => a,
        Err(e) => return (String::new(), format!("accounts file invalid: {e}"), 1),
    };
    let st = State::load(&d.state_file);
    let state_dir = d.state_file.parent().unwrap_or_else(|| std::path::Path::new("."));
    let rows = status::build(
        &StatusInput {
            accounts: &accts,
            config_dir: &d.claude_config,
            state_dir,
            home: &d.home,
            default_root: &d.default_root,
            accounts_dir: &d.accounts_dir,
            now_ms,
            state: &st,
        },
        procs,
    );
    let out = if json {
        let warnings = status::task_warnings(&rows);
        serde_json::to_string_pretty(
            &serde_json::json!({"accounts": rows, "taskWarnings": warnings}),
        )
        .unwrap_or_default()
    } else if rows.is_empty() {
        "No accounts.".into()
    } else {
        table(&rows)
    };
    (out, String::new(), 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::frames::Side;
    use crate::claude::process::ProcInfo;
    use crate::claude::status::Source;
    use serde_json::json;
    use std::fs;

    const NOW: i64 = 1_792_152_000_000;

    struct NoProcs;
    impl ProcessSource for NoProcs {
        fn list(&self) -> Result<Vec<ProcInfo>, String> {
            Ok(vec![])
        }
    }

    fn row(kind: &str, pct: i64, left_ms: Option<i64>) -> LimitRow {
        LimitRow {
            kind: kind.into(),
            label: kind.into(),
            pct,
            resets_at: None,
            left_ms,
            mark: None,
            full_in_ms: None,
            alert: None,
            of_weekly: None,
        }
    }

    fn acct(label: &str, plan: Option<&str>, rows: Vec<LimitRow>, use_next: bool) -> AccountStatus {
        AccountStatus {
            group: None,
            id: label.into(),
            name: format!("{label} name"),
            kind: accounts::AccountKind::Claude,
            label: label.into(),
            color: "#2563eb".into(),
            solid: "#1e4fbc".into(),
            side: Side::Right,
            resolved: true,
            plan: plan.map(String::from),
            new_count: 0,
            at: Some(1),
            state: "ok".into(),
            source: Source::UsageBand,
            is_default: false,
            can_trash_folder: false,
            limits: rows,
            split: None,
            use_next,
            running: false,
            other_running: false,
            tasks: vec![],
            same_login: None,
            data_dir: None,
            email: None,
            session_count: None,
        }
    }

    #[test]
    fn the_table_has_one_aligned_line_per_account() {
        let a = acct(
            "WORK",
            Some("Max"),
            vec![
                row("five_hour", 22, None),
                row("seven_day", 41, Some(3 * 86_400_000 + 4 * 3_600_000)),
            ],
            true,
        );
        let b = acct("HOME", None, vec![], false);
        let t = table(&[a, b]);
        assert_eq!(
            t,
            "WORK  Max  5h 22%  7d 41%  resets 3d 4h  use next\nHOME  -    5h -    7d -    resets -"
        );
    }

    #[test]
    fn an_account_with_no_label_shows_its_name() {
        let mut a = acct("", None, vec![], false);
        a.name = "Home".into();
        assert!(table(&[a]).starts_with("Home"));
    }

    #[test]
    fn durations_use_days_hours_and_minutes() {
        assert_eq!(left(9 * 60_000), "9m");
        assert_eq!(left(125 * 60_000), "2h 5m");
        assert_eq!(left(-5), "0m");
    }

    #[test]
    fn the_json_is_the_window_status_with_use_next() {
        let a = acct("WORK", Some("Max"), vec![row("five_hour", 1, None)], true);
        let v = serde_json::to_value([a]).unwrap();
        assert_eq!(v[0]["useNext"], true);
        assert_eq!(v[0]["label"], "WORK");
        assert_eq!(v[0]["newCount"], 0);
        assert_eq!(v[0]["limits"][0]["kind"], "five_hour");
    }

    #[test]
    fn the_identifier_matches_tauri_conf() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["identifier"], IDENTIFIER);
    }

    #[cfg(unix)]
    #[test]
    fn dirs_follow_each_os_layout() {
        let env = |k: &str| match k {
            "HOME" => Some("/h".to_string()),
            _ => None,
        };
        let m = dirs("macos", &env).unwrap();
        assert_eq!(
            m.accounts_file,
            PathBuf::from(
                "/h/Library/Application Support/io.github.esi-abolfazl.lydra/accounts.json"
            )
        );
        assert_eq!(
            m.default_root,
            PathBuf::from("/h/Library/Application Support/Claude")
        );
        assert_eq!(m.claude_config, PathBuf::from("/h/.claude"));
        let l = dirs("linux", &env).unwrap();
        assert_eq!(
            l.state_file,
            PathBuf::from("/h/.local/share/io.github.esi-abolfazl.lydra/state.json")
        );
        assert_eq!(dirs("macos", &|_: &str| None), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_missing_or_invalid_accounts_file_exits_1_with_a_message() {
        let t = tempfile::tempdir().unwrap();
        let mut d = Dirs {
            accounts_file: t.path().join("accounts.json"),
            state_file: t.path().join("state.json"),
            claude_config: t.path().join("cfg"),
            home: t.path().join("home"),
            default_root: t.path().join("default"),
            accounts_dir: t.path().to_path_buf(),
        };
        let (out, err, code) = run(false, &d, NOW, &NoProcs);
        assert_eq!((out.as_str(), code), ("", 1));
        assert!(err.contains("not found"));
        fs::write(&d.accounts_file, "{nope").unwrap();
        let (_, err, code) = run(true, &d, NOW, &NoProcs);
        assert_eq!(code, 1);
        assert!(err.contains("invalid"));
        d.accounts_file = t.path().join("x.json");
        assert!(!d.accounts_file.exists());
    }

    #[cfg(unix)]
    #[test]
    fn run_reads_a_temp_config_dir_and_writes_nothing() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path();
        let mut accts = vec![];
        for (id, u, five, week) in [("a", "u-a", 60, 60), ("b", "u-b", 10, 20)] {
            let root = p.join("roots").join(id);
            fs::create_dir_all(&root).unwrap();
            fs::write(
                root.join("config.json"),
                json!({"lastKnownAccountUuid": u}).to_string(),
            )
            .unwrap();
            let lp = crate::claude::limits::limits_path(&p.join("cfg"), u);
            fs::create_dir_all(lp.parent().unwrap()).unwrap();
            fs::write(
                lp,
                json!({"at": NOW - 1000, "plan": "Max", "limits": [
                    {"kind": "five_hour", "percentUsed": five, "resetsAt": "2099-01-01T00:00:00Z"},
                    {"kind": "seven_day", "percentUsed": week, "resetsAt": "2099-01-01T00:00:00Z"}
                ]})
                .to_string(),
            )
            .unwrap();
            accts.push(accounts::Account {
                id: id.into(),
                name: id.to_uppercase(),
                data_dir: root,
                group: None,
                color_slot: None,
                kind: accounts::AccountKind::Claude,
            });
        }
        let d = Dirs {
            accounts_file: p.join("app/accounts.json"),
            state_file: p.join("app/state.json"),
            claude_config: p.join("cfg"),
            home: p.join("home"),
            default_root: p.join("default"),
            accounts_dir: p.to_path_buf(),
        };
        accounts::save(&d.accounts_file, &accts).unwrap();
        let snapshot = |dir: &std::path::Path| {
            let mut v: Vec<_> = walk(dir);
            v.sort();
            v
        };
        let before = snapshot(p);

        let (out, err, code) = run(false, &d, NOW, &NoProcs);
        assert_eq!((code, err.as_str()), (0, ""));
        let lines: Vec<&str> = out.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].starts_with("A ") && !lines[0].contains("use next"));
        assert!(lines[1].starts_with("B ") && lines[1].ends_with("use next"));
        assert!(lines[1].contains("5h 10%") && lines[1].contains("7d 20%"));

        let (json_out, _, code) = run(true, &d, NOW, &NoProcs);
        let v: serde_json::Value = serde_json::from_str(&json_out).unwrap();
        assert_eq!(code, 0);
        assert_eq!(
            (
                v["accounts"][0]["useNext"].clone(),
                v["accounts"][1]["useNext"].clone()
            ),
            (false.into(), true.into())
        );
        assert_eq!(v["taskWarnings"], serde_json::json!([]));

        assert_eq!(snapshot(p), before);
    }

    #[cfg(unix)]
    fn walk(dir: &std::path::Path) -> Vec<(PathBuf, u64)> {
        let mut out = vec![];
        for e in fs::read_dir(dir).unwrap() {
            let e = e.unwrap();
            let md = e.metadata().unwrap();
            if md.is_dir() {
                out.extend(walk(&e.path()));
            } else {
                out.push((e.path(), md.len()));
            }
        }
        out
    }
}
