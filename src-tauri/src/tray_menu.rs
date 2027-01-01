//! The tray menu as data, so tests can check it without a window. `tray.rs` turns it into native items.
//! Order: Needs You, accounts, Open and Settings, the last sync line with its actions, Quit.
use crate::claude::accounts::AccountKind;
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
pub const ID_NEED_PREFIX: &str = "need:";
pub const ID_NEEDS_HEAD: &str = "needs_head";
pub const ID_NEEDS_MORE: &str = "needs_more";

const NEED_ROWS: usize = 5;
const NEED_CHARS: usize = 60;

/// One thing that needs a person. The window computes the list (`src/needsYou.ts`) and sends it.
#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
pub struct NeedsItem {
    pub id: String,
    pub text: String,
}

fn need_line(text: &str) -> String {
    let line = text.replace("\r\n", " ").replace(['\r', '\n'], " ");
    if line.chars().count() <= NEED_CHARS {
        return line;
    }
    line.chars().take(NEED_CHARS - 1).chain(['…']).collect()
}

/// The number next to the icon; blank at 0.
pub fn badge(n: usize) -> Option<String> {
    match n {
        0 => None,
        1..=99 => Some(n.to_string()),
        _ => Some("99+".to_string()),
    }
}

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
        /// An account row's usage ring: its color and its highest limit in percent.
        ring: Option<(Dot, u8)>,
    },
}

pub fn account_line(a: &AccountStatus) -> (String, (Dot, u8)) {
    if a.kind == AccountKind::Gemini {
        let name = a.shown_name();
        let detail = if !a.resolved {
            "sign in to Gemini"
        } else {
            a.email.as_deref().unwrap_or("Gemini CLI")
        };
        return (format!("{name} · {detail}"), (Dot::Unknown, 0));
    }
    let row = |kind: &str| a.limits.iter().find(|l| l.kind == kind);
    let mut parts: Vec<String> = [("five_hour", "5h"), ("seven_day", "7d")]
        .iter()
        .filter_map(|(k, tag)| row(k).map(|l| format!("{tag} {}%", l.pct)))
        .collect();
    // The ring shows the highest limit. When that is a per-model one, the line names it too.
    if let Some(l) = a.limits.iter().rev().max_by_key(|l| l.pct).filter(|l| !matches!(l.kind.as_str(), "five_hour" | "seven_day")) {
        parts.push(format!("{} {}%", l.label.replace("7-day", "7d"), l.pct));
    }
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
        match a.kind {
            AccountKind::Antigravity => "sign in to Antigravity".to_string(),
            _ => "sign in to Claude".to_string(),
        }
    } else if parts.is_empty() {
        "no data".to_string()
    } else {
        parts.join(" · ")
    };
    let highest = if dot == Dot::Unknown { 0 } else { a.limits.iter().map(|l| l.pct.clamp(0, 100)).max().unwrap_or(0) as u8 };
    let name = a.shown_name();
    let next = if a.use_next { " · use next" } else { "" };
    (format!("{name} · {detail}{next}"), (dot, highest))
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
    needs: &[NeedsItem],
    accounts: &[AccountStatus],
    last: &Option<LastSync>,
    syncing: bool,
    sync_active: bool,
    time: &dyn Fn(i64) -> String,
) -> Vec<Entry> {
    let item = |id: &str, label: String, enabled: bool, ring: Option<(Dot, u8)>| Entry::Item {
        id: id.to_string(),
        label,
        enabled,
        ring,
    };
    let mut m = vec![];
    if !needs.is_empty() {
        m.push(item(ID_NEEDS_HEAD, format!("Needs You: {}", needs.len()), false, None));
        for n in needs.iter().take(NEED_ROWS) {
            m.push(item(&format!("{ID_NEED_PREFIX}{}", n.id), need_line(&n.text), true, None));
        }
        if needs.len() > NEED_ROWS {
            m.push(item(ID_NEEDS_MORE, format!("Show {} More…", needs.len() - NEED_ROWS), true, None));
        }
        m.push(Entry::Separator);
    }
    for a in accounts {
        let (label, ring) = account_line(a);
        m.push(item(
            &format!("{ID_ACCOUNT_PREFIX}{}", a.id),
            label,
            true,
            Some(ring),
        ));
    }
    if !accounts.is_empty() {
        m.push(Entry::Separator);
    }
    m.push(item(ID_OPEN, "Open Lydra".into(), true, None));
    m.push(item(ID_SETTINGS, "Settings…".into(), true, None));
    m.push(Entry::Separator);
    m.push(item(
        ID_SYNC_LINE,
        sync_line(last, syncing, sync_active, time),
        false,
        None,
    ));
    if sync_active {
        m.push(item(ID_SYNC_NOW, "Sync Now".into(), !syncing, None));
    }
    // Restart quits Claude windows, which only macOS can do yet (see `system_ops.rs`).
    if cfg!(target_os = "macos") {
        let has_claude = accounts.iter().any(|a| a.kind == AccountKind::Claude);
        m.push(item(
            ID_RESTART_ALL,
            "Restart All Claude Windows…".into(),
            has_claude,
            None,
        ));
    }
    m.push(Entry::Separator);
    m.push(item(ID_QUIT, "Quit Lydra".into(), true, None));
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
            kind: AccountKind::Claude,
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
            is_default: false,
            can_trash_folder: false,
            limits: rows,
            split: None,
            use_next: false,
            running: false,
            other_running: false,
            tasks: vec![],
            same_login: None,
            data_dir: None,
            email: None,
            session_count: None,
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
    fn account_lines_show_both_windows_and_the_worst_ring() {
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
            ("work · 5h 22% · 7d 64%".into(), (Dot::Warn, 64))
        );
        // No label: the row shows the name, like the window.
        let mut b = acct("home", true, vec![row("seven_day", 90, Some(Alert::Hot))]);
        (b.label, b.use_next) = (String::new(), true);
        assert_eq!(account_line(&b), ("HOME · 7d 90% · use next".into(), (Dot::Hot, 90)));
        let c = acct("new", true, vec![row("five_hour", 3, None)]);
        assert_eq!(account_line(&c).1, (Dot::Ok, 3));
        let mut fable = row("seven_day_fable", 64, Some(Alert::Warn));
        fable.label = "Fable 7-day".into();
        let d = acct("d", true, vec![row("seven_day", 10, None), fable]);
        assert_eq!(account_line(&d), ("d · 7d 10% · Fable 7d 64%".into(), (Dot::Warn, 64)));
    }

    #[test]
    fn an_account_without_data_or_a_sign_in_says_so() {
        assert_eq!(
            account_line(&acct("x", true, vec![])),
            ("x · no data".into(), (Dot::Unknown, 0))
        );
        assert_eq!(
            account_line(&acct("x", false, vec![])),
            ("x · sign in to Claude".into(), (Dot::Unknown, 0))
        );
    }

    #[test]
    fn the_menu_order_is_needs_you_accounts_open_settings_sync_quit() {
        let accts = [acct("a", true, vec![]), acct("b", true, vec![])];
        let needs: Vec<NeedsItem> = (0..6).map(|i| NeedsItem { id: format!("job/{i}"), text: String::new() }).collect();
        let m = model(&needs, &accts, &last(false), false, true, &t);
        assert_eq!(
            ids(&m),
            [
                "needs_head",
                "need:job/0",
                "need:job/1",
                "need:job/2",
                "need:job/3",
                "need:job/4",
                "needs_more",
                "-",
                "account:a",
                "account:b",
                "-",
                "open",
                "settings",
                "-",
                "sync_line",
                "sync_now",
                "-",
                "quit"
            ]
        );
    }

    #[test]
    fn restart_is_a_macos_only_row() {
        let m = model(&[], &[acct("a", true, vec![])], &last(false), false, true, &t);
        let has = m
            .iter()
            .any(|e| matches!(e, Entry::Item { id, .. } if id == ID_RESTART_ALL));
        assert_eq!(has, cfg!(target_os = "macos"));
    }

    #[test]
    fn no_accounts_means_no_account_rows_or_leading_separator() {
        let m = model(&[], &[], &None, false, true, &t);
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
                "settings",
                "-",
                "sync_line",
                "sync_now",
                "-",
                "quit"
            ]
        );
    }

    #[test]
    fn the_sync_line_item_is_disabled_and_sync_now_waits_while_syncing() {
        let m = model(&[], &[], &None, true, true, &t);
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
        let idle = model(&[], &[], &None, false, true, &t);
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
        let off = model(&[], &[], &None, false, false, &t);
        assert!(!off.iter().any(|e| matches!(e, Entry::Item { id, .. } if id == "sync_now")));
    }
}
