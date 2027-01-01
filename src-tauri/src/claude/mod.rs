//! Everything that knows Claude desktop's folder layout. No UI, no Tauri, no implicit $HOME:
//! every path comes in through `SyncPaths`, the accounts, or a parameter.
pub mod accounts;
pub mod antigravity;
pub mod environments;
pub mod frames;
pub mod limits;
pub mod local_storage;
pub mod manage;
pub mod next;
pub mod pending;
pub mod process;
pub mod records;
pub mod resolve;
pub mod runctl;
pub mod scratch;
pub mod sessions;
pub mod status;
pub mod tasks;
#[cfg(test)]
pub mod testutil;
pub mod usage_history;

use std::cell::RefCell;
use std::collections::BTreeSet;
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};

pub const MTIME_SLACK: f64 = 1.0;
pub const KEEP_SECS: f64 = 30.0 * 86400.0;
/// Backups kept per session and account in `overwritten/`.
pub const KEEP_BACKUPS: usize = 10;

/// Where Lydra keeps its own files, and the two outside folders the core touches.
#[derive(Clone, Debug)]
pub struct SyncPaths {
    /// Lydra state: `state.json`, `environments.json`, `sync.lock`, `sync.log`, `removed/`, `overwritten/`, `scratch-dupes/`.
    pub state_dir: PathBuf,
    /// The old agent-setup lock (`session-sync.lock`). Lydra holds it too, so it never runs beside the old sync.
    pub old_lock: PathBuf,
    /// Claude Code's chat folders (`~/.claude/projects`).
    pub claude_projects: PathBuf,
}

impl SyncPaths {
    pub fn state_file(&self) -> PathBuf {
        self.state_dir.join("state.json")
    }
    pub fn lock_file(&self) -> PathBuf {
        self.state_dir.join("sync.lock")
    }
    pub fn log_file(&self) -> PathBuf {
        self.state_dir.join("sync.log")
    }
    pub fn removed(&self) -> PathBuf {
        self.state_dir.join("removed")
    }
    pub fn overwritten(&self) -> PathBuf {
        self.state_dir.join("overwritten")
    }
    /// `bases/<account id>/local_<u>.json`: the bytes a folder held after the last pass that synced the session.
    pub fn bases(&self) -> PathBuf {
        self.state_dir.join("bases")
    }
    pub fn dupes(&self) -> PathBuf {
        self.state_dir.join("scratch-dupes")
    }
}

/// One resolved account: its id, data root and active session folder.
#[derive(Clone, Debug)]
pub struct Pair {
    pub id: String,
    pub root: PathBuf,
    pub folder: PathBuf,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Counts {
    pub copied: u32,
    pub updated: u32,
    pub deletes: u32,
    pub invalid: u32,
    pub repaired: u32,
    pub linked: u32,
    pub deduped: u32,
    pub deferred: u32,
}

impl Counts {
    pub fn add(&mut self, o: &Counts) {
        self.copied += o.copied;
        self.updated += o.updated;
        self.deletes += o.deletes;
        self.invalid += o.invalid;
        self.repaired += o.repaired;
        self.linked += o.linked;
        self.deduped += o.deduped;
        self.deferred += o.deferred;
    }
    pub fn any(&self) -> bool {
        *self != Counts::default()
    }
    pub fn line(&self) -> String {
        format!(
            "copied {}, updated {}, deletes {}, skipped-invalid {}, repaired {}, linked {}, deduped {}, deferred {}",
            self.copied, self.updated, self.deletes, self.invalid, self.repaired, self.linked, self.deduped, self.deferred
        )
    }

    /// Plain words for the window and tray; only non-zero counts. `dry` words them as "would ...".
    pub fn summary(&self, dry: bool) -> String {
        let tidied = self.repaired + self.linked + self.deduped;
        // (count, live phrase, dry phrase)
        let parts = [
            (self.updated, "updated", "would update"),
            (self.copied, "new", "would add"),
            (self.deletes, "removed", "would remove"),
            (self.invalid, "skipped", "would skip"),
            (tidied, "tidied", "would tidy"),
        ];
        let mut out: Vec<String> = parts
            .iter()
            .filter(|p| p.0 > 0)
            .map(|&(n, live, would)| {
                if dry {
                    format!("{would} {n}")
                } else {
                    format!("{n} {live}")
                }
            })
            .collect();
        if self.deferred > 0 {
            out.push(format!("{} waiting for a window to close", self.deferred));
        }
        match (out.is_empty(), dry) {
            (true, true) => "nothing to do".into(),
            (true, false) => "no changes".into(),
            _ => out.join(", "),
        }
    }
}

pub type LinkFn = fn(&Path, &Path) -> io::Result<()>;

/// Per-pass inputs. `now` is a parameter so tests are deterministic.
pub struct Ctx<'a> {
    pub paths: &'a SyncPaths,
    pub now: f64,
    pub keep_secs: f64,
    /// Real paths of the roots whose Claude app runs.
    pub running: BTreeSet<PathBuf>,
    /// Lists the running roots again. `is_running` asks it before each change, so a window opened mid-pass counts.
    pub probe: Option<&'a dyn Fn() -> BTreeSet<PathBuf>>,
    pub link: LinkFn,
    pub log: &'a dyn Fn(&str),
    /// Dry run: report what would happen, write nothing.
    pub dry: bool,
    /// (root, session uuid) of every record this pass copied in.
    pub written: RefCell<Vec<(String, String)>>,
}

impl<'a> Ctx<'a> {
    pub fn new(paths: &'a SyncPaths, now: f64, log: &'a dyn Fn(&str)) -> Self {
        Ctx {
            paths,
            now,
            keep_secs: KEEP_SECS,
            running: BTreeSet::new(),
            probe: None,
            link: symlink_dir,
            log,
            dry: false,
            written: RefCell::new(vec![]),
        }
    }
    pub fn is_running(&self, root: &Path) -> bool {
        let root = real_path(root);
        self.running.contains(&root) || self.probe.is_some_and(|f| f().contains(&root))
    }
    pub fn say(&self, msg: &str) {
        if self.dry {
            (self.log)(&format!("would {msg}"))
        } else {
            (self.log)(msg)
        }
    }
}

#[cfg(unix)]
pub fn symlink_dir(target: &Path, link: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

// shortcut: no junctions yet; ceiling: Windows sync stays off. Upgrade after the Windows spike (plan task 0.3).
#[cfg(not(unix))]
pub fn symlink_dir(_target: &Path, _link: &Path) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "links are not supported on Windows until the spike",
    ))
}

/// Like Python `os.path.realpath`: resolves symlinks of the part that exists, appends the rest.
pub fn real_path(p: &Path) -> PathBuf {
    let mut tail: Vec<std::ffi::OsString> = vec![];
    let mut cur = p.to_path_buf();
    loop {
        if let Ok(c) = cur.canonicalize() {
            let mut out = c;
            for t in tail.iter().rev() {
                out.push(t);
            }
            return out;
        }
        match (
            cur.parent().map(|x| x.to_path_buf()),
            cur.file_name().map(|x| x.to_os_string()),
        ) {
            (Some(par), Some(name)) => {
                if name != ".." {
                    tail.push(name);
                }
                cur = par;
            }
            _ => {
                return p
                    .components()
                    .filter(|c| !matches!(c, Component::CurDir))
                    .collect()
            }
        }
    }
}

pub fn mtime(p: &Path) -> io::Result<filetime::FileTime> {
    Ok(filetime::FileTime::from_last_modification_time(
        &std::fs::metadata(p)?,
    ))
}

pub fn secs(t: filetime::FileTime) -> f64 {
    t.unix_seconds() as f64 + t.nanoseconds() as f64 / 1e9
}

pub fn tmp_sibling(dst: &Path) -> PathBuf {
    dst.with_file_name(format!(
        ".sync-{}.tmp",
        dst.file_name().unwrap_or_default().to_string_lossy()
    ))
}

/// Writes `data` next to `dst`, sets the mtime to the nanosecond, syncs it to disk, then renames over `dst`.
/// Without the sync a power cut after the rename can leave an empty or partial file. An existing `dst` keeps its mode.
pub fn write_bytes_atomic(data: &[u8], mt: filetime::FileTime, dst: &Path) -> io::Result<()> {
    let tmp = tmp_sibling(dst);
    let mut f = std::fs::File::create(&tmp)?;
    if let Ok(md) = std::fs::metadata(dst) {
        f.set_permissions(md.permissions())?;
    }
    f.write_all(data)?;
    filetime::set_file_handle_times(&f, None, Some(mt))?;
    f.sync_all()?;
    drop(f);
    std::fs::rename(&tmp, dst)
}

pub use hub::log::utc_stamp;

pub fn utc_date(t: f64) -> String {
    utc_stamp(t)[..8].to_string()
}

/// Copies a file, symlink or directory tree; keeps file mtimes. Never follows symlinks.
pub fn copy_tree(src: &Path, dst: &Path) -> io::Result<()> {
    let md = std::fs::symlink_metadata(src)?;
    if md.file_type().is_symlink() {
        #[cfg(unix)]
        return std::os::unix::fs::symlink(std::fs::read_link(src)?, dst);
        #[cfg(not(unix))]
        return Err(io::Error::new(io::ErrorKind::Unsupported, "symlink copy"));
    }
    if md.is_dir() {
        std::fs::create_dir_all(dst)?;
        for e in std::fs::read_dir(src)? {
            let e = e?;
            copy_tree(&e.path(), &dst.join(e.file_name()))?;
        }
        return Ok(());
    }
    if !md.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "special file"));
    }
    std::fs::copy(src, dst)?;
    filetime::set_file_mtime(dst, filetime::FileTime::from_last_modification_time(&md))
}

pub fn lexists(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok()
}

/// `p`, or `p-1`, `p-2`, ... : the first name that does not exist (a dangling link counts as existing).
pub fn first_free(p: PathBuf) -> PathBuf {
    if !lexists(&p) {
        return p;
    }
    (1u32..)
        .map(|n| {
            let mut s = p.clone().into_os_string();
            s.push(format!("-{n}"));
            PathBuf::from(s)
        })
        .find(|c| !lexists(c))
        .unwrap()
}

/// Key of a data root in `state.json`: its real path, so a trailing slash or a link names the same root.
pub fn root_key(root: &Path) -> String {
    real_path(root).to_string_lossy().into_owned()
}

fn crosses_devices(e: &io::Error) -> bool {
    e.kind() == io::ErrorKind::CrossesDevices || (cfg!(unix) && e.raw_os_error() == Some(18))
}

/// `shutil.move`: rename, or copy then delete when the rename crosses filesystems. Any other error is returned.
pub fn move_path(src: &Path, dst: &Path) -> io::Result<()> {
    match std::fs::rename(src, dst) {
        Ok(()) => return Ok(()),
        Err(e) if !crosses_devices(&e) => return Err(e),
        Err(_) => {}
    }
    copy_tree(src, dst)?;
    let md = std::fs::symlink_metadata(src)?;
    if md.is_dir() {
        std::fs::remove_dir_all(src)
    } else {
        std::fs::remove_file(src)
    }
}
