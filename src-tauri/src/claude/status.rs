//! What the window and the tray show for each account: frame, plan, limits, new-session count.
//! Local files only (no tokens, no network). Reading never writes: a missing frame is drawn from defaults.
use super::accounts::{self, Account};
use super::frames::{self, Side, PALETTE};
use super::limits::{self, LimitRow, Split, State as LimitState};
use super::pending::pending_for;
use super::process::{main_procs, ProcessSource};
use super::real_path;
use super::runctl::State;
use super::tasks::{self, Task};
use super::usage_history;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Where the numbers came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Source {
    UsageBand,
    History,
    None,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    pub id: String,
    pub name: String,
    pub group: Option<String>,
    pub label: String,
    pub color: String,
    /// The label strip's shade.
    pub solid: String,
    pub side: Side,
    /// False while `config.json` has no `lastKnownAccountUuid`.
    pub resolved: bool,
    pub plan: Option<String>,
    pub new_count: u32,
    /// When the reading was taken (ms since the epoch).
    pub at: Option<i64>,
    /// "ok", "no_data" or "unreadable".
    pub state: String,
    pub source: Source,
    /// False for the default account (the one that runs without `--user-data-dir`): it cannot be removed.
    pub removable: bool,
    /// A folder Lydra created (see `manage::is_lydra_folder`): Remove may offer to move it to the Trash.
    pub can_trash_folder: bool,
    pub limits: Vec<LimitRow>,
    pub split: Option<Split>,
    /// The one account to use next (see `next::pick`); at most one account has it.
    pub use_next: bool,
    /// A main Claude process runs on this root. A detection error counts as running (fail closed).
    pub running: bool,
    /// Scheduled tasks under this root (read only).
    pub tasks: Vec<Task>,
}

pub struct StatusInput<'a> {
    pub accounts: &'a [Account],
    /// `$CLAUDE_CONFIG_DIR` or `~/.claude`: where usage-band keeps `limits/` and `frames/`.
    pub config_dir: &'a Path,
    pub default_root: &'a Path,
    pub now_ms: i64,
    pub state: &'a State,
}

pub fn build(inp: &StatusInput, procs: &dyn ProcessSource) -> Vec<AccountStatus> {
    let roots: Vec<_> = inp.accounts.iter().map(|a| a.data_dir.clone()).collect();
    // A listing error means we cannot tell what runs: no account claims new sessions (nothing is written here).
    let listed = main_procs(procs, &roots, inp.default_root);
    let detect_failed = listed.is_err();
    let running = listed.unwrap_or_default();
    let mut out: Vec<AccountStatus> = inp
        .accounts
        .iter()
        .enumerate()
        .map(|(i, a)| {
            let mut s = one(inp, &running, i, a);
            s.running = detect_failed || running.contains_key(&real_path(&a.data_dir));
            s
        })
        .collect();
    if let Some(i) = super::next::pick(&out) {
        out[i].use_next = true;
    }
    out
}

/// The task warnings for the window and `lydra-status --json`: one source.
pub fn task_warnings(accounts: &[AccountStatus]) -> Vec<String> {
    let all: Vec<(&str, &[Task])> = accounts
        .iter()
        .map(|a| (a.name.as_str(), a.tasks.as_slice()))
        .collect();
    tasks::warnings(&all)
}

fn default_frame(name: &str, i: usize) -> frames::Frame {
    let upper = name.to_uppercase();
    let label = if frames::label_ok(&upper) {
        upper
    } else {
        String::new()
    };
    let color = PALETTE[i % PALETTE.len()].1;
    frames::Frame {
        side: if label.is_empty() {
            Side::Off
        } else {
            Side::Right
        },
        label,
        color: color.into(),
        solid: frames::strip_shade(color),
    }
}

fn one(
    inp: &StatusInput,
    running: &BTreeMap<PathBuf, (u32, f64)>,
    i: usize,
    a: &Account,
) -> AccountStatus {
    let uuid = accounts::uuid(a);
    let frame = uuid
        .as_deref()
        .and_then(|u| frames::read(&frames::frame_path(inp.config_dir, u)))
        .unwrap_or_else(|| default_frame(&a.name, i));
    let band = uuid
        .as_deref()
        .map(|u| limits::read(&limits::limits_path(inp.config_dir, u), inp.now_ms));
    let mut s = AccountStatus {
        id: a.id.clone(),
        name: a.name.clone(),
        group: a.group.clone(),
        label: frame.label,
        color: frame.color,
        solid: frame.solid,
        side: frame.side,
        resolved: uuid.is_some(),
        plan: None,
        new_count: running
            .get(&real_path(&a.data_dir))
            .map_or(0, |(_, start)| pending_for(inp.state, &a.data_dir, *start)),
        at: None,
        state: "no_data".into(),
        source: Source::None,
        removable: real_path(&a.data_dir) != real_path(inp.default_root),
        can_trash_folder: super::manage::is_lydra_folder(a, inp.default_root),
        limits: vec![],
        split: None,
        use_next: false,
        running: false,
        tasks: tasks::list(&a.data_dir),
    };
    match band {
        Some(b) if b.state == LimitState::Ok => {
            s.state = "ok".into();
            s.source = Source::UsageBand;
            (s.at, s.plan, s.limits, s.split) = (b.at, b.plan, b.limits, b.split);
            return s;
        }
        Some(b) if b.state == LimitState::Unreadable => s.state = "unreadable".into(),
        _ => {}
    }
    // Without usage-band (or without a reading from it) Claude's own history file gives the percentages.
    let history = a.data_dir.join("plan-usage-history.json");
    if let Some(h) = usage_history::read(&history, None, inp.now_ms) {
        s.state = "ok".into();
        s.source = Source::History;
        s.at = Some(inp.now_ms - h.age_ms);
        s.limits = h.limits;
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::frames::label_ok;
    use crate::claude::process::ProcInfo;
    use crate::claude::testutil::tmp;
    use serde_json::json;
    use std::fs;
    use std::path::PathBuf;

    const NOW: i64 = 1_792_152_000_000;
    const MAIN: &str = "/Applications/Claude.app/Contents/MacOS/Claude";

    struct Fake(Vec<ProcInfo>);
    impl ProcessSource for Fake {
        fn list(&self) -> Result<Vec<ProcInfo>, String> {
            Ok(self.0.clone())
        }
    }

    struct Fx {
        t: tempfile::TempDir,
        accts: Vec<Account>,
    }

    fn fx(names: &[(&str, Option<&str>)]) -> Fx {
        let t = tmp();
        let accts = names
            .iter()
            .map(|(id, uuid)| {
                let d = t.path().join("roots").join(id);
                fs::create_dir_all(&d).unwrap();
                if let Some(u) = uuid {
                    fs::write(
                        d.join("config.json"),
                        json!({"lastKnownAccountUuid": u}).to_string(),
                    )
                    .unwrap();
                }
                Account {
                    id: id.to_string(),
                    name: format!("{id} name"),
                    data_dir: d,
                    group: None,
                }
            })
            .collect();
        Fx { t, accts }
    }

    impl Fx {
        fn cfg(&self) -> PathBuf {
            self.t.path().join("cfg")
        }
        fn put(&self, p: PathBuf, v: serde_json::Value) {
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, v.to_string()).unwrap();
        }
        fn run(&self, st: &State, procs: &Fake) -> Vec<AccountStatus> {
            let cfg = self.cfg();
            let default = self.t.path().join("default-root");
            build(
                &StatusInput {
                    accounts: &self.accts,
                    config_dir: &cfg,
                    default_root: &default,
                    now_ms: NOW,
                    state: st,
                },
                procs,
            )
        }
    }

    fn limits_file(at: i64) -> serde_json::Value {
        json!({"at": at, "plan": "Max", "limits": [
            {"kind": "five_hour", "percentUsed": 22, "resetsAt": "2099-01-01T00:00:00Z"},
            {"kind": "seven_day", "percentUsed": 10, "resetsAt": "2099-01-01T00:00:00Z"},
            {"kind": "seven_day_fable", "percentUsed": 4, "ofWeekly": 4, "resetsAt": "2099-01-01T00:00:00Z", "label": "Fable"}
        ]})
    }

    #[test]
    fn a_usage_band_account_shows_limits_plan_frame_and_split() {
        let f = fx(&[("a", Some("u-a"))]);
        f.put(
            limits::limits_path(&f.cfg(), "u-a"),
            limits_file(NOW - 1000),
        );
        f.put(
            frames::frame_path(&f.cfg(), "u-a"),
            json!({"label": "WORK", "color": "#2563eb", "side": "left", "at": 1}),
        );
        let s = &f.run(&State::default(), &Fake(vec![]))[0];
        assert_eq!((s.state.as_str(), s.source), ("ok", Source::UsageBand));
        assert_eq!(
            (s.label.as_str(), s.color.as_str(), s.side),
            ("WORK", "#2563eb", Side::Left)
        );
        assert_eq!(s.solid, "#1e4fbc");
        assert_eq!(
            (s.plan.as_deref(), s.at, s.resolved),
            (Some("Max"), Some(NOW - 1000), true)
        );
        assert_eq!(s.limits.len(), 3);
        assert_eq!(s.split.as_ref().unwrap().shares[0].label, "Fable");
    }

    #[test]
    fn without_a_frame_file_the_account_gets_its_name_and_a_palette_color() {
        let f = fx(&[("a", Some("u-a")), ("b", Some("u-b"))]);
        let all = f.run(&State::default(), &Fake(vec![]));
        assert_eq!(all[0].color, PALETTE[0].1);
        assert_eq!(all[1].color, PALETTE[1].1);
        assert_eq!(all[0].label, "A NAME");
        assert!(label_ok(&all[0].label));
        // Reading never creates the frame file.
        assert!(!frames::frame_path(&f.cfg(), "u-a").exists());
    }

    #[test]
    fn without_usage_band_the_history_file_fills_in() {
        let f = fx(&[("a", Some("u-a"))]);
        f.put(
            f.accts[0].data_dir.join("plan-usage-history.json"),
            json!({"version": 1, "samples": [{"t": NOW - 300_000, "org": "o", "u": {"fh": 12.0, "sd": 40.0}}]}),
        );
        let s = &f.run(&State::default(), &Fake(vec![]))[0];
        assert_eq!((s.state.as_str(), s.source), ("ok", Source::History));
        assert_eq!(s.at, Some(NOW - 300_000));
        assert_eq!(s.limits.iter().map(|l| l.pct).collect::<Vec<_>>(), [12, 40]);
        assert_eq!(s.plan, None);
    }

    #[test]
    fn an_old_reading_keeps_its_time_and_is_never_flagged() {
        let f = fx(&[("a", Some("u-a"))]);
        let old = NOW - 3 * 3_600_000;
        f.put(limits::limits_path(&f.cfg(), "u-a"), limits_file(old));
        let s = &f.run(&State::default(), &Fake(vec![]))[0];
        assert_eq!((s.state.as_str(), s.at), ("ok", Some(old)));
    }

    #[test]
    fn build_marks_the_account_with_the_most_room_as_use_next() {
        let f = fx(&[("a", Some("u-a")), ("b", Some("u-b"))]);
        f.put(
            limits::limits_path(&f.cfg(), "u-a"),
            limits_file(NOW - 1000),
        );
        f.put(
            limits::limits_path(&f.cfg(), "u-b"),
            json!({"at": NOW - 1000, "plan": "Pro", "limits": [
                {"kind": "five_hour", "percentUsed": 70, "resetsAt": "2099-01-01T00:00:00Z"},
                {"kind": "seven_day", "percentUsed": 70, "resetsAt": "2099-01-01T00:00:00Z"}
            ]}),
        );
        let all = f.run(&State::default(), &Fake(vec![]));
        assert_eq!((all[0].use_next, all[1].use_next), (true, false));
        assert_eq!(serde_json::to_value(&all[0]).unwrap()["useNext"], true);
    }

    #[test]
    fn only_the_default_account_cannot_be_removed() {
        let f = fx(&[("a", Some("u-a")), ("b", Some("u-b"))]);
        let cfg = f.cfg();
        let default = f.accts[0].data_dir.clone();
        let all = build(
            &StatusInput {
                accounts: &f.accts,
                config_dir: &cfg,
                default_root: &default,
                now_ms: NOW,
                state: &State::default(),
            },
            &Fake(vec![]),
        );
        assert_eq!((all[0].removable, all[1].removable), (false, true));
    }

    #[test]
    fn no_files_at_all_is_no_data() {
        let f = fx(&[("a", Some("u-a"))]);
        let s = &f.run(&State::default(), &Fake(vec![]))[0];
        assert_eq!(
            (s.state.as_str(), s.source, s.at),
            ("no_data", Source::None, None)
        );
        assert!(s.limits.is_empty());
    }

    #[test]
    fn an_unreadable_limits_file_is_reported_as_such() {
        let f = fx(&[("a", Some("u-a"))]);
        let p = limits::limits_path(&f.cfg(), "u-a");
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, "not json").unwrap();
        assert_eq!(
            f.run(&State::default(), &Fake(vec![]))[0].state,
            "unreadable"
        );
    }

    #[test]
    fn an_account_without_a_uuid_is_unresolved() {
        let f = fx(&[("a", None)]);
        let s = &f.run(&State::default(), &Fake(vec![]))[0];
        assert!(!s.resolved);
        assert_eq!(s.state, "no_data");
    }

    #[test]
    fn new_count_is_the_pending_records_of_a_running_account() {
        let f = fx(&[("a", Some("u-a")), ("b", Some("u-b"))]);
        let mut st = State::default();
        st.record_written(
            &[
                (crate::claude::root_key(&f.accts[0].data_dir), "s1".into()),
                (crate::claude::root_key(&f.accts[0].data_dir), "s2".into()),
                (crate::claude::root_key(&f.accts[1].data_dir), "s3".into()),
            ],
            1000.0,
            1e9,
        );
        // Only "a" runs, since t=500; "b" is closed, so nothing is pending there.
        let procs = Fake(vec![ProcInfo {
            pid: 7,
            name: "Claude".into(),
            exe: MAIN.into(),
            args: vec![
                MAIN.into(),
                format!("--user-data-dir={}", f.accts[0].data_dir.display()),
            ],
            start: 500.0,
            ppid: None,
        }]);
        let all = f.run(&st, &procs);
        assert_eq!((all[0].new_count, all[1].new_count), (2, 0));
    }

    fn main_proc(root: &Path, start: f64) -> ProcInfo {
        ProcInfo {
            pid: start as u32,
            name: "Claude".into(),
            exe: MAIN.into(),
            args: vec![MAIN.into(), format!("--user-data-dir={}", root.display())],
            start,
            ppid: None,
        }
    }

    #[test]
    fn three_accounts_keep_their_order_and_their_own_pending_count() {
        let f = fx(&[("a", Some("u-a")), ("b", Some("u-b")), ("c", Some("u-c"))]);
        let mut st = State::default();
        let key = |i: usize| crate::claude::root_key(&f.accts[i].data_dir);
        st.record_written(
            &[
                (key(0), "s1".into()),
                (key(1), "s2".into()),
                (key(1), "s3".into()),
                (key(2), "s4".into()),
                (key(2), "s5".into()),
                (key(2), "s6".into()),
            ],
            1000.0,
            1e9,
        );
        let procs = Fake(
            (0..3)
                .map(|i| main_proc(&f.accts[i].data_dir, 10.0 + i as f64))
                .collect(),
        );
        let all = f.run(&st, &procs);
        let got: Vec<_> = all.iter().map(|s| (s.id.as_str(), s.new_count)).collect();
        assert_eq!(got, [("a", 1), ("b", 2), ("c", 3)]);
    }

    #[test]
    fn a_closed_account_and_a_machine_with_nothing_running_count_zero() {
        let f = fx(&[("a", Some("u-a"))]);
        let mut st = State::default();
        st.record_written(
            &[(crate::claude::root_key(&f.accts[0].data_dir), "s".into())],
            1000.0,
            1e9,
        );
        assert_eq!(f.run(&st, &Fake(vec![]))[0].new_count, 0);
    }

    #[test]
    fn an_invalid_frame_file_falls_back_to_defaults_and_is_not_overwritten() {
        let f = fx(&[("a", Some("u-a"))]);
        let p = frames::frame_path(&f.cfg(), "u-a");
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, "{ not a frame").unwrap();
        let s = &f.run(&State::default(), &Fake(vec![]))[0];
        assert_eq!(s.color, PALETTE[0].1);
        assert_eq!(fs::read_to_string(&p).unwrap(), "{ not a frame");
    }

    #[test]
    fn running_is_true_for_a_live_root_and_for_every_root_on_a_listing_error() {
        let f = fx(&[("a", Some("u-a")), ("b", Some("u-b"))]);
        let procs = Fake(vec![main_proc(&f.accts[0].data_dir, 5.0)]);
        let all = f.run(&State::default(), &procs);
        assert_eq!((all[0].running, all[1].running), (true, false));
        struct Bad;
        impl ProcessSource for Bad {
            fn list(&self) -> Result<Vec<ProcInfo>, String> {
                Err("no table".into())
            }
        }
        let (cfg, default) = (f.cfg(), f.t.path().join("d"));
        let all = build(
            &StatusInput {
                accounts: &f.accts,
                config_dir: &cfg,
                default_root: &default,
                now_ms: NOW,
                state: &State::default(),
            },
            &Bad,
        );
        assert!(all.iter().all(|s| s.running), "fail closed");
    }

    #[test]
    fn tasks_come_with_each_account_and_warnings_from_one_function() {
        let f = fx(&[("a", Some("u-a")), ("b", Some("u-b"))]);
        for (i, u) in ["u-a", "u-b"].iter().enumerate() {
            let d = f.accts[i]
                .data_dir
                .join("claude-code-sessions")
                .join(u)
                .join("org");
            f.put(
                d.join("scheduled-tasks.json"),
                json!({"scheduledTasks": [{"id": "t1", "displayName": "Daily", "enabled": true, "cronExpression": "0 9 * * *"}]}),
            );
        }
        let all = f.run(&State::default(), &Fake(vec![]));
        assert_eq!(all[0].tasks.len(), 1);
        assert_eq!(
            serde_json::to_value(&all[1]).unwrap()["tasks"][0]["name"],
            "Daily"
        );
        assert_eq!(
            task_warnings(&all),
            ["Task Daily is on in a name and b name. It runs twice."]
        );
    }

    #[test]
    fn a_process_listing_error_counts_zero_new() {
        struct Bad;
        impl ProcessSource for Bad {
            fn list(&self) -> Result<Vec<ProcInfo>, String> {
                Err("no table".into())
            }
        }
        let f = fx(&[("a", Some("u-a"))]);
        let cfg = f.cfg();
        let default = f.t.path().join("d");
        let all = build(
            &StatusInput {
                accounts: &f.accts,
                config_dir: &cfg,
                default_root: &default,
                now_ms: NOW,
                state: &State::default(),
            },
            &Bad,
        );
        assert_eq!(all[0].new_count, 0);
    }
}
