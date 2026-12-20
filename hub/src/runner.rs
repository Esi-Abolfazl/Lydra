//! Runs a job as lydrad's child: own process group, stdin `/dev/null`, output piped
//! into `run.log`. On macOS the child is spawned with TCC responsibility disclaimed
//! (probe P0.5), so a folder prompt names the job's program, not Lydra.
use crate::core::{now_secs, Hub};
use crate::jobs::{Job, RunRecord, RunState};
use crate::log::RotatingLog;
use std::collections::HashMap;
use std::io;
use std::os::fd::{FromRawFd, OwnedFd};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::net::unix::pipe;
use tokio::sync::mpsc;

const LOG_MAX: u64 = 512 * 1024;
const KILL_AFTER: Duration = Duration::from_secs(10);
const LINE_MAX: usize = 8192;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    /// A user stop: no failure is recorded.
    User,
    /// lydrad is shutting down: the run is marked interrupted.
    Shutdown,
}

enum Exit {
    Code(i32),
    Signal(i32),
}

/// Running jobs by name, each with a channel that asks its run task to stop.
#[derive(Default)]
pub struct Runs(Mutex<HashMap<String, mpsc::UnboundedSender<Reason>>>);

impl Runs {
    fn begin(&self, name: &str) -> Option<mpsc::UnboundedReceiver<Reason>> {
        let mut m = self.0.lock().unwrap();
        if m.contains_key(name) {
            return None;
        }
        let (tx, rx) = mpsc::unbounded_channel();
        m.insert(name.to_string(), tx);
        Some(rx)
    }
    pub fn running(&self, name: &str) -> bool {
        self.0.lock().unwrap().contains_key(name)
    }
    pub fn stop(&self, name: &str, why: Reason) -> bool {
        self.0.lock().unwrap().get(name).is_some_and(|t| t.send(why).is_ok())
    }
    pub fn stop_all(&self, why: Reason) {
        for t in self.0.lock().unwrap().values() {
            let _ = t.send(why);
        }
    }
    pub fn is_empty(&self) -> bool {
        self.0.lock().unwrap().is_empty()
    }
}

/// Removes the job from `Runs` however the run task ends.
struct Guard(Arc<Hub>, String);
impl Drop for Guard {
    fn drop(&mut self) {
        self.0.runs.0.lock().unwrap().remove(&self.1);
    }
}

/// Starts a run in the background. False when the job is already running, lydrad is
/// shutting down, or the job was removed (checked under the same lock as removal).
pub fn start(hub: &Arc<Hub>, job: Job, manual: bool) -> bool {
    let _g = hub.jobs.lock().unwrap();
    if hub.shutting_down.load(Ordering::SeqCst) || !hub.store.job_dir(&job.name).join("job.json").exists() {
        return false;
    }
    let Some(rx) = hub.runs.begin(&job.name) else {
        return false;
    };
    let guard = Guard(hub.clone(), job.name.clone());
    let hub = hub.clone();
    tokio::spawn(async move {
        let _guard = guard;
        run(&hub, &job, rx, manual).await;
    });
    true
}

/// Keeps the last 24 h of runs. shortcut: capped at 500, so a job that runs more often than
/// every ~3 min shows only its newest 500 runs; raise the cap if that matters.
fn record_run(s: &mut RunState, at: &str, exit: &str, manual: bool) {
    s.recent.push(RunRecord { at: at.into(), exit: exit.into(), manual });
    let cutoff = (chrono::Utc::now() - chrono::Duration::hours(24)).format("%Y-%m-%dT%H:%M:%SZ").to_string();
    s.recent.retain(|r| r.at >= cutoff);
    let extra = s.recent.len().saturating_sub(500);
    s.recent.drain(..extra);
}

enum Outcome {
    Exit(i32),
    Signal(i32),
    Timeout,
    Stopped,
    Interrupted,
    Spawn(String),
}

async fn run(hub: &Arc<Hub>, job: &Job, mut rx: mpsc::UnboundedReceiver<Reason>, manual: bool) {
    let name = &job.name;
    let dir = hub.store.job_dir(name);
    let log_path = dir.join("run.log");
    let log = |m: &str| {
        let _ = RotatingLog { path: log_path.clone(), max_bytes: LOG_MAX }.line(now_secs(), &format!("[lydrad] {m}"));
    };
    let started = crate::auth::now();
    hub.update_state(name, |s| {
        s.last_run_at = Some(started.clone());
        s.interrupted = false;
    });
    log("run start");
    let began = std::time::Instant::now();
    let outcome = exec(job, &dir, &mut rx).await;
    let (exit, fail) = match &outcome {
        Outcome::Exit(0) => ("0".to_string(), None),
        Outcome::Exit(n) => (n.to_string(), Some(format!("exit {n}"))),
        Outcome::Signal(n) => (format!("signal:{n}"), Some(format!("killed by signal {n}"))),
        Outcome::Timeout => ("timeout".into(), Some(format!("timed out after {}s", job.timeout_secs))),
        Outcome::Stopped => ("stopped".into(), None),
        Outcome::Interrupted => ("interrupted".into(), None),
        Outcome::Spawn(k) => (format!("spawn:{k}"), Some(format!("spawn error: {k}"))),
    };
    log(&format!("run end: {exit}"));
    let interrupted = matches!(outcome, Outcome::Interrupted);
    hub.update_state(name, |s| {
        record_run(s, &started, &exit, manual);
        s.last_exit = Some(exit);
        s.interrupted = interrupted;
    });
    if let Some(msg) = fail {
        let _ = hub
            .notify(&format!("job.{name}"), &format!("{name} failed"), &msg, None, Some(failure_details(job, &log_path, began.elapsed())), None)
            .await;
    }
}

/// How many output lines of the failed run a failure notice carries.
const TAIL_LINES: usize = 40;

/// The failure notice's details: the command, how long it ran and the end of this run's output.
fn failure_details(job: &Job, log_path: &Path, took: std::time::Duration) -> String {
    let text = std::fs::read_to_string(log_path).unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.iter().rposition(|l| l.ends_with(" [lydrad] run start")).map_or(0, |i| i + 1);
    // Drop the UTC stamp each line starts with and lydrad's own lines.
    let out: Vec<&str> = lines[start..]
        .iter()
        .map(|l| l.split_once(' ').map_or(*l, |(_, rest)| rest))
        .filter(|l| !l.starts_with("[lydrad] "))
        .collect();
    let tail = &out[out.len().saturating_sub(TAIL_LINES)..];
    let mut d = format!("Command: {}\nRan for {} s\n", job.cmd.join(" "), took.as_secs());
    if tail.is_empty() {
        d.push_str("\nThe run printed nothing.");
    } else {
        let cut = if out.len() > tail.len() { format!(" (last {} of {} lines)", tail.len(), out.len()) } else { String::new() };
        d.push_str(&format!("\nOutput{cut}:\n{}", tail.join("\n")));
    }
    // The API caps details at 20000 characters; keep the end, where the error usually is.
    let n = d.chars().count();
    if n > 20000 { d.chars().skip(n - 20000).collect() } else { d }
}

async fn exec(job: &Job, dir: &Path, rx: &mut mpsc::UnboundedReceiver<Reason>) -> Outcome {
    let work = match &job.cwd {
        Some(c) => PathBuf::from(c),
        None => dir.join("work"),
    };
    if job.cwd.is_none() {
        if let Err(e) = std::fs::create_dir_all(&work) {
            return Outcome::Spawn(format!("{:?}", e.kind()));
        }
    }
    let sp = match spawn(job, &work) {
        Ok(s) => s,
        Err(e) => return Outcome::Spawn(format!("{:?}", e.kind())),
    };
    let pgid = sp.pid;
    let mut pump = tokio::spawn(pump(sp.out, dir.join("run.log")));
    let mut wait = sp.wait;
    let far = Duration::from_secs(86400 * 365);
    let timeout = tokio::time::sleep(Duration::from_secs(job.timeout_secs));
    let kill_at = tokio::time::sleep(far);
    tokio::pin!(timeout, kill_at);
    let mut why: Option<Outcome> = None;
    let status = loop {
        tokio::select! {
            s = &mut wait => break s,
            _ = &mut timeout, if why.is_none() => {
                killpg(pgid, libc::SIGTERM);
                kill_at.as_mut().reset(tokio::time::Instant::now() + KILL_AFTER);
                why = Some(Outcome::Timeout);
            }
            r = rx.recv(), if why.is_none() => {
                killpg(pgid, libc::SIGTERM);
                kill_at.as_mut().reset(tokio::time::Instant::now() + KILL_AFTER);
                why = Some(if r == Some(Reason::Shutdown) { Outcome::Interrupted } else { Outcome::Stopped });
            }
            _ = &mut kill_at, if why.is_some() => {
                killpg(pgid, libc::SIGKILL);
                kill_at.as_mut().reset(tokio::time::Instant::now() + far);
            }
        }
    };
    // A grandchild can hold the pipe open after the job exits; do not wait for it for long.
    if tokio::time::timeout(Duration::from_secs(2), &mut pump).await.is_err() {
        pump.abort();
    }
    if let Some(w) = why {
        return w;
    }
    match status {
        Ok(Exit::Code(c)) => Outcome::Exit(c),
        Ok(Exit::Signal(s)) => Outcome::Signal(s),
        Err(_) => Outcome::Spawn("wait".into()),
    }
}

fn killpg(pgid: i32, sig: i32) {
    // SAFETY: plain syscall on a group id we created.
    unsafe { libc::killpg(pgid, sig) };
}

/// Child output to `run.log`, one line at a time; a line over 8 KB is split.
async fn pump(mut out: pipe::Receiver, path: PathBuf) {
    let log = RotatingLog { path, max_bytes: LOG_MAX };
    let flush = |l: &[u8]| {
        let _ = log.line(now_secs(), &String::from_utf8_lossy(l));
    };
    let (mut buf, mut line) = ([0u8; 8192], Vec::new());
    loop {
        let n = match out.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        for &b in &buf[..n] {
            if b == b'\n' {
                flush(&line);
                line.clear();
            } else {
                line.push(b);
                if line.len() >= LINE_MAX {
                    flush(&line);
                    line.clear();
                }
            }
        }
    }
    if !line.is_empty() {
        flush(&line);
    }
}

struct Spawned {
    pid: i32,
    out: pipe::Receiver,
    wait: tokio::task::JoinHandle<Exit>,
}

/// Pipe with the read end non-blocking for tokio. Both ends close on exec, so a job
/// started at the same moment does not inherit them (macOS: `POSIX_SPAWN_CLOEXEC_DEFAULT`).
fn make_pipe() -> io::Result<(pipe::Receiver, OwnedFd)> {
    let mut fds = [0i32; 2];
    // SAFETY: `fds` holds two ints; fcntl runs on the fds pipe just made.
    unsafe {
        #[cfg(target_os = "linux")]
        let rc = libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC);
        #[cfg(not(target_os = "linux"))]
        let rc = libc::pipe(fds.as_mut_ptr());
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
        #[cfg(not(target_os = "linux"))]
        for fd in fds {
            libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
        }
        libc::fcntl(fds[0], libc::F_SETFL, libc::O_NONBLOCK);
        let (r, w) = (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1]));
        Ok((pipe::Receiver::from_owned_fd(r)?, w))
    }
}

#[cfg(not(target_os = "macos"))]
fn spawn(job: &Job, cwd: &Path) -> io::Result<Spawned> {
    use std::os::unix::process::ExitStatusExt;
    use std::process::Stdio;
    let (out, w) = make_pipe()?;
    let mut cmd = tokio::process::Command::new(&job.cmd[0]);
    cmd.args(&job.cmd[1..])
        .current_dir(cwd)
        .envs(&job.env)
        .stdin(Stdio::null())
        .stdout(Stdio::from(w.try_clone()?))
        .stderr(Stdio::from(w))
        .process_group(0);
    let mut child = cmd.spawn()?;
    drop(cmd); // closes lydrad's copies of the write end, so the pipe sees EOF
    let pid = child.id().ok_or_else(|| io::Error::other("pid"))? as i32;
    let wait = tokio::spawn(async move {
        match child.wait().await {
            Ok(s) => match (s.code(), s.signal()) {
                (Some(c), _) => Exit::Code(c),
                (_, Some(n)) => Exit::Signal(n),
                _ => Exit::Code(-1),
            },
            Err(_) => Exit::Code(-1),
        }
    });
    Ok(Spawned { pid, out, wait })
}

#[cfg(target_os = "macos")]
type DisclaimFn = unsafe extern "C" fn(*mut libc::posix_spawnattr_t, libc::c_int) -> libc::c_int;

/// `responsibility_spawnattrs_setdisclaim` is not in the SDK headers, so it is looked up once.
#[cfg(target_os = "macos")]
fn disclaim_fn() -> Option<DisclaimFn> {
    static F: std::sync::OnceLock<Option<usize>> = std::sync::OnceLock::new();
    let p = *F.get_or_init(|| {
        // SAFETY: dlsym with a NUL-terminated name.
        let p = unsafe { libc::dlsym(libc::RTLD_DEFAULT, c"responsibility_spawnattrs_setdisclaim".as_ptr()) };
        (!p.is_null()).then_some(p as usize)
    });
    // SAFETY: the symbol has this signature (probe P0.5; Claude's disclaimer helper imports it).
    p.map(|p| unsafe { std::mem::transmute::<usize, DisclaimFn>(p) })
}

/// False on macOS when the disclaim symbol is missing (jobs then spawn normally).
pub fn disclaim_available() -> bool {
    #[cfg(target_os = "macos")]
    return disclaim_fn().is_some();
    #[cfg(not(target_os = "macos"))]
    true
}

#[cfg(target_os = "macos")]
fn spawn(job: &Job, cwd: &Path) -> io::Result<Spawned> {
    use std::ffi::{CString, OsString};
    use std::os::fd::AsRawFd;
    use std::os::unix::ffi::OsStrExt;
    let (out, w) = make_pipe()?;
    let c = |b: &[u8]| CString::new(b).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput));
    let argv: Vec<CString> = job.cmd.iter().map(|a| c(a.as_bytes())).collect::<Result<_, _>>()?;
    let mut ptrs: Vec<*mut libc::c_char> = argv.iter().map(|a| a.as_ptr() as *mut _).collect();
    ptrs.push(std::ptr::null_mut());
    let mut env: std::collections::BTreeMap<OsString, OsString> = std::env::vars_os().collect();
    env.extend(job.env.iter().map(|(k, v)| (k.into(), v.into())));
    let envs: Vec<CString> = env
        .iter()
        .filter_map(|(k, v)| c(&[k.as_bytes(), b"=", v.as_bytes()].concat()).ok())
        .collect();
    let mut eptrs: Vec<*mut libc::c_char> = envs.iter().map(|a| a.as_ptr() as *mut _).collect();
    eptrs.push(std::ptr::null_mut());
    let (prog, dir) = (c(job.cmd[0].as_bytes())?, c(cwd.as_os_str().as_bytes())?);
    let mut pid: libc::pid_t = 0;
    // SAFETY: attr and actions are initialised before use and destroyed after; every pointer
    // passed to posix_spawn outlives the call.
    let rc = unsafe {
        let mut attr: libc::posix_spawnattr_t = std::mem::zeroed();
        let mut fa: libc::posix_spawn_file_actions_t = std::mem::zeroed();
        libc::posix_spawnattr_init(&mut attr);
        libc::posix_spawn_file_actions_init(&mut fa);
        // Own group, default SIGPIPE (Rust ignores it, and ignored signals survive exec), empty mask.
        let (mut def, mut mask): (libc::sigset_t, libc::sigset_t) = (std::mem::zeroed(), std::mem::zeroed());
        libc::sigemptyset(&mut def);
        libc::sigaddset(&mut def, libc::SIGPIPE);
        libc::sigemptyset(&mut mask);
        libc::posix_spawnattr_setsigdefault(&mut attr, &def);
        libc::posix_spawnattr_setsigmask(&mut attr, &mask);
        libc::posix_spawnattr_setpgroup(&mut attr, 0);
        libc::posix_spawnattr_setflags(
            &mut attr,
            (libc::POSIX_SPAWN_SETPGROUP
                | libc::POSIX_SPAWN_SETSIGDEF
                | libc::POSIX_SPAWN_SETSIGMASK
                | libc::POSIX_SPAWN_CLOEXEC_DEFAULT) as libc::c_short,
        );
        if let Some(f) = disclaim_fn() {
            f(&mut attr, 1);
        }
        libc::posix_spawn_file_actions_addopen(&mut fa, 0, c"/dev/null".as_ptr(), libc::O_RDONLY, 0);
        libc::posix_spawn_file_actions_adddup2(&mut fa, w.as_raw_fd(), 1);
        libc::posix_spawn_file_actions_adddup2(&mut fa, w.as_raw_fd(), 2);
        libc::posix_spawn_file_actions_addchdir_np(&mut fa, dir.as_ptr());
        let rc = libc::posix_spawn(&mut pid, prog.as_ptr(), &fa, &attr, ptrs.as_ptr(), eptrs.as_ptr());
        libc::posix_spawn_file_actions_destroy(&mut fa);
        libc::posix_spawnattr_destroy(&mut attr);
        rc
    };
    drop(w); // lydrad's copy of the write end; the child holds its own
    if rc != 0 {
        return Err(io::Error::from_raw_os_error(rc));
    }
    let wait = tokio::task::spawn_blocking(move || {
        let mut st = 0;
        loop {
            // SAFETY: waits for our own child.
            let r = unsafe { libc::waitpid(pid, &mut st, 0) };
            if r == -1 && io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                continue;
            }
            if r == -1 {
                return Exit::Code(-1);
            }
            return if libc::WIFEXITED(st) {
                Exit::Code(libc::WEXITSTATUS(st))
            } else {
                Exit::Signal(libc::WTERMSIG(st))
            };
        }
    });
    Ok(Spawned { pid, out, wait })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_drops_old_runs_and_caps_at_500() {
        let mut s = RunState::default();
        s.recent.push(RunRecord { at: "2000-01-01T00:00:00Z".into(), exit: "0".into(), manual: false });
        let now = crate::auth::now();
        for _ in 0..600 {
            record_run(&mut s, &now, "0", true);
        }
        assert_eq!(s.recent.len(), 500);
        assert!(s.recent.iter().all(|r| r.at == now));
    }
}
