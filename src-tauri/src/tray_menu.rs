//! The tray menu as data, so tests can check it without a window. `tray.rs` turns it into native items.
//! Order: accounts, Open, Sync now, the last sync line, Settings, Quit. Mirrors the launcher's menu.
use crate::claude::limits::{worst_alert, Alert};
use crate::claude::status::AccountStatus;
use crate::scheduler::LastSync;

pub const ID_ACCOUNT_PREFIX: &str = "account:";
pub const ID_OPEN: &str = "open";
pub const ID_SYNC_NOW: &str = "sync_now";
pub const ID_SYNC_LINE: &str = "sync_line";
pub const ID_SETTINGS: &str = "settings";
pub const ID_RESTART_ALL: &str = "restart_all";
pub const ID_QUIT: &str = "quit";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dot {
    Ok,
    Warn,
    Hot,
    /// No reading to judge.
    Unknown,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Entry {
    Separator,
    Item {
        id: String,
        label: String,
        enabled: bool,
        dot: Option<Dot>,
    },
}

pub fn account_line(a: &AccountStatus) -> (String, Dot) {
    let row = |kind: &str| a.limits.iter().find(|l| l.kind == kind);
    let parts: Vec<String> = [("five_hour", "5h"), ("seven_day", "7d")]
        .iter()
        .filter_map(|(k, tag)| row(k).map(|l| format!("{tag} {}%", l.pct)))
        .collect();
    let dot = if a.state != "ok" || a.limits.is_empty() {
        Dot::Unknown
    } else {
        match worst_alert(&a.limits) {
            Some(Alert::Hot) => Dot::Hot,
            Some(Alert::Warn) => Dot::Warn,
            None => Dot::Ok,
        }
    };
    let detail = if !a.resolved {
        "sign in to Claude".to_string()
    } else if parts.is_empty() {
        "no data".to_string()
    } else {
        parts.join(" · ")
    };
    (format!("{} · {detail}", a.name), dot)
}

/// Local clock time of a sync, "14:03". The tray and the window share this text (the backend sends the line).
pub fn time_label(ms: i64) -> String {
    use chrono::{Local, TimeZone};
    Local
        .timestamp_millis_opt(ms)
        .single()
        .map_or_else(String::new, |t| t.format("%H:%M").to_string())
}

pub fn sync_line(last: &Option<LastSync>, syncing: bool, sync_active: bool, time: &dyn Fn(i64) -> String) -> String {
    if !sync_active {
        return "No accounts sync".into();
    }
    if syncing {
        return "Syncing…".into();
    }
    match last {
        None => "Not synced yet".into(),
        Some(l) => l.summary(time),
    }
}

pub fn model(
    accounts: &[AccountStatus],
    last: &Option<LastSync>,
    syncing: bool,
    sync_active: bool,
    time: &dyn Fn(i64) -> String,
) -> Vec<Entry> {
    let item = |id: &str, label: String, enabled: bool, dot: Option<Dot>| Entry::Item {
        id: id.to_string(),
        label,
        enabled,
        dot,
    };
    let mut m = vec![];
    for a in accounts {
        let (label, dot) = account_line(a);
        m.push(item(
            &format!("{ID_ACCOUNT_PREFIX}{}", a.id),
            label,
            true,
            Some(dot),
        ));
    }
    if !accounts.is_empty() {
        m.push(Entry::Separator);
    }
    m.push(item(ID_OPEN, "Open Lydra".into(), true, None));
    if sync_active {
        m.push(item(ID_SYNC_NOW, "Sync now".into(), !syncing, None));
    }
    m.push(Entry::Separator);
    m.push(item(
        ID_SYNC_LINE,
        sync_line(last, syncing, sync_active, time),
        false,
        None,
    ));
    m.push(Entry::Separator);
    // Restart quits Claude windows, which only macOS can do yet (see `system_ops.rs`).
    if cfg!(target_os = "macos") {
        m.push(item(
            ID_RESTART_ALL,
            "Restart all Claude windows".into(),
            !accounts.is_empty(),
            None,
        ));
    }
    m.push(item(ID_SETTINGS, "Settings".into(), true, None));
    m.push(item(ID_QUIT, "Quit".into(), true, None));
    m
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::frames::Side;
    use crate::claude::limits::LimitRow;
    use crate::claude::status::Source;

    fn row(kind: &str, pct: i64, alert: Option<Alert>) -> LimitRow {
        LimitRow {
            kind: kind.into(),
            label: kind.into(),
            pct,
            resets_at: None,
            left_ms: None,
            mark: None,
            full_in_ms: None,
            alert,
            of_weekly: None,
        }
    }

    fn acct(id: &str, resolved: bool, rows: Vec<LimitRow>) -> AccountStatus {
        AccountStatus {
            group: None,
            id: id.into(),
            name: id.to_uppercase(),
            label: id.into(),
            color: "#2563eb".into(),
            solid: "#1e4fbc".into(),
            side: Side::Right,
            resolved,
            plan: None,
            new_count: 0,
            at: Some(1),
            state: if rows.is_empty() { "no_data" } else { "ok" }.into(),
            source: Source::UsageBand,
            removable: true,
            can_trash_folder: false,
            limits: rows,
            split: None,
            use_next: false,
            running: false,
            tasks: vec![],
        }
    }

    fn t(ms: i64) -> String {
        format!("t{ms}")
    }

    fn last(failed: bool) -> Option<LastSync> {
        let status = if failed {
            crate::sync::SyncStatus::Failed("disk full".into())
        } else {
            crate::sync::SyncStatus::Done
        };
        Some(crate::scheduler::describe(
            &crate::sync::SyncSummary {
                status,
                counts: Default::default(),
                dry: false,
            },
            7,
        ))
    }

    /// Without the restart row, so the lists hold on every OS; `restart_is_a_macos_only_row` covers it.
    fn ids(m: &[Entry]) -> Vec<&str> {
        m.iter()
            .filter(|e| !matches!(e, Entry::Item { id, .. } if id == ID_RESTART_ALL))
            .map(|e| match e {
                Entry::Separator => "-",
                Entry::Item { id, .. } => id.as_str(),
            })
            .collect()
    }

    #[test]
    fn account_lines_show_both_windows_and_the_worst_dot() {
        let a = acct(
            "work",
            true,
            vec![
                row("five_hour", 22, None),
                row("seven_day", 64, Some(Alert::Warn)),
            ],
        );
        assert_eq!(
            account_line(&a),
            ("WORK · 5h 22% · 7d 64%".into(), Dot::Warn)
        );
        let b = acct("home", true, vec![row("seven_day", 90, Some(Alert::Hot))]);
        assert_eq!(account_line(&b), ("HOME · 7d 90%".into(), Dot::Hot));
        let c = acct("new", true, vec![row("five_hour", 3, None)]);
        assert_eq!(account_line(&c).1, Dot::Ok);
    }

    #[test]
    fn an_account_without_data_or_a_sign_in_says_so() {
        assert_eq!(
            account_line(&acct("x", true, vec![])),
            ("X · no data".into(), Dot::Unknown)
        );
        assert_eq!(
            account_line(&acct("x", false, vec![])),
            ("X · sign in to Claude".into(), Dot::Unknown)
        );
    }

    #[test]
    fn the_menu_order_is_accounts_open_sync_line_restart_settings_quit() {
        let accts = [acct("a", true, vec![]), acct("b", true, vec![])];
        let m = model(&accts, &last(false), false, true, &t);
        assert_eq!(
            ids(&m),
            [
                "account:a",
                "account:b",
                "-",
                "open",
                "sync_now",
                "-",
                "sync_line",
                "-",
                "settings",
                "quit"
            ]
        );
    }

    #[test]
    fn restart_is_a_macos_only_row() {
        let m = model(&[acct("a", true, vec![])], &last(false), false, true, &t);
        let has = m
            .iter()
            .any(|e| matches!(e, Entry::Item { id, .. } if id == ID_RESTART_ALL));
        assert_eq!(has, cfg!(target_os = "macos"));
    }

    #[test]
    fn no_accounts_means_no_account_rows_or_leading_separator() {
        let m = model(&[], &None, false, true, &t);
        let restart = m
            .iter()
            .find(|e| matches!(e, Entry::Item { id, .. } if id == ID_RESTART_ALL));
        assert!(
            matches!(restart, Some(Entry::Item { enabled: false, .. }))
                || !cfg!(target_os = "macos"),
            "nothing to restart"
        );
        assert_eq!(
            ids(&m),
            [
                "open",
                "sync_now",
                "-",
                "sync_line",
                "-",
                "settings",
                "quit"
            ]
        );
    }

    #[test]
    fn the_sync_line_item_is_disabled_and_sync_now_waits_while_syncing() {
        let m = model(&[], &None, true, true, &t);
        let item = |want: &str| {
            m.iter()
                .find_map(|e| match e {
                    Entry::Item {
                        id, enabled, label, ..
                    } if id == want => Some((*enabled, label.clone())),
                    _ => None,
                })
                .unwrap()
        };
        assert_eq!(item("sync_line"), (false, "Syncing…".into()));
        assert!(!item("sync_now").0);
        assert!(item("open").0 && item("settings").0 && item("quit").0);
        let idle = model(&[], &None, false, true, &t);
        assert!(idle
            .iter()
            .any(|e| matches!(e, Entry::Item { id, enabled: true, .. } if id == "sync_now")));
    }

    #[test]
    fn sync_line_uses_the_shared_summary() {
        assert_eq!(sync_line(&None, false, true, &t), "Not synced yet");
        assert_eq!(
            sync_line(&last(false), false, true, &t),
            "Synced at t7 · no changes"
        );
        assert_eq!(
            sync_line(&last(true), false, true, &t),
            "Sync failed at t7 · disk full"
        );
        assert_eq!(sync_line(&last(false), true, true, &t), "Syncing…");
        assert_eq!(sync_line(&last(false), false, false, &t), "No accounts sync");
        let off = model(&[], &None, false, false, &t);
        assert!(!off.iter().any(|e| matches!(e, Entry::Item { id, .. } if id == "sync_now")));
    }
}
