use chrono::{DateTime, Duration, NaiveDateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::ops::Bound;
use std::path::Path;

const STAMP: &str = "%Y%m%dT%H%M%SZ";
const MAX_BYTES: u64 = 1_000_000;
const KEEP_LINES: usize = 2000;
/// Trim goes below the limit, so the next notices append again instead of each rewriting the file.
const TRIM_BYTES: usize = 800_000;

/// One `history.jsonl` line (Contract, `"v":1`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entry {
    pub v: u32,
    pub id: String,
    pub ts: String,
    pub host: String,
    pub source: String,
    pub title: String,
    pub message: String,
    pub open_path: Option<String>,
    /// Longer text the owner sees when they open the notification.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<String>,
    /// `error`, `success`, `warning` or `info`; absent means info.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level: Option<String>,
    /// The failed job run this notice reports, for the app to lay out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<JobRun>,
    /// Channel name to `ok` or `error:<kind>`; `fallback` to `desktop:ok` or `desktop:error:<kind>`; `skipped:level:<warn|error>` when the channel's level filter held it back (older entries: `skipped:level`).
    pub delivered: BTreeMap<String, String>,
    /// The rule key the channel exceptions matched (`job.<name>` for a job's notices), so
    /// the window never re-derives it. Absent on entries from before channel defaults.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    /// Channel name to why it was picked: `default` or `on`. Absent on entries from before channel defaults (ADR 0004).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub routed: BTreeMap<String, String>,
    /// Who sent it; `None` for lydrad's own notices and entries from before 0.3.0.
    #[serde(default, rename = "addedBy", skip_serializing_if = "Option::is_none")]
    pub added_by: Option<crate::auth::Origin>,
    /// Set on a copy relayed from another machine. The original stays on that machine.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<Via>,
}

/// Where a relayed notification comes from: the name the owner gave the machine, and its ID there.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Via {
    pub host: String,
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobRun {
    /// The job's name, shown as the notice's title in the app.
    #[serde(default)]
    pub job: String,
    pub command: String,
    /// The `RunState` exit value: `3`, `timeout`, `signal:9`, `spawn:NotFound`.
    pub exit: String,
    pub ran_secs: u64,
    pub output: Vec<OutLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutLine {
    pub text: String,
    pub err: bool,
}

pub const LEVELS: [&str; 4] = ["error", "success", "warning", "info"];

/// Parses `YYYYMMDDTHHMMSSZ-xxxx` into its second and 4-hex suffix.
pub(crate) fn parse_id(id: &str) -> Option<(DateTime<Utc>, u16)> {
    let (stamp, suffix) = id.split_once('-')?;
    let t = NaiveDateTime::parse_from_str(stamp, STAMP).ok()?.and_utc();
    Some((t, u16::from_str_radix(suffix, 16).ok()?))
}

/// The next ID after `last`. lydrad is the only writer, so it goes after the last ID:
/// IDs sort by time even inside one second, and a clock set back never makes one go down.
pub fn next_id(now: DateTime<Utc>, last: Option<&str>) -> String {
    let now = DateTime::from_timestamp(now.timestamp(), 0).unwrap_or(now);
    let (t, n) = match last.and_then(parse_id) {
        Some((lt, ln)) if lt >= now => match ln.checked_add(1) {
            Some(n) => (lt, n),
            None => (lt + Duration::seconds(1), 0),
        },
        _ => (now, 0),
    };
    format!("{}-{:04x}", t.format(STAMP), n)
}

/// The highest ID among lines that parse. Appends can land out of ID order and the
/// last line can be torn, so neither the file order nor the last line is enough.
pub fn last_id(path: &Path) -> Option<String> {
    let s = std::fs::read_to_string(path).ok()?;
    s.lines().filter_map(|l| serde_json::from_str::<Entry>(l).ok()).map(|e| e.id).max()
}

/// A new entry with the next ID after `last`. It is not stored until `append`.
pub fn new_entry(
    last: Option<&str>,
    now: DateTime<Utc>,
    host: &str,
    source: &str,
    title: &str,
    message: &str,
    open_path: Option<String>,
    details: Option<String>,
) -> Entry {
    let id = next_id(now, last);
    let ts = parse_id(&id).map_or(now, |p| p.0);
    Entry {
        v: 1,
        id,
        ts: ts.format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        host: host.to_string(),
        source: source.to_string(),
        title: title.to_string(),
        message: message.to_string(),
        open_path,
        details,
        level: None,
        run: None,
        delivered: BTreeMap::new(),
        routed: BTreeMap::new(),
        rule: None,
        added_by: None,
        via: None,
    }
}

/// Appends one line (file mode 600), then trims past 1 MB to the newest entries by ID: at most 2000 and 800 KB.
/// Concurrent notifies can append out of ID order, so readers and trim sort by ID.
pub fn append(path: &Path, e: &Entry) -> io::Result<()> {
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).read(true).append(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let mut f = opts.open(path)?;
    let mut line = serde_json::to_string(e).map_err(io::Error::other)?;
    line.push('\n');
    // A torn last line (crash mid-write) must not swallow this entry.
    if f.metadata()?.len() > 0 {
        let mut last = [0u8; 1];
        f.seek(SeekFrom::End(-1))?;
        f.read_exact(&mut last)?;
        if last[0] != b'\n' {
            line.insert(0, '\n');
        }
    }
    f.write_all(line.as_bytes())?;
    f.sync_all()?;
    if f.metadata()?.len() > MAX_BYTES {
        trim(path)?;
    }
    Ok(())
}

/// Deletes the lines whose ID is in `ids`; lines that do not parse stay as they are.
pub fn remove(path: &Path, ids: &BTreeSet<String>) -> io::Result<usize> {
    let s = match std::fs::read_to_string(path) {
        Ok(s) => s,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(e),
    };
    let (mut out, mut n) = (String::new(), 0);
    for l in s.lines() {
        if serde_json::from_str::<Entry>(l).is_ok_and(|e| ids.contains(&e.id)) {
            n += 1;
        } else {
            out.push_str(l);
            out.push('\n');
        }
    }
    if n > 0 {
        crate::store::write_atomic(path, out.as_bytes())?;
    }
    Ok(n)
}

fn trim(path: &Path) -> io::Result<()> {
    let s = std::fs::read_to_string(path)?;
    let mut lines: Vec<(String, &str)> = s
        .lines()
        .filter_map(|l| Some((serde_json::from_str::<Entry>(l).ok()?.id, l)))
        .collect();
    lines.sort_by(|a, b| a.0.cmp(&b.0));
    let mut size = 0;
    let fit = lines.iter().rev().take_while(|(_, l)| {
        size += l.len() + 1;
        size <= TRIM_BYTES
    });
    // The newest entry always stays: IDs continue from it.
    let n = fit.count().clamp(1, KEEP_LINES).min(lines.len());
    let keep = &lines[lines.len() - n..];
    let mut out = String::new();
    for (_, l) in keep {
        out.push_str(l);
        out.push('\n');
    }
    crate::store::write_atomic(path, out.as_bytes())
}

/// Lines with an ID greater than `after` (all when `None`) and inside `bound`.
/// A trimmed `after` still pages.
pub fn read_after(path: &Path, after: Option<&str>, bound: Bound<String>) -> io::Result<Vec<Entry>> {
    let s = match std::fs::read_to_string(path) {
        Ok(s) => s,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e),
    };
    let mut v: Vec<Entry> = s
        .lines()
        .filter_map(|l| serde_json::from_str::<Entry>(l).ok())
        .filter(|e| after.is_none_or(|a| e.id.as_str() > a))
        .filter(|e| match &bound {
            Bound::Excluded(b) => e.id < *b,
            Bound::Included(b) => e.id <= *b,
            Bound::Unbounded => true,
        })
        .collect();
    v.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remove_drops_only_named_ids_and_keeps_unparsable_lines() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("history.jsonl");
        let now = Utc::now();
        let a = new_entry(None, now, "h", "s", "a", "", None, None);
        let b = new_entry(Some(&a.id), now, "h", "s", "b", "", None, None);
        append(&p, &a).unwrap();
        std::fs::OpenOptions::new().append(true).open(&p).unwrap().write_all(b"torn{\n").unwrap();
        append(&p, &b).unwrap();
        let n = remove(&p, &BTreeSet::from([a.id.clone(), "x".into()])).unwrap();
        let s = std::fs::read_to_string(&p).unwrap();
        assert_eq!(n, 1);
        assert!(s.contains("torn{") && s.contains(&b.id) && !s.contains(&a.id));
    }
}
