//! Adopted launchd jobs: owner-picked labels that Lydra shows and can start or stop.
//! Lydra never writes, loads, unloads, boots out or removes a plist. It never keeps `EnvironmentVariables`
//! or any `launchctl print` line outside the four it parses.
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Adopted {
    pub label: String,
    pub program: Vec<String>,
    pub schedule: Option<String>,
    pub stdout_path: Option<PathBuf>,
    pub stderr_path: Option<PathBuf>,
    pub loaded: bool,
    pub state: Option<String>,
    pub pid: Option<u32>,
    pub last_exit: Option<i32>,
    pub runs: Option<u64>,
    pub error: Option<String>,
}

/// Labels the owner can pick from: `*.plist` files in `agents_dir` whose `Label` equals the file name, sorted.
/// launchctl targets the Label, so a file named otherwise is left out rather than aimed at the wrong service.
#[cfg(target_os = "macos")]
pub fn candidates(agents_dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(agents_dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if p.extension()? != "plist" {
                return None;
            }
            let stem = p.file_stem()?.to_str()?.to_string();
            let label = plist_json(&p).ok()?.get("Label")?.as_str()?.to_string();
            (label == stem).then_some(stem)
        })
        .collect();
    v.sort();
    v
}

/// The first label in `labels` the owner may not pick. An adopted label stays allowed without its plist,
/// so a deleted plist never blocks a change to the other labels.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn refused<'a>(labels: &'a [String], adopted: &[String], candidates: &[String]) -> Option<&'a String> {
    labels.iter().find(|l| !candidates.contains(l) && !adopted.contains(l))
}

/// `(state, pid, last exit code, runs)` from the top-level lines (one leading tab) of `launchctl print`.
/// Every other line may hold environment values and is dropped unread.
pub fn parse_print(text: &str) -> (Option<String>, Option<u32>, Option<i32>, Option<u64>) {
    let (mut state, mut pid, mut exit, mut runs) = (None, None, None, None);
    for line in text.lines() {
        let Some(l) = line.strip_prefix('\t') else {
            continue;
        };
        if l.starts_with(char::is_whitespace) {
            continue;
        }
        if let Some(v) = l.strip_prefix("state = ") {
            state = Some(v.trim().to_string());
        } else if let Some(v) = l.strip_prefix("pid = ") {
            pid = v.trim().parse().ok();
        } else if let Some(v) = l.strip_prefix("last exit code = ") {
            exit = v.trim().parse().ok();
        } else if let Some(v) = l.strip_prefix("runs = ") {
            runs = v.trim().parse().ok();
        }
    }
    (state, pid, exit, runs)
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn plain_schedule(j: &serde_json::Value) -> Option<String> {
    let mut parts = vec![];
    if let Some(n) = j.get("StartInterval").and_then(|v| v.as_u64()) {
        parts.push(match n {
            n if n % 3600 == 0 => format!("every {}h", n / 3600),
            n if n % 60 == 0 => format!("every {} min", n / 60),
            n => format!("every {n} s"),
        });
    }
    if let Some(c) = j.get("StartCalendarInterval") {
        let one = |d: &serde_json::Value| {
            let g = |k: &str| d.get(k).and_then(|v| v.as_u64());
            match (g("Hour"), g("Minute")) {
                (Some(h), m) => format!("at {h:02}:{:02}", m.unwrap_or(0)),
                (None, Some(m)) => format!("at minute {m} of every hour"),
                _ => "on a calendar schedule".to_string(),
            }
        };
        match c.as_array() {
            Some(a) if a.len() == 1 => parts.push(one(&a[0])),
            Some(a) => parts.push(format!("{} calendar times", a.len())),
            None => parts.push(one(c)),
        }
    }
    let keep = j
        .get("KeepAlive")
        .is_some_and(|v| v.as_bool().unwrap_or(v.is_object()));
    if keep {
        parts.push("kept running".into());
    }
    if j.get("RunAtLoad").and_then(|v| v.as_bool()) == Some(true) {
        parts.push("runs at login".into());
    }
    (!parts.is_empty()).then(|| parts.join(", "))
}

/// Same rule for every label we pass to launchctl.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn safe_label(label: &str) -> bool {
    !label.is_empty()
        && label
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

#[cfg(target_os = "macos")]
fn target(label: &str) -> String {
    // SAFETY: getuid has no arguments and cannot fail.
    format!("gui/{}/{label}", unsafe { libc::getuid() })
}

#[cfg(target_os = "macos")]
fn plist_json(file: &Path) -> Result<serde_json::Value, String> {
    let out = std::process::Command::new("plutil")
        .args(["-convert", "json", "-o", "-"])
        .arg(file)
        .output()
        .map_err(|e| format!("Could not run plutil: {e}"))?;
    if !out.status.success() {
        return Err("Could not read the plist.".into());
    }
    serde_json::from_slice(&out.stdout).map_err(|_| "The plist is not valid.".to_string())
}

#[cfg(target_os = "macos")]
fn read_plist(file: &Path, a: &mut Adopted) -> Result<(), String> {
    // Only the listed keys are copied out; EnvironmentVariables is never touched.
    let j = plist_json(file)?;
    if j.get("Label").and_then(|v| v.as_str()) != Some(a.label.as_str()) {
        return Err("The plist's Label differs from its file name.".into());
    }
    let s = |k: &str| j.get(k).and_then(|v| v.as_str()).map(String::from);
    a.program = match j.get("ProgramArguments").and_then(|v| v.as_array()) {
        Some(v) => v
            .iter()
            .filter_map(|x| x.as_str().map(String::from))
            .collect(),
        None => s("Program").into_iter().collect(),
    };
    a.schedule = plain_schedule(&j);
    a.stdout_path = s("StandardOutPath").map(PathBuf::from);
    a.stderr_path = s("StandardErrorPath").map(PathBuf::from);
    Ok(())
}

/// Details of each adopted label. A failure on one label lands in its `error`; the others still load.
#[cfg(target_os = "macos")]
pub fn describe(agents_dir: &Path, labels: &[String]) -> Vec<Adopted> {
    labels
        .iter()
        .map(|l| {
            let mut a = Adopted {
                label: l.clone(),
                ..Default::default()
            };
            if !safe_label(l) {
                a.error = Some("The label has characters Lydra does not allow.".into());
                return a;
            }
            if let Err(e) = read_plist(&agents_dir.join(format!("{l}.plist")), &mut a) {
                a.error = Some(e);
                return a;
            }
            match std::process::Command::new("launchctl")
                .arg("print")
                .arg(target(l))
                .output()
            {
                Ok(o) if o.status.success() => {
                    a.loaded = true;
                    (a.state, a.pid, a.last_exit, a.runs) =
                        parse_print(&String::from_utf8_lossy(&o.stdout));
                }
                Ok(_) => {}
                Err(e) => a.error = Some(format!("Could not run launchctl: {e}")),
            }
            a
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn launchctl(args: &[&str], label: &str, adopted: &[String]) -> Result<(), String> {
    if !safe_label(label) || !adopted.iter().any(|a| a == label) {
        return Err("That job is not adopted.".into());
    }
    let ok = std::process::Command::new("launchctl")
        .args(args)
        .arg(target(label))
        .output()
        .map_err(|e| format!("Could not run launchctl: {e}"))?
        .status
        .success();
    ok.then_some(())
        .ok_or_else(|| "launchd refused the request.".into())
}

/// Start the job now.
#[cfg(target_os = "macos")]
pub fn run(label: &str, adopted: &[String]) -> Result<(), String> {
    launchctl(&["kickstart"], label, adopted)
}

/// Ask the job to stop (SIGTERM).
#[cfg(target_os = "macos")]
pub fn stop(label: &str, adopted: &[String]) -> Result<(), String> {
    launchctl(&["kill", "SIGTERM"], label, adopted)
}

/// The last `n` lines of the job's stdout and stderr logs (one file when both name it). A log inside a protected
/// folder is never opened: Lydra would trigger a folder prompt in its own name (ADR 0002).
pub fn log_tail(a: &Adopted, home: &Path, n: usize) -> Result<Vec<String>, String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut paths: Vec<&PathBuf> = a.stdout_path.iter().chain(a.stderr_path.iter()).collect();
    paths.dedup();
    if paths.is_empty() {
        return Err("This launchd job writes no log file.".into());
    }
    let split = paths.len() > 1;
    let per = if split { n / 2 } else { n };
    let mut lines = vec![];
    for (i, p) in paths.into_iter().enumerate() {
        // Resolve links first so a symlink cannot point a log into a protected folder.
        let p = &match std::fs::canonicalize(p) {
            Ok(c) => c,
            // A job that has not logged yet: nothing to show, and nothing is opened.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err("The log file cannot be read.".into()),
        };
        if hub::jobs::is_protected(p, home) {
            return Err("The log is in a protected folder, so Lydra does not open it.".into());
        }
        let Ok(mut f) = std::fs::File::open(p) else { continue };
        // Only the end of the file: logs that never rotate can be large.
        let len = f.metadata().map(|m| m.len()).unwrap_or(0);
        let _ = f.seek(SeekFrom::Start(len.saturating_sub(64 * 1024)));
        let mut buf = vec![];
        let _ = f.read_to_end(&mut buf);
        let mut block: Vec<String> = String::from_utf8_lossy(&buf).lines().map(String::from).collect();
        let block = block.split_off(block.len().saturating_sub(per));
        if split {
            lines.push(if i == 0 { "stdout:" } else { "stderr:" }.into());
        }
        lines.extend(block);
    }
    Ok(lines)
}

#[cfg(not(target_os = "macos"))]
pub fn candidates(_: &Path) -> Vec<String> {
    vec![]
}
#[cfg(not(target_os = "macos"))]
pub fn describe(_: &Path, _: &[String]) -> Vec<Adopted> {
    vec![]
}
#[cfg(not(target_os = "macos"))]
pub fn run(_: &str, _: &[String]) -> Result<(), String> {
    Err("not supported".into())
}
#[cfg(not(target_os = "macos"))]
pub fn stop(_: &str, _: &[String]) -> Result<(), String> {
    Err("not supported".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_adopted_label_without_a_plist_blocks_nothing_and_an_unknown_one_is_refused() {
        let v = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let (adopted, candidates) = (v(&["gone", "a"]), v(&["a", "b"]));
        for ok in [&["a"][..], &["gone"], &["gone", "a", "b"]] {
            assert_eq!(refused(&v(ok), &adopted, &candidates), None);
        }
        assert_eq!(refused(&v(&["gone", "x"]), &adopted, &candidates), Some(&"x".to_string()));
    }
}
