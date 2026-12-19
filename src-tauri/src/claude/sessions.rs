//! Live Claude Code sessions: running `.../claude-code-fixed/.../Contents/MacOS/claude` processes, placed on an
//! account and titled from the session record. Read only.
use super::accounts::Account;
use super::process::{proc_root, ProcInfo, ProcessSource};
use super::real_path;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSession {
    pub pid: u32,
    pub start: f64,
    pub account: Option<String>,
    pub data_dir: PathBuf,
    pub session_id: Option<String>,
    pub title: Option<String>,
    pub cwd: Option<String>,
}

const MARK: &str = "/claude-code-fixed/";

/// Data dir of a session executable, None for any other process (the `Helpers/disclaimer` parent included).
pub fn session_data_dir(exe: &str) -> Option<PathBuf> {
    if !exe.ends_with("/Contents/MacOS/claude") {
        return None;
    }
    exe.find(MARK).map(|i| PathBuf::from(&exe[..i]))
}

/// Value of `CLAUDE_CODE_HOST_SESSION_ID` in a KERN_PROCARGS2 buffer: argc, exec path, NUL padding, argv, env.
/// No other env entry is returned or kept.
pub fn host_session_id(buf: &[u8]) -> Option<String> {
    let argc = i32::from_ne_bytes(buf.get(0..4)?.try_into().ok()?).max(0) as usize;
    let mut rest = buf.get(4..)?;
    let skip_str = |r: &mut &[u8]| -> Option<()> {
        let n = r.iter().position(|b| *b == 0)?;
        *r = &r[n + 1..];
        Some(())
    };
    skip_str(&mut rest)?; // exec path
    while rest.first() == Some(&0) {
        rest = &rest[1..];
    }
    for _ in 0..argc {
        skip_str(&mut rest)?;
    }
    while let Some(n) = rest.iter().position(|b| *b == 0) {
        if n == 0 {
            break;
        }
        if let Some(v) = rest[..n].strip_prefix(b"CLAUDE_CODE_HOST_SESSION_ID=") {
            let v = std::str::from_utf8(v).ok()?;
            let ok = v.strip_prefix("local_").is_some_and(|u| {
                !u.is_empty()
                    && u.bytes()
                        .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c) || c == b'-')
            });
            return ok.then(|| v.to_string());
        }
        rest = &rest[n + 1..];
    }
    None
}

#[cfg(target_os = "macos")]
fn session_id_of(pid: u32) -> Option<String> {
    let mut size: libc::size_t = 0;
    let mut mib = [1 as libc::c_int, 49, pid as libc::c_int]; // CTL_KERN, KERN_PROCARGS2, pid
                                                              // SAFETY: a NULL buffer only asks for the size; mib has 3 entries.
    let rc = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            3,
            std::ptr::null_mut(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 || size == 0 {
        return None;
    }
    let mut buf = vec![0u8; size];
    // SAFETY: buf holds `size` writable bytes and size says so.
    let rc = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            3,
            buf.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 {
        return None;
    }
    buf.truncate(size);
    host_session_id(&buf) // the buffer (with every env value) drops here
}

#[cfg(not(target_os = "macos"))]
fn session_id_of(_pid: u32) -> Option<String> {
    None
}

#[derive(Deserialize)]
struct Record {
    title: Option<String>,
    cwd: Option<String>,
}

fn record(data_dir: &Path, id: &str) -> Option<Record> {
    let base = data_dir.join("claude-code-sessions");
    let file = format!("{id}.json");
    for a in std::fs::read_dir(&base).ok()?.flatten() {
        for b in std::fs::read_dir(a.path()).into_iter().flatten().flatten() {
            if let Ok(t) = std::fs::read_to_string(b.path().join(&file)) {
                return serde_json::from_str(&t).ok();
            }
        }
    }
    None
}

fn account_of(
    p: &ProcInfo,
    dir: &Path,
    procs: &[ProcInfo],
    accounts: &[Account],
    default_root: &Path,
) -> Option<String> {
    let by_root = |r: &Path| {
        let r = real_path(r);
        accounts
            .iter()
            .find(|a| real_path(&a.data_dir) == r)
            .map(|a| a.id.clone())
    };
    if let Some(id) = by_root(dir) {
        return Some(id);
    }
    let mut cur = p.ppid;
    for _ in 0..4 {
        let parent = procs.iter().find(|x| Some(x.pid) == cur)?;
        if let Some(root) = proc_root(parent, default_root) {
            return by_root(&root);
        }
        cur = parent.ppid;
    }
    None
}

pub fn live_sessions(
    src: &dyn ProcessSource,
    accounts: &[Account],
    default_root: &Path,
) -> Result<Vec<LiveSession>, String> {
    let procs = src.list()?;
    let mut out: Vec<LiveSession> = procs
        .iter()
        .filter_map(|p| {
            let dir = session_data_dir(&p.exe)?;
            let session_id = session_id_of(p.pid);
            let rec = session_id.as_deref().and_then(|id| record(&dir, id));
            Some(LiveSession {
                pid: p.pid,
                start: p.start,
                account: account_of(p, &dir, &procs, accounts, default_root),
                session_id,
                title: rec.as_ref().and_then(|r| r.title.clone()),
                cwd: rec.and_then(|r| r.cwd),
                data_dir: dir,
            })
        })
        .collect();
    out.sort_by(|a, b| a.start.total_cmp(&b.start));
    Ok(out)
}
