//! Reads Lydra Band's per-account limits file (`<config>/usage-band/limits/<account uuid>.json`).
//! Mirrors Lydra Band `hooks/view.ts` (readLimit, keptLimits, polledFresh, windowLabel), `pills.ts`
//! (level) and the details pane's per-model split. Pure: paths and `now_ms` come in, no clock, no $HOME.
//! Lydra only reads local files here: no tokens, no network.
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};

const HOUR_MS: i64 = 3_600_000;
pub const FIVE_HOUR_MS: i64 = 5 * HOUR_MS;
pub const WEEK_MS: i64 = 168 * HOUR_MS;
/// A reading polled within this long has pace; an older one does not (view.ts POLLED_FRESH_MS).
pub const POLLED_FRESH_MS: i64 = 180_000;
/// Pace is projected only once this much of the window has passed, in percent (view.ts PACE_FROM).
const PACE_FROM: f64 = 10.0;
const WARN_AT: f64 = 60.0;
const HOT_AT: f64 = 85.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Alert {
    Warn,
    Hot,
}

/// pills.ts `level`: amber from 60%, red from 85%, on the raw percent.
pub fn level(pct: f64) -> Option<Alert> {
    if pct >= HOT_AT {
        Some(Alert::Hot)
    } else if pct >= WARN_AT {
        Some(Alert::Warn)
    } else {
        None
    }
}

/// The most severe alert among rows: Hot over Warn over none. The one place this choice is made.
pub fn worst_alert<'a>(rows: impl IntoIterator<Item = &'a LimitRow>) -> Option<Alert> {
    let mut worst = None;
    for r in rows {
        match r.alert {
            Some(Alert::Hot) => return Some(Alert::Hot),
            Some(Alert::Warn) => worst = Some(Alert::Warn),
            None => {}
        }
    }
    worst
}

/// JS `Math.round`: halves go toward +infinity (2.5 to 3, -2.5 to -2). Rust's `round` goes away from zero.
pub fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitRow {
    pub kind: String,
    /// "5-hour", "7-day", "Fable 7-day".
    pub label: String,
    /// Rounded for display; the alert uses the raw value.
    pub pct: i64,
    pub resets_at: Option<String>,
    pub left_ms: Option<i64>,
    /// How far through the window the clock is, 0 to 100.
    pub mark: Option<f64>,
    pub full_in_ms: Option<i64>,
    pub alert: Option<Alert>,
    /// The share of the all-models weekly limit this per-model row uses.
    pub of_weekly: Option<i64>,
}

/// One per-model share of the all-models weekly limit ("Fable", 7).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Share {
    pub label: String,
    pub pct: i64,
}

/// The 7-day bar split: every per-model share in file order, then the rest ("other models").
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Split {
    pub shares: Vec<Share>,
    pub rest_pct: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Ok,
    Unreadable,
    NoData,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AccountLimits {
    pub state: State,
    /// When Lydra Band wrote the file (ms since the epoch).
    pub at: Option<i64>,
    pub plan: Option<String>,
    /// Order: 5-hour, per-model weekly rows, 7-day.
    pub limits: Vec<LimitRow>,
    pub split: Option<Split>,
}

/// `$CLAUDE_CONFIG_DIR`, else `<home>/.claude`. The caller passes the env value and home.
pub fn config_dir(env: Option<&str>, home: &Path) -> PathBuf {
    match env {
        Some(e) if !e.is_empty() => PathBuf::from(e),
        _ => home.join(".claude"),
    }
}

// The shared legacy `<config>/usage-band/limits.json` is deliberately not read: before Lydra Band 0.12.0,
// sessions with no account uuid (a terminal `claude`) wrote it, so it would show an unknown account's limits.
pub fn limits_path(config: &Path, uuid: &str) -> PathBuf {
    config
        .join("usage-band")
        .join("limits")
        .join(format!("{uuid}.json"))
}

/// A missing file is `NoData`; a file that cannot be read or holds no usable reading is `Unreadable`.
pub fn read(path: &Path, now_ms: i64) -> AccountLimits {
    match std::fs::read_to_string(path) {
        Ok(t) => from_text(&t, now_ms),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => empty(State::NoData),
        Err(_) => empty(State::Unreadable),
    }
}

fn empty(state: State) -> AccountLimits {
    AccountLimits {
        state,
        at: None,
        plan: None,
        limits: vec![],
        split: None,
    }
}

/// RFC 3339 with a zone, to ms since the epoch (the fraction is cut to ms, like Date.parse). Zone-less input is refused.
fn parse_iso_ms(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|d| d.timestamp_millis())
}

/// windowLabel(kind, 'long', label): the API's display name, else the kind's suffix title-cased word by word.
fn window_label(kind: &str, label: Option<&str>) -> (String, String) {
    let name = match label {
        Some(l) if !l.is_empty() => l.to_string(),
        _ => kind
            .strip_prefix("seven_day_")
            .or_else(|| kind.strip_prefix("five_hour_"))
            .map(|rest| {
                rest.split('_')
                    .map(|w| {
                        let mut c = w.chars();
                        c.next()
                            .map_or(String::new(), |f| f.to_uppercase().chain(c).collect())
                    })
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .unwrap_or_default(),
    };
    let base = if kind == "five_hour" || kind.starts_with("five_hour_") {
        "5-hour"
    } else {
        "7-day"
    };
    let long = if name.is_empty() {
        base.to_string()
    } else {
        format!("{name} {base}")
    };
    (long, name)
}

struct Raw {
    kind: String,
    pct: f64,
    resets: Option<(String, i64)>,
    of_weekly: Option<f64>,
    label: Option<String>,
}

pub fn from_text(text: &str, now_ms: i64) -> AccountLimits {
    let Ok(v) = serde_json::from_str::<Value>(text) else {
        return empty(State::Unreadable);
    };
    // The old shape is a bare array with no `at`.
    let (list, at, plan) = match &v {
        Value::Array(a) => (a, None, None),
        Value::Object(o) => {
            let at = match o.get("at") {
                None | Some(Value::Null) => None,
                Some(Value::Number(n)) => n.as_f64(),
                // Not a number: no fresh stamp, so the reading is stale.
                Some(_) => None,
            };
            match o.get("limits") {
                Some(Value::Array(a)) => (a, at, o.get("plan")),
                _ => return empty(State::Unreadable),
            }
        }
        _ => return empty(State::Unreadable),
    };
    // Lydra Band isRateLimit: an entry not in this shape is skipped, not fatal.
    let mut seen = false;
    let mut raws: Vec<Raw> = vec![];
    for e in list {
        let (Some(kind), Some(pct)) = (
            e.get("kind").and_then(Value::as_str),
            e.get("percentUsed").and_then(Value::as_f64),
        ) else {
            continue;
        };
        let resets = match e.get("resetsAt") {
            None => None,
            Some(Value::String(s)) => Some(s.clone()),
            Some(_) => continue,
        };
        if kind != "five_hour"
            && !kind.starts_with("five_hour_")
            && kind != "seven_day"
            && !kind.starts_with("seven_day_")
        {
            continue;
        }
        seen = true;
        // keptLimits: a window past its reset (or with a reset time that does not parse) is gone.
        let resets = match resets {
            None => None,
            Some(s) => match parse_iso_ms(&s) {
                Some(ms) if ms > now_ms => Some((s, ms)),
                _ => continue,
            },
        };
        // readLimit uses `find`: the first live entry of a kind wins.
        if raws.iter().any(|r| r.kind == kind) {
            continue;
        }
        raws.push(Raw {
            kind: kind.to_string(),
            pct,
            resets,
            of_weekly: e.get("ofWeekly").and_then(Value::as_f64),
            label: e.get("label").and_then(Value::as_str).map(str::to_string),
        });
    }
    // No known window at all: Lydra Band shows "No reading yet".
    if !seen {
        return empty(State::NoData);
    }
    let at = at.map(|a| a as i64);
    let fresh = at.is_some_and(|a| now_ms - a < POLLED_FRESH_MS);
    let rank = |k: &str| match k {
        "five_hour" => 0,
        _ if k.starts_with("five_hour_") => 1,
        "seven_day" => 3,
        _ => 2,
    };
    raws.sort_by_key(|r| rank(&r.kind));
    let limits = raws.iter().map(|r| row(r, now_ms, fresh)).collect();
    // The details pane (register.tsx:698-704): every share in file order; rest = raw week - raw shares.
    let shares: Vec<_> = raws
        .iter()
        .filter(|r| r.kind.starts_with("seven_day_"))
        .filter_map(|r| Some((r, r.of_weekly?)))
        .collect();
    let split = raws
        .iter()
        .find(|r| r.kind == "seven_day")
        .filter(|_| !shares.is_empty())
        .map(|week| Split {
            shares: shares
                .iter()
                .map(|(r, of)| Share {
                    label: window_label(&r.kind, r.label.as_deref()).1,
                    pct: js_round(*of) as i64,
                })
                .collect(),
            rest_pct: js_round((week.pct - shares.iter().map(|(_, o)| o).sum::<f64>()).max(0.0))
                as i64,
        });
    AccountLimits {
        state: State::Ok,
        at,
        plan: plan
            .and_then(Value::as_str)
            .filter(|p| !p.is_empty())
            .map(str::to_string),
        limits,
        split,
    }
}

/// view.ts readLimit: pace is usage per elapsed ms carried forward; it warns only when the window fills before it resets,
/// and not in the window's first PACE_FROM percent.
fn row(r: &Raw, now_ms: i64, fresh: bool) -> LimitRow {
    let span = if r.kind == "five_hour" || r.kind.starts_with("five_hour_") {
        FIVE_HOUR_MS
    } else {
        WEEK_MS
    } as f64;
    let left = r.resets.as_ref().map(|(_, ms)| ms - now_ms);
    let mark = left.map(|l| ((1.0 - l as f64 / span) * 100.0).clamp(0.0, 100.0));
    let mut full_in = None;
    if let (true, Some(m), Some(l)) = (fresh, mark, left) {
        if m >= PACE_FROM && r.pct > 0.0 && r.pct < 100.0 {
            let ms = (100.0 - r.pct) * ((span * (m / 100.0)) / r.pct);
            if ms < l as f64 {
                full_in = Some(js_round(ms) as i64);
            }
        }
    }
    let alert = match (level(r.pct), full_in) {
        (Some(Alert::Hot), _) => Some(Alert::Hot),
        (a, f) => a.or(f.map(|_| Alert::Warn)),
    };
    LimitRow {
        kind: r.kind.clone(),
        label: window_label(&r.kind, r.label.as_deref()).0,
        pct: js_round(r.pct) as i64,
        resets_at: r.resets.as_ref().map(|(s, _)| s.clone()),
        left_ms: left,
        mark,
        full_in_ms: full_in,
        alert,
        of_weekly: r.of_weekly.map(|o| js_round(o) as i64),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::{parity, tmp};
    use serde_json::json;

    #[test]
    fn worst_alert_picks_hot_over_warn_over_none_in_any_order() {
        let row = |alert| LimitRow {
            kind: "five_hour".into(),
            label: String::new(),
            pct: 0,
            resets_at: None,
            left_ms: None,
            mark: None,
            full_in_ms: None,
            alert,
            of_weekly: None,
        };
        let (n, w, h) = (row(None), row(Some(Alert::Warn)), row(Some(Alert::Hot)));
        assert_eq!(worst_alert([&n, &n]), None);
        assert_eq!(worst_alert([&n, &w]), Some(Alert::Warn));
        assert_eq!(worst_alert([&h, &w, &n]), Some(Alert::Hot));
        assert_eq!(worst_alert([&w, &h]), Some(Alert::Hot));
        assert_eq!(worst_alert([]), None);
    }

    #[test]
    fn js_round_halves_go_up() {
        for c in parity()["round"].as_array().unwrap() {
            let (i, e) = (c["input"].as_f64().unwrap(), c["expect"].as_i64().unwrap());
            assert_eq!(js_round(i) as i64, e, "Math.round({i})");
        }
        // Rust's own round() goes away from zero and would fail the first two.
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(-0.5), 0.0);
    }

    #[test]
    fn level_thresholds() {
        assert_eq!(level(59.99), None);
        assert_eq!(level(60.0), Some(Alert::Warn));
        assert_eq!(level(84.99), Some(Alert::Warn));
        assert_eq!(level(85.0), Some(Alert::Hot));
    }

    fn rows_json(a: &AccountLimits) -> Vec<Value> {
        a.limits
            .iter()
            .map(|l| serde_json::to_value(l).unwrap())
            .collect()
    }

    fn same_num(got: &Value, want: &Value, what: &str) {
        match (got.as_f64(), want.as_f64()) {
            (Some(g), Some(w)) => assert!((g - w).abs() < 1e-9, "{what}: {g} vs {w}"),
            _ => assert_eq!(got, want, "{what}"),
        }
    }

    /// Every case of the parity fixture: the same inputs Lydra Band's code was run on.
    #[test]
    fn matches_the_parity_fixture() {
        let fx = parity();
        let cases = fx["limits"].as_array().unwrap();
        assert!(cases.len() >= 25);
        for c in cases {
            let name = c["name"].as_str().unwrap();
            let now = c["nowMs"].as_i64().unwrap();
            let text = match c.get("rawText") {
                Some(t) => t.as_str().unwrap().to_string(),
                None => c["file"].to_string(),
            };
            let got = from_text(&text, now);
            let g = rows_json(&got);
            let want = &c["expect"];
            assert_eq!(
                serde_json::to_value(got.state).unwrap(),
                want["state"],
                "{name}: state"
            );
            assert_eq!(
                got.at.map(|a| json!(a)).unwrap_or(Value::Null),
                want["at"],
                "{name}: at"
            );
            assert_eq!(
                got.plan.map(|p| json!(p)).unwrap_or(Value::Null),
                want["plan"],
                "{name}: plan"
            );
            assert_eq!(
                got.split
                    .as_ref()
                    .map(|s| serde_json::to_value(s).unwrap())
                    .unwrap_or(Value::Null),
                want["split"],
                "{name}: split"
            );
            let w = want["limits"].as_array().unwrap();
            assert_eq!(g.len(), w.len(), "{name}: row count");
            for (gr, wr) in g.iter().zip(w) {
                for k in [
                    "kind", "label", "pct", "resetsAt", "leftMs", "fullInMs", "alert", "ofWeekly",
                ] {
                    assert_eq!(gr[k], wr[k], "{name}: {k}");
                }
                same_num(&gr["mark"], &wr["mark"], &format!("{name}: mark"));
            }
        }
    }

    #[test]
    fn json_without_a_finite_number_is_unreadable() {
        // Python's float('inf') and 10**400 (self-test rows 106, 107). Lydra Band's JS would show Infinity%.
        let at = parity()["nowMs"].as_i64().unwrap();
        for bad in ["1e400", "-1e400"] {
            let t = format!(
                r#"{{"at":{at},"limits":[{{"kind":"five_hour","percentUsed":{bad},"resetsAt":"2099-01-01T00:00:00Z"}}]}}"#
            );
            assert_eq!(from_text(&t, at).state, State::Unreadable, "{bad}");
        }
        let t = r#"{"at":"soon","limits":[{"kind":"five_hour","percentUsed":5}]}"#;
        assert_eq!(
            from_text(t, at).state,
            State::Ok,
            "a non-number at is stale, not fatal"
        );
    }

    #[test]
    fn a_reset_time_that_does_not_parse_drops_the_row() {
        // JS: Date.parse gives NaN, so keptLimits drops it.
        let t = r#"{"at":0,"limits":[{"kind":"five_hour","percentUsed":5,"resetsAt":"tomorrow"},{"kind":"seven_day","percentUsed":6}]}"#;
        let a = from_text(t, 0);
        assert_eq!(a.limits.len(), 1);
        assert_eq!(a.limits[0].kind, "seven_day");
    }

    #[test]
    fn a_zone_less_reset_time_is_refused() {
        let t = r#"{"at":0,"limits":[{"kind":"five_hour","percentUsed":5,"resetsAt":"2099-01-01T00:00:00"}]}"#;
        assert!(from_text(t, 0).limits.is_empty());
    }

    #[test]
    fn reset_times_with_offsets_and_fractions() {
        let t = r#"{"at":0,"limits":[{"kind":"five_hour","percentUsed":5,"resetsAt":"1970-01-01T05:00:00.123456+02:00"}]}"#;
        // 05:00 at +02:00 is 03:00 UTC; the fraction is cut to milliseconds.
        assert_eq!(from_text(t, 0).limits[0].left_ms, Some(3 * HOUR_MS + 123));
    }

    #[test]
    fn read_reports_no_data_for_a_missing_file_and_reads_a_real_one() {
        let t = tmp();
        let f = limits_path(t.path(), "uuid-a");
        assert_eq!(read(&f, 0).state, State::NoData);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(
            &f,
            r#"{"at":5,"plan":"Team","limits":[{"kind":"five_hour","percentUsed":10}]}"#,
        )
        .unwrap();
        let a = read(&f, 5);
        assert_eq!(
            (a.state, a.plan.as_deref(), a.limits.len()),
            (State::Ok, Some("Team"), 1)
        );
        std::fs::write(&f, "{").unwrap();
        assert_eq!(read(&f, 5).state, State::Unreadable);
    }

    #[test]
    fn paths_honour_the_config_dir_and_default_to_dot_claude() {
        let home = PathBuf::from("home").join("me");
        let cfg = PathBuf::from("cfg");
        assert_eq!(config_dir(Some("cfg"), &home), cfg);
        assert_eq!(config_dir(None, &home), home.join(".claude"));
        assert_eq!(config_dir(Some(""), &home), home.join(".claude"));
        assert_eq!(
            limits_path(&cfg, "uuid-a"),
            cfg.join("usage-band").join("limits").join("uuid-a.json")
        );
    }
}
