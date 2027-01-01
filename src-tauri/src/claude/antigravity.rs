//! Antigravity (`agy`) CLI quota reader and local cache.
//! Never reads token files or Keychain entries: invokes only the official `agy usage --json` command
//! and caches its non-secret usage percentages and reset times under `<state_dir>/antigravity-usage/`.
use super::accounts::Account;
use super::limits::{self, AccountLimits, State as LimitState};
use super::real_path;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_OUTPUT_BYTES: usize = 256 * 1024;
/// Minimum interval between automatic background `agy usage` refreshes for one account.
pub const AUTO_REFRESH_MS: i64 = 5 * 60 * 1000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CacheState {
    Ok,
    SignedOut,
    NoCli,
    Unsupported,
    Error,
}

impl CacheState {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::SignedOut => "signed_out",
            Self::NoCli => "no_cli",
            Self::Unsupported => "unsupported",
            Self::Error => "error",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "ok" => Self::Ok,
            "signed_out" => Self::SignedOut,
            "no_cli" => Self::NoCli,
            "unsupported" => Self::Unsupported,
            _ => Self::Error,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsageCache {
    pub at: i64,
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limits_doc: Option<Value>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CachedReading {
    pub state: CacheState,
    pub at: i64,
    pub limits: Option<AccountLimits>,
}

/// Where Lydra caches non-secret Antigravity quota readings for one account id.
pub fn cache_path(state_dir: &Path, id: &str) -> PathBuf {
    state_dir
        .join("antigravity-usage")
        .join(format!("{id}.json"))
}

/// Removes the cached usage file when an account is removed.
pub fn remove_cache(state_dir: &Path, id: &str) {
    let _ = std::fs::remove_file(cache_path(state_dir, id));
}

/// Reads the cached usage file without running any subprocess or network call.
pub fn read_cached(state_dir: &Path, id: &str, now_ms: i64) -> Option<CachedReading> {
    let bytes = std::fs::read(cache_path(state_dir, id)).ok()?;
    let cache: UsageCache = serde_json::from_slice(&bytes).ok()?;
    let state = CacheState::parse(&cache.state);
    let limits = cache
        .limits_doc
        .as_ref()
        .map(|doc| limits::from_text(&doc.to_string(), now_ms))
        .filter(|l| l.state == LimitState::Ok);
    Some(CachedReading {
        state: if state == CacheState::Ok && limits.is_none() {
            CacheState::Error
        } else {
            state
        },
        at: cache.at,
        limits,
    })
}

/// Saves a cache entry atomically. A transient `error` never overwrites an existing `ok` reading.
pub fn save_cache(state_dir: &Path, id: &str, entry: &UsageCache) -> std::io::Result<()> {
    let path = cache_path(state_dir, id);
    if entry.state == CacheState::Error.as_str() {
        if let Ok(prev_bytes) = std::fs::read(&path) {
            if let Ok(prev) = serde_json::from_slice::<UsageCache>(&prev_bytes) {
                if prev.state == CacheState::Ok.as_str() {
                    return Ok(());
                }
            }
        }
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_vec_pretty(entry).map_err(std::io::Error::other)?;
    std::fs::write(&tmp, body)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, &path)
}

/// Locates the `agy` binary in PATH and common user/system folders.
pub fn find_agy(home: &Path) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) { "agy.exe" } else { "agy" };
    let mut dirs: Vec<PathBuf> = vec![home.join(".local").join("bin")];
    #[cfg(not(windows))]
    {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/usr/bin"));
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    dirs.into_iter()
        .map(|d| d.join(exe_name))
        .find(|p| is_executable(p))
}

fn is_executable(path: &Path) -> bool {
    let Ok(md) = std::fs::metadata(path) else {
        return false;
    };
    if !md.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        md.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn family_slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('_') {
            out.push('_');
        }
    }
    out.trim_matches('_').to_string()
}

fn family_name(group_name: Option<&str>, bucket_id: &str) -> String {
    if let Some(raw) = group_name.map(str::trim).filter(|s| !s.is_empty()) {
        let lower = raw.to_ascii_lowercase();
        if let Some(stripped) = lower.strip_suffix(" models") {
            let trimmed = raw[..stripped.len()].trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        return raw.to_string();
    }
    if bucket_id.starts_with("gemini-") {
        "Gemini".into()
    } else if bucket_id.starts_with("3p-") {
        "Claude and GPT".into()
    } else {
        "Antigravity".into()
    }
}

fn valid_reset(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    let dt = chrono::DateTime::parse_from_rfc3339(s).ok()?;
    // Untouched buckets report the Unix epoch (0): their window has not started yet.
    (dt.timestamp_millis() > 0).then(|| s.to_string())
}

/// Parses `agy usage --json` stdout into a non-secret `UsageCache` entry.
pub fn parse_usage_json(stdout: &str, now_ms: i64) -> UsageCache {
    let err = |state: CacheState| UsageCache {
        at: now_ms,
        state: state.as_str().into(),
        limits_doc: None,
    };
    let Ok(doc) = serde_json::from_str::<Value>(stdout.trim()) else {
        return err(CacheState::Error);
    };
    if doc.get("status").and_then(Value::as_str) != Some("SUCCESS") {
        return err(CacheState::Error);
    }
    if doc.pointer("/command/name").and_then(Value::as_str) != Some("usage") {
        return err(CacheState::Error);
    }
    let Some(groups) = doc.pointer("/command/data/groups").and_then(Value::as_array) else {
        return err(CacheState::Error);
    };
    let all_empty = groups
        .iter()
        .all(|g| g.get("buckets").and_then(Value::as_array).is_none_or(Vec::is_empty));
    if all_empty
        && groups.iter().any(|g| {
            g.get("description")
                .and_then(Value::as_str)
                .is_some_and(|d| d.to_ascii_lowercase().contains("contact your administrator for usage details"))
        })
    {
        return err(CacheState::Unsupported);
    }

    struct RawBucket {
        window: &'static str,
        family: String,
        is_gemini: bool,
        pct_used: f64,
        resets_at: Option<String>,
    }

    let mut buckets = vec![];
    for g in groups {
        let gname = g.get("name").and_then(Value::as_str);
        for b in g.get("buckets").and_then(Value::as_array).into_iter().flatten() {
            let Some(frac) = b.get("remaining_fraction").and_then(Value::as_f64) else {
                continue;
            };
            if !frac.is_finite() {
                continue;
            }
            let window = match b.get("window").and_then(Value::as_str) {
                Some("5h") => "5h",
                Some("weekly") => "weekly",
                _ => continue,
            };
            let id = b.get("id").and_then(Value::as_str).unwrap_or_default();
            let family = family_name(gname, id);
            let is_gemini = family.eq_ignore_ascii_case("gemini");
            let pct_used = ((1.0 - frac) * 100.0).clamp(0.0, 100.0);
            let resets_at = valid_reset(b.get("reset_time").and_then(Value::as_str));
            buckets.push(RawBucket {
                window,
                family,
                is_gemini,
                pct_used,
                resets_at,
            });
        }
    }
    if buckets.is_empty() {
        return err(CacheState::Error);
    }

    let has_gemini = buckets.iter().any(|b| b.is_gemini);
    let mut primary_5h = false;
    let mut primary_7d = false;
    let mut rows: Vec<Value> = vec![];

    for b in buckets {
        let make_primary = match b.window {
            "5h" => !primary_5h && (b.is_gemini || !has_gemini),
            "weekly" => !primary_7d && (b.is_gemini || !has_gemini),
            _ => false,
        };
        let (kind, label) = if make_primary {
            if b.window == "5h" {
                primary_5h = true;
                ("five_hour".to_string(), None)
            } else {
                primary_7d = true;
                ("seven_day".to_string(), None)
            }
        } else {
            let slug = family_slug(&b.family);
            let prefix = if b.window == "5h" { "five_hour" } else { "seven_day" };
            let kind = if slug.is_empty() {
                prefix.to_string()
            } else {
                format!("{prefix}_{slug}")
            };
            (kind, Some(b.family))
        };
        let mut row = json!({
            "kind": kind,
            "percentUsed": b.pct_used,
        });
        if let Some(r) = b.resets_at {
            row["resetsAt"] = json!(r);
        }
        if let Some(l) = label {
            row["label"] = json!(l);
        }
        rows.push(row);
    }

    let limits_doc = json!({
        "at": now_ms,
        "plan": "Antigravity",
        "limits": rows,
    });
    if limits::from_text(&limits_doc.to_string(), now_ms).state != LimitState::Ok {
        return err(CacheState::Error);
    }
    UsageCache {
        at: now_ms,
        state: CacheState::Ok.as_str().into(),
        limits_doc: Some(limits_doc),
    }
}

fn read_capped<R: Read + Send + 'static>(mut r: R) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = r.by_ref().take(MAX_OUTPUT_BYTES as u64).read_to_end(&mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    })
}

/// Runs `agy usage --json` for one Antigravity account without reading any token files directly.
pub fn probe_account(agy: &Path, data_dir: &Path, is_default: bool, now_ms: i64) -> UsageCache {
    let mut cmd = Command::new(agy);
    cmd.args(["usage", "--json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    if !is_default {
        cmd.env("HOME", data_dir)
            .env("USERPROFILE", data_dir)
            .env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1")
            .env("AGY_ACP_FORCE_FILE_STORAGE", "1");
        if std::env::var_os("SSH_CONNECTION").is_none() {
            cmd.env("SSH_CONNECTION", "127.0.0.1 0 127.0.0.1 0");
        }
    }
    let Ok(mut child) = cmd.spawn() else {
        return UsageCache {
            at: now_ms,
            state: CacheState::Error.as_str().into(),
            limits_doc: None,
        };
    };
    let out_h = child.stdout.take().map(read_capped);
    let err_h = child.stderr.take().map(read_capped);
    let deadline = Instant::now() + PROBE_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(50));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let stdout = out_h.and_then(|h| h.join().ok()).unwrap_or_default();
    let stderr = err_h.and_then(|h| h.join().ok()).unwrap_or_default();
    let Some(status) = status else {
        return UsageCache {
            at: now_ms,
            state: CacheState::Error.as_str().into(),
            limits_doc: None,
        };
    };
    if status.success() {
        return parse_usage_json(&stdout, now_ms);
    }
    let low = format!("{stderr}\n{stdout}").to_ascii_lowercase();
    let state = if low.contains("please sign in") || low.contains("authentication required") {
        CacheState::SignedOut
    } else if low.contains("unexpected argument \"usage\"") || low.contains("unknown command \"usage\"") {
        CacheState::Unsupported
    } else {
        CacheState::Error
    };
    UsageCache {
        at: now_ms,
        state: state.as_str().into(),
        limits_doc: None,
    }
}

/// Refreshes cached usage for every Antigravity account whose reading is missing or older than `min_age_ms`.
/// Returns true if any account was probed.
pub fn refresh_accounts(
    state_dir: &Path,
    accounts: &[Account],
    home: &Path,
    now_ms: i64,
    min_age_ms: i64,
) -> bool {
    let agy_accounts: Vec<&Account> = accounts.iter().filter(|a| a.is_antigravity()).collect();
    if agy_accounts.is_empty() {
        return false;
    }
    let agy = find_agy(home);
    let mut probed = false;
    for a in agy_accounts {
        if min_age_ms > 0 {
            if let Some(prev) = read_cached(state_dir, &a.id, now_ms) {
                if now_ms.saturating_sub(prev.at) < min_age_ms {
                    continue;
                }
            }
        }
        probed = true;
        let is_default = real_path(&a.data_dir) == real_path(home);
        let entry = match &agy {
            Some(bin) => probe_account(bin, &a.data_dir, is_default, now_ms),
            None => UsageCache {
                at: now_ms,
                state: CacheState::NoCli.as_str().into(),
                limits_doc: None,
            },
        };
        let _ = save_cache(state_dir, &a.id, &entry);
    }
    probed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::tmp;

    const NOW: i64 = 1_798_660_000_000;

    #[test]
    fn parses_agy_usage_json_with_primary_and_secondary_groups() {
        let sample = json!({
            "status": "SUCCESS",
            "command": {
                "name": "usage",
                "data": {
                    "groups": [
                        {
                            "name": "Gemini models",
                            "buckets": [
                                {
                                    "id": "gemini-5h",
                                    "window": "5h",
                                    "remaining_fraction": 0.99,
                                    "reset_time": "2099-01-01T05:00:00Z"
                                },
                                {
                                    "id": "gemini-weekly",
                                    "window": "weekly",
                                    "remaining_fraction": 0.32,
                                    "reset_time": "2099-01-05T00:00:00Z"
                                }
                            ]
                        },
                        {
                            "name": "Claude and GPT models",
                            "buckets": [
                                {
                                    "id": "3p-weekly",
                                    "window": "weekly",
                                    "remaining_fraction": 0.75,
                                    "reset_time": "1970-01-01T00:00:00Z"
                                }
                            ]
                        }
                    ]
                }
            }
        });
        let cached = parse_usage_json(&sample.to_string(), NOW);
        assert_eq!(cached.state, "ok");
        let parsed = limits::from_text(&cached.limits_doc.unwrap().to_string(), NOW);
        assert_eq!(parsed.state, LimitState::Ok);
        assert_eq!(parsed.plan.as_deref(), Some("Antigravity"));
        let rows: Vec<_> = parsed
            .limits
            .iter()
            .map(|r| (r.kind.as_str(), r.label.as_str(), r.pct, r.resets_at.is_some()))
            .collect();
        assert_eq!(
            rows,
            [
                ("five_hour", "5-hour", 1, true),
                ("seven_day_claude_and_gpt", "Claude and GPT 7-day", 25, false),
                ("seven_day", "7-day", 68, true),
            ]
        );
    }

    #[test]
    fn managed_account_without_buckets_is_unsupported() {
        let sample = json!({
            "status": "SUCCESS",
            "command": {
                "name": "usage",
                "data": {
                    "groups": [{
                        "name": "Enterprise",
                        "description": "Please contact your administrator for usage details.",
                        "buckets": []
                    }]
                }
            }
        });
        assert_eq!(parse_usage_json(&sample.to_string(), NOW).state, "unsupported");
    }

    #[test]
    fn transient_error_does_not_overwrite_ok_cache() {
        let t = tmp();
        let ok = UsageCache {
            at: NOW - 10_000,
            state: "ok".into(),
            limits_doc: Some(json!({
                "at": NOW - 10_000,
                "plan": "Antigravity",
                "limits": [{"kind": "five_hour", "percentUsed": 10}]
            })),
        };
        save_cache(t.path(), "agy-1", &ok).unwrap();
        let err = UsageCache { at: NOW, state: "error".into(), limits_doc: None };
        save_cache(t.path(), "agy-1", &err).unwrap();
        let got = read_cached(t.path(), "agy-1", NOW).unwrap();
        assert_eq!(got.state, CacheState::Ok);
        assert_eq!(got.limits.unwrap().limits[0].pct, 10);
    }

    #[cfg(unix)]
    #[test]
    fn probe_account_reads_fake_agy_cli_and_isolates_non_default_home() {
        use std::os::unix::fs::PermissionsExt;
        let t = tmp();
        let fake = t.path().join("agy");
        let prof = t.path().join("profile");
        std::fs::create_dir_all(&prof).unwrap();
        std::fs::write(
            &fake,
            r#"#!/bin/sh
if [ "$1" = "usage" ] && [ "$2" = "--json" ]; then
  if [ "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" = "1" ] && [ "$HOME" = "$EXPECTED_HOME" ]; then
    echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.8,"reset_time":"2099-01-01T05:00:00Z"},{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.5,"reset_time":"2099-01-05T00:00:00Z"}]}]}}}'
    exit 0
  fi
  echo "Error: Please sign in to view account usage." >&2
  exit 1
fi
exit 2
"#,
        )
        .unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();

        // Default run: does not set AGY_CLI_FORCE_FILE_TOKEN_STORAGE -> fake returns Please sign in
        let signed_out = probe_account(&fake, &prof, true, NOW);
        assert_eq!(signed_out.state, "signed_out");

        // Isolated run with matching HOME -> fake returns usage JSON
        let fake_iso = t.path().join("agy-iso");
        std::fs::write(
            &fake_iso,
            format!(
                r#"#!/bin/sh
if [ "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" = "1" ] && [ "$HOME" = "{}" ]; then
  echo '{{"status":"SUCCESS","command":{{"name":"usage","data":{{"groups":[{{"name":"Gemini models","buckets":[{{"id":"gemini-5h","window":"5h","remaining_fraction":0.8,"reset_time":"2099-01-01T05:00:00Z"}},{{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.5,"reset_time":"2099-01-05T00:00:00Z"}}]}}]}}}}}}'
  exit 0
fi
exit 1
"#,
                prof.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&fake_iso, std::fs::Permissions::from_mode(0o755)).unwrap();
        let ok = probe_account(&fake_iso, &prof, false, NOW);
        assert_eq!(ok.state, "ok");
        let parsed = limits::from_text(&ok.limits_doc.unwrap().to_string(), NOW);
        assert_eq!(parsed.limits.iter().map(|l| l.pct).collect::<Vec<_>>(), [20, 50]);
    }
}
