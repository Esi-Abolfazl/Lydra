//! Which account to use next. Pure: it reads statuses and returns an index. No files, no clock.
use super::accounts::AccountKind;
use super::limits::LimitRow;
use super::status::{AccountStatus, Source};

/// The rule, in one place. Only the 5-hour and 7-day rows count; per-model rows are ignored.
///
/// - An account is a candidate when it is resolved, its state is "ok" and it has a 5-hour or a 7-day row.
///   Anything else (unresolved, no data, unreadable) never gets the badge. Nor does an account that shares its
///   login with another one: its numbers may be the other's.
/// - A candidate is blocked when a counted row is at 100% or more. A blocked account never wins.
/// - Room left is the lower of (100 - 5-hour pct) and (100 - 7-day pct). In a Lydra Band reading a
///   window past its reset is dropped, so a missing row means that window reset: 0% used. Without
///   reset data (usage history) a missing row leaves the room unknown (the one known value only
///   orders unknowns), and the account ranks after every account with both rows.
/// - Best is the most room; ties go to the soonest 7-day reset (`left_ms`; a missing reset ranks last),
///   then to the first account in the list.
/// - Fewer than 2 candidates (blocked ones count): no badge. Otherwise the best unblocked one wins;
///   if every candidate is blocked, no badge.
pub fn pick(accounts: &[AccountStatus]) -> Option<usize> {
    pick_kind(accounts, AccountKind::Claude)
}

/// Like `pick`, scoped to one account kind (Claude or Antigravity).
pub fn pick_kind(accounts: &[AccountStatus], kind: AccountKind) -> Option<usize> {
    let cands: Vec<(usize, Cand)> = accounts
        .iter()
        .enumerate()
        .filter_map(|(i, a)| Cand::of(a, kind).map(|c| (i, c)))
        .collect();
    if cands.len() < 2 {
        return None;
    }
    cands
        .into_iter()
        .filter(|(_, c)| !c.blocked)
        // Known room first, then more room, then the sooner weekly reset, then list order.
        .min_by_key(|(i, c)| (!c.known, -c.room, c.reset.unwrap_or(i64::MAX), *i))
        .map(|(i, _)| i)
}

struct Cand {
    blocked: bool,
    known: bool,
    room: i64,
    reset: Option<i64>,
}

impl Cand {
    fn of(a: &AccountStatus, kind: AccountKind) -> Option<Cand> {
        if a.kind != kind || !a.resolved || a.same_login.is_some() || a.state != "ok" {
            return None;
        }
        let row = |kind: &str| a.limits.iter().find(|r: &&LimitRow| r.kind == kind);
        let (five, week) = (row("five_hour"), row("seven_day"));
        five.or(week)?;
        let reset_dropped = matches!(a.source, Source::UsageBand | Source::AntigravityCli);
        let pct = |r: Option<&LimitRow>| r.map(|r| r.pct).or(reset_dropped.then_some(0));
        let (f, w) = (pct(five), pct(week));
        let room = [f, w].iter().flatten().map(|p| 100 - p).min()?;
        Some(Cand {
            blocked: room <= 0,
            known: f.is_some() && w.is_some(),
            room,
            reset: week.and_then(|r| r.left_ms),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::frames::Side;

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

    fn acct(id: &str, rows: Vec<LimitRow>) -> AccountStatus {
        AccountStatus {
            group: None,
            id: id.into(),
            name: id.into(),
            kind: AccountKind::Claude,
            label: id.into(),
            color: "#2563eb".into(),
            solid: "#1e4fbc".into(),
            side: Side::Right,
            resolved: true,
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

    fn both(id: &str, five: i64, week: i64, reset: Option<i64>) -> AccountStatus {
        acct(
            id,
            vec![row("five_hour", five, None), row("seven_day", week, reset)],
        )
    }

    #[test]
    fn most_room_wins() {
        let a = [both("a", 50, 10, None), both("b", 20, 30, None)];
        assert_eq!(pick(&a), Some(1));
    }

    #[test]
    fn room_is_the_lower_of_the_two_windows() {
        // a: min(100-5, 100-90) = 10. b: min(100-60, 100-60) = 40.
        let a = [both("a", 5, 90, None), both("b", 60, 60, None)];
        assert_eq!(pick(&a), Some(1));
    }

    #[test]
    fn a_tie_goes_to_the_sooner_weekly_reset() {
        let a = [both("a", 30, 30, Some(900)), both("b", 30, 30, Some(100))];
        assert_eq!(pick(&a), Some(1));
    }

    #[test]
    fn a_tie_with_a_missing_reset_ranks_the_missing_one_last() {
        let a = [both("a", 30, 30, None), both("b", 30, 30, Some(100))];
        assert_eq!(pick(&a), Some(1));
    }

    #[test]
    fn a_full_tie_keeps_list_order() {
        let a = [both("a", 30, 30, Some(5)), both("b", 30, 30, Some(5))];
        assert_eq!(pick(&a), Some(0));
    }

    #[test]
    fn a_blocked_account_never_wins() {
        let a = [both("a", 100, 0, None), both("b", 90, 90, None)];
        assert_eq!(pick(&a), Some(1));
        let a = [both("a", 0, 100, None), both("b", 90, 90, None)];
        assert_eq!(pick(&a), Some(1));
    }

    #[test]
    fn all_blocked_gives_no_badge() {
        let a = [both("a", 100, 0, None), both("b", 0, 100, None)];
        assert_eq!(pick(&a), None);
    }

    #[test]
    fn a_missing_row_without_reset_data_ranks_after_known_accounts() {
        let mut one_row = acct("a", vec![row("five_hour", 1, None)]);
        one_row.source = Source::History;
        let a = [one_row, both("b", 80, 80, None)];
        assert_eq!(pick(&a), Some(1));
    }

    #[test]
    fn a_usage_band_account_with_a_reset_window_counts_it_as_empty() {
        // The reading drops a window once its reset passed: no 5-hour row means 0% used.
        let rested = acct("a", vec![row("seven_day", 10, None)]);
        let a = [rested, both("b", 80, 80, None)];
        assert_eq!(pick(&a), Some(0));
        // Same for a missing 7-day row.
        let rested = acct("a", vec![row("five_hour", 10, None)]);
        let a = [both("b", 80, 80, None), rested];
        assert_eq!(pick(&a), Some(1));
    }

    #[test]
    fn unknown_accounts_still_rank_among_themselves() {
        let mut a = acct("a", vec![row("five_hour", 50, None)]);
        let mut b = acct("b", vec![row("seven_day", 10, Some(1))]);
        a.source = Source::History;
        b.source = Source::History;
        assert_eq!(pick(&[a, b]), Some(1));
    }

    #[test]
    fn a_blocked_row_blocks_even_when_the_other_is_missing() {
        let a = [
            acct("a", vec![row("five_hour", 100, None)]),
            both("b", 99, 99, None),
        ];
        assert_eq!(pick(&a), Some(1));
    }

    #[test]
    fn per_model_rows_are_ignored() {
        let mut a = both("a", 10, 10, None);
        a.limits.push(row("seven_day_fable", 100, None));
        let b = both("b", 50, 50, None);
        assert_eq!(pick(&[a, b]), Some(0));
    }

    #[test]
    fn unresolved_and_no_data_accounts_never_win() {
        let mut unresolved = both("a", 0, 0, None);
        unresolved.resolved = false;
        let nodata = acct("b", vec![]);
        let mut unreadable = both("c", 0, 0, None);
        unreadable.state = "unreadable".into();
        let c = both("d", 50, 50, None);
        let e = both("e", 60, 60, None);
        assert_eq!(pick(&[unresolved, nodata, unreadable, c, e]), Some(3));
    }

    #[test]
    fn fewer_than_two_candidates_gives_no_badge() {
        assert_eq!(pick(&[]), None);
        assert_eq!(pick(&[both("a", 0, 0, None)]), None);
        assert_eq!(pick(&[both("a", 0, 0, None), acct("b", vec![])]), None);
    }

    #[test]
    fn one_open_account_beside_a_blocked_one_gets_the_badge() {
        let a = [both("a", 100, 50, None), both("b", 40, 40, None)];
        assert_eq!(pick(&a), Some(1));
    }
}
