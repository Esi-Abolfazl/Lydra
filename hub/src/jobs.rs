//! Job spec (`job.json`), run state (`state.json`) and the checks on add.
//! lydrad is the only writer of both files.
use crate::store::{write_atomic, Store};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

pub const MIN_EVERY_SECS: u64 = 60;
pub const DEFAULT_TIMEOUT: u64 = 3600;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Pending,
    Enabled,
    Disabled,
}

/// Exactly one of `every` or `at`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Schedule {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub every: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<Vec<String>>,
    /// ISO weekdays, 1 is Monday. Only with `at`; empty or missing means every day.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weekdays: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub v: u32,
    pub name: String,
    pub schedule: Schedule,
    pub cmd: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default = "default_timeout")]
    pub timeout_secs: u64,
    pub state: JobState,
    pub created_by: String,
}

fn default_timeout() -> u64 {
    DEFAULT_TIMEOUT
}

/// `state.json`. Times are RFC 3339 UTC.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunState {
    pub last_run_at: Option<String>,
    /// `0`, `1`, ..., `signal:N`, `timeout`, `stopped`, `interrupted` or `spawn:<kind>`.
    pub last_exit: Option<String>,
    pub next_run_at: Option<String>,
    /// Set when lydrad shut down while the run was going; cleared by the next run.
    pub interrupted: bool,
}

pub fn valid_name(n: &str) -> bool {
    let b = n.as_bytes();
    !b.is_empty()
        && b.len() <= 40
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// `30s`, `30m`, `4h`, `1d` to seconds, at least one minute.
pub fn parse_every(s: &str) -> Result<u64, String> {
    let (num, unit) = s.split_at(s.len().saturating_sub(1));
    let n: u64 = num.parse().map_err(|_| "every: use 30m, 4h or 1d")?;
    let mul = match unit {
        "s" => 1,
        "m" => 60,
        "h" => 3600,
        "d" => 86400,
        _ => return Err("every: use 30m, 4h or 1d".into()),
    };
    let secs = n.checked_mul(mul).ok_or("every: too large")?;
    if secs < MIN_EVERY_SECS {
        return Err("every: at least 1m".into());
    }
    Ok(secs)
}

/// `HH:MM` to (hour, minute).
pub fn parse_at(s: &str) -> Result<(i8, i8), String> {
    let bad = || "at: use HH:MM".to_string();
    let (h, m) = s.split_once(':').ok_or_else(bad)?;
    if h.len() != 2 || m.len() != 2 {
        return Err(bad());
    }
    let (h, m): (i8, i8) = (h.parse().map_err(|_| bad())?, m.parse().map_err(|_| bad())?);
    if !(0..24).contains(&h) || !(0..60).contains(&m) {
        return Err(bad());
    }
    Ok((h, m))
}

impl Job {
    pub fn validate(&self) -> Result<(), String> {
        if !valid_name(&self.name) {
            return Err("name: use a-z, 0-9 and -, at most 40 characters".into());
        }
        match self.cmd.first() {
            Some(p) if p.starts_with('/') && self.cmd.iter().all(|a| !a.contains('\0')) => {}
            _ => return Err("cmd: the program must be an absolute path".into()),
        }
        if self.timeout_secs == 0 {
            return Err("timeoutSecs: at least 1".into());
        }
        if let Some(c) = &self.cwd {
            if !c.starts_with('/') {
                return Err("cwd: must be an absolute path".into());
            }
        }
        let s = &self.schedule;
        match (&s.every, &s.at) {
            (Some(e), None) if s.weekdays.is_none() => parse_every(e).map(|_| ()),
            (None, Some(at)) if !at.is_empty() => {
                at.iter().try_for_each(|t| parse_at(t).map(|_| ()))?;
                match &s.weekdays {
                    Some(w) if w.iter().any(|d| !(1..=7).contains(d)) => {
                        Err("weekdays: 1 (Monday) to 7 (Sunday)".into())
                    }
                    _ => Ok(()),
                }
            }
            _ => Err("schedule: give either every, or at (with optional weekdays)".into()),
        }
    }

    pub fn load(store: &Store, name: &str) -> Option<Job> {
        if !valid_name(name) {
            return None;
        }
        let s = std::fs::read_to_string(store.job_dir(name).join("job.json")).ok()?;
        serde_json::from_str(&s).ok()
    }

    pub fn save(&self, store: &Store) -> std::io::Result<()> {
        // Fails when the job dir is gone: a removed job must not come back (`add_job` makes the dir).
        write_atomic(
            &store.job_dir(&self.name).join("job.json"),
            &serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?,
        )
    }

    pub fn list(store: &Store) -> Vec<Job> {
        let Ok(rd) = std::fs::read_dir(store.jobs_dir()) else {
            return vec![];
        };
        let mut v: Vec<Job> = rd
            .filter_map(|e| Job::load(store, e.ok()?.file_name().to_str()?))
            .collect();
        v.sort_by(|a, b| a.name.cmp(&b.name));
        v
    }
}

impl RunState {
    pub fn load(store: &Store, name: &str) -> RunState {
        std::fs::read_to_string(store.job_dir(name).join("state.json"))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, store: &Store, name: &str) -> std::io::Result<()> {
        write_atomic(
            &store.job_dir(name).join("state.json"),
            &serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?,
        )
    }
}

/// Protected folders under `home` (ADR 0002). Lydra never reads them; this only warns.
const PROTECTED: [&str; 7] = [
    "Desktop",
    "Documents",
    "Downloads",
    "Pictures",
    "Movies",
    "Music",
    "Library/Mobile Documents",
];

/// True when `p` lies in a protected folder under `home`. The window uses it before reading
/// an adopted job's log, so Lydra itself never triggers a folder prompt.
pub fn is_protected(p: &Path, home: &Path) -> bool {
    // APFS ignores case, so compare lowercased.
    let low = |p: &Path| std::path::PathBuf::from(p.to_string_lossy().to_lowercase());
    let p = low(p);
    PROTECTED.iter().any(|d| p.starts_with(low(&home.join(d))))
}

/// A warning when cmd, args or cwd point into a protected folder.
pub fn protected_warning(job: &Job, home: &Path) -> Option<String> {
    let hit = job
        .cmd
        .iter()
        .map(String::as_str)
        .chain(job.cwd.as_deref())
        .any(|p| is_protected(Path::new(p), home));
    if !hit {
        return None;
    }
    Some(
        "this job touches a protected folder (Desktop, Documents, Downloads, Pictures, Movies, Music or iCloud Drive). \
         macOS may block it; grant the job's own program access in System Settings, Privacy & Security"
            .into(),
    )
}
