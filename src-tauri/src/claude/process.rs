//! Which Claude data roots have a running app. Behind `ProcessSource` so tests use a fake.
//! Fail closed: any detection error means every root is running, so nothing is written.
use super::real_path;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct ProcInfo {
    pub pid: u32,
    /// Process name as the OS reports it.
    pub name: String,
    /// Executable path (argv[0] when the OS hides the real one).
    pub exe: String,
    pub args: Vec<String>,
    /// Start time, epoch seconds.
    pub start: f64,
    pub ppid: Option<u32>,
}

pub trait ProcessSource {
    fn list(&self) -> Result<Vec<ProcInfo>, String>;
}

/// The Claude desktop executable: `.../Contents/MacOS/Claude` or `Claude.exe`.
/// The lowercase `claude` CLI and `Claude Helper (...)` do not match.
pub fn is_claude_exe(exe: &str) -> bool {
    exe.ends_with("/Contents/MacOS/Claude")
        || exe.ends_with("\\Claude.exe")
        || exe.ends_with("/Claude.exe")
        || exe == "Claude.exe"
}

/// Data root of a main Claude process: `--user-data-dir` value, else `default_root`. None for helpers
/// (`--type=...`) and for other programs.
pub fn proc_root(p: &ProcInfo, default_root: &Path) -> Option<PathBuf> {
    if !is_claude_exe(&p.exe) || p.args.iter().any(|a| a.starts_with("--type=")) {
        return None;
    }
    let mut it = p.args.iter();
    while let Some(a) = it.next() {
        let v = if let Some(v) = a.strip_prefix("--user-data-dir=") {
            Some(v.to_string())
        } else if a == "--user-data-dir" {
            it.next().cloned()
        } else {
            None
        };
        if let Some(v) = v {
            let v = v.trim();
            let v = if v.len() > 1 {
                v.trim_end_matches('/')
            } else {
                v
            };
            return Some(PathBuf::from(v));
        }
    }
    Some(default_root.to_path_buf())
}

/// A process we cannot judge. sysinfo fills `exe` but leaves the command line empty when the OS refuses it
/// (macOS KERN_PROCARGS2), and a name of exactly `Claude` with a foreign exe path is a main window we cannot place.
/// A real command line always holds argv[0], so a Claude main exe with no args is a read failure.
fn detect_error(p: &ProcInfo) -> Option<String> {
    let main_exe = is_claude_exe(&p.exe);
    if (main_exe && p.args.is_empty()) || (p.name == "Claude" && !main_exe) {
        return Some(format!(
            "cannot read the command line of {} ({})",
            p.name, p.pid
        ));
    }
    None
}

/// Subset of `roots` (as real paths) whose app runs. A listing or detection error returns every root.
pub fn running_roots(
    src: &dyn ProcessSource,
    roots: &[PathBuf],
    default_root: &Path,
) -> BTreeSet<PathBuf> {
    let all = || roots.iter().map(|r| real_path(r)).collect::<BTreeSet<_>>();
    let procs = match src.list() {
        Ok(p) if !p.iter().any(|x| detect_error(x).is_some()) => p,
        _ => return all(),
    };
    let found: BTreeSet<PathBuf> = procs
        .iter()
        .filter_map(|p| proc_root(p, default_root))
        .map(|r| real_path(&r))
        .collect();
    all().into_iter().filter(|r| found.contains(r)).collect()
}

/// {root (real path): (pid, start)} of the earliest main process per root. Errors fail closed upstream.
pub fn main_procs(
    src: &dyn ProcessSource,
    roots: &[PathBuf],
    default_root: &Path,
) -> Result<BTreeMap<PathBuf, (u32, f64)>, String> {
    let wanted: BTreeSet<PathBuf> = roots.iter().map(|r| real_path(r)).collect();
    let mut out: BTreeMap<PathBuf, (u32, f64)> = BTreeMap::new();
    for p in src.list()? {
        if let Some(e) = detect_error(&p) {
            return Err(e);
        }
        let Some(r) = proc_root(&p, default_root).map(|r| real_path(&r)) else {
            continue;
        };
        if !wanted.contains(&r) {
            continue;
        }
        if out.get(&r).is_none_or(|(_, s)| p.start < *s) {
            out.insert(r, (p.pid, p.start));
        }
    }
    Ok(out)
}

/// The OS process table through `sysinfo`.
pub struct SysinfoSource;

impl ProcessSource for SysinfoSource {
    fn list(&self) -> Result<Vec<ProcInfo>, String> {
        use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
        let mut sys = System::new();
        let kind = ProcessRefreshKind::nothing()
            .with_exe(UpdateKind::Always)
            .with_cmd(UpdateKind::Always);
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
        if sys.processes().is_empty() {
            return Err("the process table is empty".into());
        }
        let mut out = vec![];
        for (pid, p) in sys.processes() {
            // Linux lists threads as tasks; one that exits mid-scan has no command line.
            if p.thread_kind().is_some() {
                continue;
            }
            let args: Vec<String> = p
                .cmd()
                .iter()
                .map(|a| a.to_string_lossy().into_owned())
                .collect();
            let exe = p
                .exe()
                .map(|e| e.to_string_lossy().into_owned())
                .or_else(|| args.first().cloned());
            let name = p.name().to_string_lossy().to_lowercase();
            let Some(exe) = exe else {
                // A process named like Claude whose command line we cannot read could be a main window.
                if name.starts_with("claude") && !name.starts_with("claude helper") {
                    return Err(format!("cannot read the command line of {name} ({pid})"));
                }
                continue;
            };
            let pid = pid.as_u32();
            let start = exact_start(pid).unwrap_or(p.start_time() as f64);
            out.push(ProcInfo {
                pid,
                name: p.name().to_string_lossy().into_owned(),
                exe,
                args,
                start,
                ppid: p.parent().map(|x| x.as_u32()),
            });
        }
        Ok(out)
    }
}

/// Exact start epoch of `pid` on macOS (sysctl `kp_proc.p_starttime`), with microseconds. sysinfo gives whole seconds,
/// which would count a sync made just before a launch as pending for the whole session.
#[cfg(target_os = "macos")]
pub fn exact_start(pid: u32) -> Option<f64> {
    let mut buf = [0u8; 1024];
    let mut size: libc::size_t = buf.len();
    let mut mib = [1 as libc::c_int, 14, 1, pid as libc::c_int]; // CTL_KERN, KERN_PROC, KERN_PROC_PID
                                                                 // SAFETY: buf and size describe one valid writable buffer; mib has 4 entries.
    let rc = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            4,
            buf.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 || size == 0 {
        return None;
    }
    let sec = i64::from_le_bytes(buf[0..8].try_into().ok()?);
    let usec = i32::from_le_bytes(buf[8..12].try_into().ok()?);
    (sec > 0).then(|| sec as f64 + usec as f64 / 1e6)
}

// shortcut: whole-second start time off macOS; ceiling: sync is off there. Revisit with the Windows and Linux spike.
#[cfg(not(target_os = "macos"))]
pub fn exact_start(_pid: u32) -> Option<f64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::*;

    const MAIN: &str = "/Applications/Claude.app/Contents/MacOS/Claude";
    const HELPER: &str = "/Applications/Claude.app/Contents/Frameworks/Claude Helper (Renderer).app/Contents/MacOS/Claude Helper (Renderer)";

    fn p(exe: &str, args: &[&str], pid: u32, start: f64) -> ProcInfo {
        ProcInfo {
            pid,
            name: exe.rsplit('/').next().unwrap_or(exe).into(),
            exe: exe.into(),
            args: args.iter().map(|s| s.to_string()).collect(),
            start,
            ppid: None,
        }
    }

    struct Fake(Result<Vec<ProcInfo>, String>);
    impl ProcessSource for Fake {
        fn list(&self) -> Result<Vec<ProcInfo>, String> {
            self.0.clone()
        }
    }

    // py: main process matches
    #[test]
    fn main_process_matches() {
        let d = Path::new("/M");
        assert_eq!(
            proc_root(&p(MAIN, &[], 1, 0.0), d),
            Some(PathBuf::from("/M"))
        );
        assert_eq!(
            proc_root(&p(MAIN, &["--user-data-dir=/x/y", "--foo"], 1, 0.0), d),
            Some(PathBuf::from("/x/y"))
        );
        assert_eq!(
            proc_root(&p(MAIN, &["--user-data-dir", "/x/y/"], 1, 0.0), d),
            Some(PathBuf::from("/x/y"))
        );
    }

    // py: helper process does not match
    #[test]
    fn helper_process_does_not_match() {
        let d = Path::new("/M");
        assert_eq!(
            proc_root(
                &p(HELPER, &["--type=renderer", "--user-data-dir=/x/y"], 1, 0.0),
                d
            ),
            None
        );
        assert_eq!(
            proc_root(
                &p(
                    MAIN,
                    &["--type=gpu-process", "--user-data-dir=/x/y"],
                    1,
                    0.0
                ),
                d
            ),
            None
        );
        assert_eq!(
            proc_root(&p("/Users/u/.local/bin/claude", &[], 1, 0.0), d),
            None,
            "the CLI is not the app"
        );
    }

    #[test]
    fn windows_exe_matches() {
        let d = Path::new("C:/M");
        assert!(proc_root(
            &p(
                "C:\\Users\\u\\AppData\\Local\\AnthropicClaude\\Claude.exe",
                &[],
                1,
                0.0
            ),
            d
        )
        .is_some());
    }

    #[test]
    fn a_path_with_spaces_is_one_value() {
        let d = Path::new("/M");
        let r = proc_root(
            &p(
                MAIN,
                &[
                    "--user-data-dir=/Users/u/Library/Application Support/Claude-company",
                    "--lang=en",
                ],
                1,
                0.0,
            ),
            d,
        );
        assert_eq!(
            r,
            Some(PathBuf::from(
                "/Users/u/Library/Application Support/Claude-company"
            ))
        );
    }

    #[test]
    fn default_root_is_running_without_the_flag() {
        let t = tmp();
        let (def, other) = (t.path().join("Claude"), t.path().join("Claude-co"));
        std::fs::create_dir_all(&def).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let src = Fake(Ok(vec![p(MAIN, &[MAIN], 1, 1.0)]));
        let got = running_roots(&src, &[def.clone(), other.clone()], &def);
        assert_eq!(got, running_of(&[&def]));
    }

    #[test]
    fn only_main_processes_count() {
        let t = tmp();
        let (def, other) = (t.path().join("Claude"), t.path().join("Claude-co"));
        std::fs::create_dir_all(&other).unwrap();
        let flag = format!("--user-data-dir={}", other.display());
        let src = Fake(Ok(vec![p(HELPER, &["--type=renderer", &flag], 2, 1.0)]));
        assert!(running_roots(&src, &[def.clone(), other], &def).is_empty());
    }

    // review F4: real links, both directions
    #[cfg(unix)]
    #[test]
    fn a_flag_and_a_root_naming_one_folder_through_a_symlink_match_both_ways() {
        let t = tmp();
        let (def, real, link) = (
            t.path().join("Claude"),
            t.path().join("real"),
            t.path().join("link"),
        );
        std::fs::create_dir_all(&real).unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let by_link = Fake(Ok(vec![p(
            MAIN,
            &[MAIN, &format!("--user-data-dir={}/", link.display())],
            2,
            1.0,
        )]));
        assert_eq!(
            running_roots(&by_link, std::slice::from_ref(&real), &def),
            running_of(&[&real]),
            "flag uses the link"
        );
        let by_real = Fake(Ok(vec![p(
            MAIN,
            &[MAIN, &format!("--user-data-dir={}", real.display())],
            2,
            1.0,
        )]));
        assert_eq!(
            running_roots(&by_real, std::slice::from_ref(&link), &def),
            running_of(&[&real]),
            "root uses the link"
        );
    }

    #[test]
    fn a_data_dir_through_a_symlink_or_trailing_slash_matches() {
        let t = tmp();
        let (def, real) = (t.path().join("Claude"), t.path().join("real"));
        std::fs::create_dir_all(&real).unwrap();
        let flag = format!("--user-data-dir={}/", real.display());
        let src = Fake(Ok(vec![p(MAIN, &[&flag], 2, 1.0)]));
        assert_eq!(
            running_roots(&src, std::slice::from_ref(&real), &def),
            running_of(&[&real])
        );
    }

    // review B2: sysinfo gives exe but an empty command line when KERN_PROCARGS2 fails
    #[test]
    fn a_main_exe_with_no_args_counts_every_root_as_running() {
        let t = tmp();
        let (a, b) = (t.path().join("A"), t.path().join("B"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        let src = Fake(Ok(vec![p(MAIN, &[], 3, 1.0)]));
        assert_eq!(running_roots(&src, &[a.clone(), b.clone()], &a).len(), 2);
        assert!(main_procs(&src, std::slice::from_ref(&a), &a).is_err());
    }

    #[test]
    fn a_process_named_claude_with_a_foreign_exe_counts_every_root_as_running() {
        let t = tmp();
        let (a, b) = (t.path().join("A"), t.path().join("B"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        let odd = ProcInfo {
            pid: 4,
            name: "Claude".into(),
            exe: "/odd/place/Claude-bin".into(),
            args: vec!["x".into()],
            start: 1.0,
            ppid: None,
        };
        let src = Fake(Ok(vec![odd]));
        assert_eq!(running_roots(&src, &[a.clone(), b], &a).len(), 2);
        let cli = ProcInfo {
            pid: 5,
            name: "claude".into(),
            exe: "/Users/u/.local/bin/claude".into(),
            args: vec!["claude".into()],
            start: 1.0,
            ppid: None,
        };
        assert!(
            running_roots(&Fake(Ok(vec![cli])), std::slice::from_ref(&a), &a).is_empty(),
            "the CLI is not an error"
        );
    }

    #[test]
    fn fail_closed_on_a_listing_error() {
        let t = tmp();
        let roots = vec![t.path().join("A"), t.path().join("B")];
        let got = running_roots(&Fake(Err("boom".into())), &roots, &t.path().join("A"));
        assert_eq!(got.len(), 2, "every root counts as running");
    }

    #[test]
    fn earliest_main_process_per_root_with_exact_start() {
        let t = tmp();
        let def = t.path().join("Claude");
        std::fs::create_dir_all(&def).unwrap();
        let src = Fake(Ok(vec![
            p(MAIN, &[MAIN], 9, 200.25),
            p(MAIN, &[MAIN], 7, 100.5),
            p(HELPER, &["--type=gpu"], 8, 1.0),
        ]));
        let m = main_procs(&src, std::slice::from_ref(&def), &def).unwrap();
        assert_eq!(m[&real_path(&def)], (7, 100.5));
        assert!(main_procs(&Fake(Err("x".into())), std::slice::from_ref(&def), &def).is_err());
    }

    #[test]
    fn sysinfo_source_lists_processes() {
        let list = SysinfoSource.list().unwrap();
        assert!(list.iter().any(|p| p.pid == std::process::id()));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn threads_are_not_listed_as_processes() {
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let t = std::thread::Builder::new()
            .name("claude-thread-t".into())
            .spawn(move || rx.recv().ok())
            .unwrap();
        let list = SysinfoSource.list().unwrap();
        tx.send(()).unwrap();
        t.join().unwrap();
        assert!(!list.iter().any(|p| p.name == "claude-thread-t"));
    }

    // py: proc_start of this process is within 1 s of now
    #[cfg(target_os = "macos")]
    #[test]
    fn exact_start_of_this_process_is_close_to_the_sysinfo_start() {
        let me = std::process::id();
        let exact = exact_start(me).expect("sysctl start");
        let whole = SysinfoSource
            .list()
            .unwrap()
            .into_iter()
            .find(|p| p.pid == me)
            .unwrap()
            .start;
        assert!((exact - whole).abs() < 1.0, "{exact} vs {whole}");
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs_f64();
        assert!(exact <= now + 1.0 && now - exact < 600.0);
    }
}
