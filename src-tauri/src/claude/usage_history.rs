//! Fallback when usage-band is not installed: Claude desktop's own `plan-usage-history.json`
//! (`{version, samples:[{t, org, u:{fh, sd}}]}`, `t` in ms, `fh` the 5-hour and `sd` the weekly percent).
//! It has no reset times, so a row has no mark and no pace; the caller shows `age_ms`.
use super::limits::{js_round, level, LimitRow, FIVE_HOUR_MS, WEEK_MS};
use serde_json::Value;
use std::path::Path;

#[derive(Clone, Debug, PartialEq)]
pub struct UsageHistory {
    /// 5-hour first, then 7-day. No 5-hour row when the sample has no 5-hour value.
    pub limits: Vec<LimitRow>,
    /// How old the sample is, never negative.
    pub age_ms: i64,
}

/// The newest sample (of `org` when given). `None` when the file is missing or unreadable, or the sample has no percent.
pub fn read(path: &Path, org: Option<&str>, now_ms: i64) -> Option<UsageHistory> {
    from_text(&std::fs::read_to_string(path).ok()?, org, now_ms)
}

pub fn from_text(text: &str, org: Option<&str>, now_ms: i64) -> Option<UsageHistory> {
    let v: Value = serde_json::from_str(text).ok()?;
    let (t, u) = v
        .get("samples")?
        .as_array()?
        .iter()
        .filter(|s| org.is_none_or(|o| s.get("org").and_then(Value::as_str) == Some(o)))
        .filter_map(|s| Some((s.get("t")?.as_f64()? as i64, s.get("u")?)))
        .max_by_key(|(t, _)| *t)?;
    let age_ms = (now_ms - t).max(0);
    // A percent older than its window says nothing about the window now: the row goes.
    let row = |kind: &str, label: &str, key: &str, span: i64| {
        let pct = u.get(key)?.as_f64().filter(|_| age_ms < span)?;
        Some(LimitRow {
            kind: kind.into(),
            label: label.into(),
            pct: js_round(pct) as i64,
            resets_at: None,
            left_ms: None,
            mark: None,
            full_in_ms: None,
            alert: level(pct),
            of_weekly: None,
        })
    };
    let limits: Vec<_> = [
        row("five_hour", "5-hour", "fh", FIVE_HOUR_MS),
        row("seven_day", "7-day", "sd", WEEK_MS),
    ]
    .into_iter()
    .flatten()
    .collect();
    (!limits.is_empty()).then_some(UsageHistory { limits, age_ms })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::limits::Alert;
    use crate::claude::testutil::tmp;

    const ZERO: &str = "00000000-0000-0000-0000-000000000000";
    const NOW: i64 = 1_792_152_000_000;

    fn fixture_path() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("plan-usage-history.json")
    }

    #[test]
    fn reads_the_newest_sample_of_the_fixture_with_its_age() {
        let h = read(&fixture_path(), Some(ZERO), NOW).unwrap();
        assert_eq!(h.age_ms, NOW - 1_792_151_700_000);
        let got: Vec<_> = h
            .limits
            .iter()
            .map(|l| (l.kind.as_str(), l.label.as_str(), l.pct))
            .collect();
        // 2.5 and 41.5 round like JS: up.
        assert_eq!(
            got,
            [("five_hour", "5-hour", 3), ("seven_day", "7-day", 42)]
        );
        for l in &h.limits {
            assert_eq!(
                (l.resets_at.clone(), l.left_ms, l.mark, l.full_in_ms),
                (None, None, None, None)
            );
        }
    }

    #[test]
    fn no_five_hour_row_when_the_sample_has_no_five_hour_value() {
        let other = "11111111-1111-1111-1111-111111111111";
        let h = read(&fixture_path(), Some(other), NOW).unwrap();
        assert_eq!(h.limits.len(), 1);
        assert_eq!(
            (
                h.limits[0].kind.as_str(),
                h.limits[0].pct,
                h.limits[0].alert
            ),
            ("seven_day", 70, Some(Alert::Warn))
        );
        // Without an org, the newest sample of any org wins.
        assert_eq!(read(&fixture_path(), None, NOW).unwrap().limits.len(), 1);
    }

    #[test]
    fn unusable_files_give_none() {
        let t = tmp();
        assert_eq!(read(&t.path().join("missing.json"), None, NOW), None);
        for text in [
            "{",
            "[]",
            r#"{"samples":[]}"#,
            r#"{"samples":[{"t":1,"org":"a","u":{}}]}"#,
            r#"{"samples":[{"t":1,"org":"a","u":{"fh":"x","sd":null}}]}"#,
        ] {
            assert_eq!(from_text(text, None, NOW), None, "{text}");
        }
        assert_eq!(
            from_text(
                r#"{"samples":[{"t":1,"org":"a","u":{"sd":1}}]}"#,
                Some("b"),
                NOW
            ),
            None,
            "org filter"
        );
    }

    #[test]
    fn age_is_never_negative_and_alerts_use_the_raw_percent() {
        let h = from_text(
            &format!(
                r#"{{"samples":[{{"t":{},"org":"a","u":{{"fh":84.5,"sd":59.5}}}}]}}"#,
                NOW + 5000
            ),
            None,
            NOW,
        )
        .unwrap();
        assert_eq!(h.age_ms, 0);
        assert_eq!(
            (h.limits[0].pct, h.limits[0].alert),
            (85, Some(Alert::Warn))
        );
        assert_eq!((h.limits[1].pct, h.limits[1].alert), (60, None));
    }

    #[test]
    fn a_row_expires_with_its_window() {
        const H: i64 = 3_600_000;
        let at = |age: i64| {
            let t = format!(
                r#"{{"samples":[{{"t":{},"org":"a","u":{{"fh":50,"sd":50}}}}]}}"#,
                NOW - age
            );
            from_text(&t, None, NOW)
                .map(|h| h.limits.into_iter().map(|l| l.kind).collect::<Vec<_>>())
        };
        assert_eq!(at(5 * H - 1).unwrap(), ["five_hour", "seven_day"]);
        assert_eq!(at(5 * H).unwrap(), ["seven_day"]);
        assert_eq!(at(168 * H - 1).unwrap(), ["seven_day"]);
        assert_eq!(at(168 * H), None, "no row left");
    }
}
