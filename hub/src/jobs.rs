//! Job spec (`job.json`), run state (`state.json`) and the checks on add.
//! lydrad is the only writer of both files.
use crate::auth::Origin;
use crate::store::{write_atomic, Store};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::Path;
use unicode_general_category::{get_general_category, GeneralCategory};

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
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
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
    /// `None` on jobs from before 0.3.0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added_by: Option<Origin>,
    /// The app of the last approved change, or the owner after an owner edit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed_by: Option<Origin>,
}

/// `change.json`: a pending change, an agent's edit on an approved job (ADR 0002). The
/// scheduler and runner never open it; only the owner's approve copies it into `job.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub v: u32,
    /// The full new spec. Its `state` is ignored: approving keeps the job's state.
    pub job: Job,
    pub added_by: Option<Origin>,
    /// SHA-256 of the `job.json` it was made from. A later Turn off or Enable keeps it valid.
    pub base_hash: String,
    pub created: String,
}

impl Change {
    fn path(store: &Store, name: &str) -> std::path::PathBuf {
        store.job_dir(name).join("change.json")
    }

    /// The change and the SHA-256 of its file, the hash the owner approves.
    pub fn load(store: &Store, name: &str) -> Option<(Change, String)> {
        if !valid_name(name) {
            return None;
        }
        read_hashed(&Change::path(store, name))
    }

    pub fn save(&self, store: &Store) -> std::io::Result<()> {
        write_atomic(
            &Change::path(store, &self.job.name),
            &serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?,
        )
    }

    pub fn exists(store: &Store, name: &str) -> bool {
        Change::path(store, name).exists()
    }

    /// True when there was one.
    pub fn remove(store: &Store, name: &str) -> std::io::Result<bool> {
        match std::fs::remove_file(Change::path(store, name)) {
            Ok(()) => Ok(true),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e),
        }
    }
}

/// Reads a file once: the parsed value and the SHA-256 of those same bytes, so what the
/// owner sees and the hash they approve can never come from two reads.
fn read_hashed<T: serde::de::DeserializeOwned>(path: &Path) -> Option<(T, String)> {
    let b = std::fs::read(path).ok()?;
    Some((serde_json::from_slice(&b).ok()?, hash_of(&b)))
}

fn hash_of(b: &[u8]) -> String {
    crate::auth::hex(&Sha256::digest(b))
}

/// Control, format (bidi overrides, zero-width space) and line break characters: unseen on screen.
fn is_hidden(c: char) -> bool {
    use GeneralCategory::{Control, Format, LineSeparator, ParagraphSeparator};
    matches!(get_general_category(c), Control | Format | LineSeparator | ParagraphSeparator)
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
    /// Runs that started in the last 24 hours, oldest first.
    pub recent: Vec<RunRecord>,
}

/// One finished run: `at` is the start time, `exit` has the values of `last_exit`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RunRecord {
    pub at: String,
    pub exit: String,
    pub manual: bool,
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
            // Persian folder names need the zero-width non-joiner, emoji the joiner. The window shows both as text.
            if c.chars().any(|x| is_hidden(x) && !matches!(x, '\u{200c}' | '\u{200d}')) {
                return Err("cwd: remove the control or invisible characters".into());
            }
        }
        if self.env.keys().any(|k| k.chars().any(is_hidden)) {
            return Err("env: remove the control or invisible characters from the names".into());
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
        Job::load_hashed(store, name).map(|(j, _)| j)
    }

    /// The job and the SHA-256 of the `job.json` it was parsed from: the spec the owner approves.
    pub fn load_hashed(store: &Store, name: &str) -> Option<(Job, String)> {
        if !valid_name(name) {
            return None;
        }
        read_hashed(&store.job_dir(name).join("job.json"))
    }

    pub fn save(&self, store: &Store) -> std::io::Result<()> {
        // Fails when the job dir is gone: a removed job must not come back (`add_job` makes the dir).
        write_atomic(&store.job_dir(&self.name).join("job.json"), &self.to_file()?)
    }

    /// The bytes of `job.json`.
    fn to_file(&self) -> std::io::Result<Vec<u8>> {
        serde_json::to_vec_pretty(self).map_err(std::io::Error::other)
    }

    /// The `job.json` hash this job had in the other approved state. None for a pending job.
    pub fn hash_in_other_state(&self) -> Option<String> {
        let state = match self.state {
            JobState::Enabled => JobState::Disabled,
            JobState::Disabled => JobState::Enabled,
            JobState::Pending => return None,
        };
        Some(hash_of(&Job { state, ..self.clone() }.to_file().ok()?))
    }

    pub fn list(store: &Store) -> Vec<(Job, String)> {
        let Ok(rd) = std::fs::read_dir(store.jobs_dir()) else {
            return vec![];
        };
        let mut v: Vec<(Job, String)> = rd
            .filter_map(|e| Job::load_hashed(store, e.ok()?.file_name().to_str()?))
            .collect();
        v.sort_by(|a, b| a.0.name.cmp(&b.0.name));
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
