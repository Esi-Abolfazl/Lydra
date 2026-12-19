//! The real `Ops`: what the Open flow does on this machine. Tests use fakes (`open.rs`); this file is the thin OS layer.
use crate::claude::process::{main_procs, SysinfoSource};
use crate::claude::runctl::State;
use crate::open::{LaunchSpec, Ops, OpsError};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub struct SystemOps<'a> {
    pub roots: Vec<PathBuf>,
    pub default_root: PathBuf,
    pub state_file: PathBuf,
    /// Runs a sync pass, then the closure it is given, with no other pass able to start in between.
    pub sync_then: &'a (dyn Fn(&mut dyn FnMut()) + Sync),
}

impl Ops for SystemOps<'_> {
    fn procs(&self) -> Result<BTreeMap<PathBuf, (u32, f64)>, String> {
        main_procs(&SysinfoSource, &self.roots, &self.default_root)
    }

    fn pending(&self, root: &Path, start: f64) -> u32 {
        crate::claude::pending::pending_for(&State::load(&self.state_file), root, start)
    }

    fn sync_then(&self, then: &mut dyn FnMut() -> Result<(), OpsError>) -> Result<(), OpsError> {
        let mut result = Ok(());
        (self.sync_then)(&mut || result = then());
        result
    }

    fn sleep(&self, secs: u64) {
        std::thread::sleep(std::time::Duration::from_secs(secs));
    }

    #[cfg(target_os = "macos")]
    fn launch(&self, spec: &LaunchSpec) -> Result<(), OpsError> {
        let status = std::process::Command::new("open")
            .args(mac_open_args(spec))
            .status()
            .map_err(|e| OpsError::Failed(format!("Could not start Claude: {e}")))?;
        status
            .success()
            .then_some(())
            .ok_or_else(|| OpsError::Failed("Could not start Claude.".into()))
    }

    #[cfg(target_os = "macos")]
    fn raise(&self, pid: u32) {
        // AppKit, not System Events: bringing another app forward needs no Automation permission this way.
        use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
        if let Some(app) =
            NSRunningApplication::runningApplicationWithProcessIdentifier(pid as libc::pid_t)
        {
            app.activateWithOptions(NSApplicationActivationOptions::ActivateAllWindows);
        }
    }

    #[cfg(target_os = "macos")]
    fn quit(&self, pid: u32) -> Result<(), OpsError> {
        // SIGTERM is the polite quit request (the window saves and exits). Lydra never sends SIGKILL.
        // SAFETY: kill(2) with a pid and a signal number touches no memory.
        let rc = unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
        (rc == 0)
            .then_some(())
            .ok_or_else(|| OpsError::Failed("Could not ask Claude to quit.".into()))
    }

    #[cfg(target_os = "macos")]
    fn alive(&self, pid: u32) -> bool {
        // SAFETY: signal 0 only checks that the process exists.
        let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
        rc == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }

    // shortcut: Open only works on macOS. Windows needs the end-session quit and its launcher paths (spike 0.3,
    // pending); Linux has no spike yet. Each stub returns Unsupported. Retire them when their spike passes.
    #[cfg(not(target_os = "macos"))]
    fn launch(&self, _: &LaunchSpec) -> Result<(), OpsError> {
        Err(OpsError::Unsupported(
            "shortcut: launch waits for spike 0.3",
        ))
    }

    #[cfg(not(target_os = "macos"))]
    fn raise(&self, _: u32) {}

    #[cfg(not(target_os = "macos"))]
    fn quit(&self, _: u32) -> Result<(), OpsError> {
        Err(OpsError::Unsupported(
            "shortcut: Windows end-session quit waits for spike 0.3",
        ))
    }

    #[cfg(not(target_os = "macos"))]
    fn alive(&self, _: u32) -> bool {
        false
    }
}

/// Ask one live session to quit. Refuses when the pid was reused (start time differs) or is no longer a session.
/// One SIGTERM, never SIGKILL, never a process group. The confirm dialog is the UI's job.
#[cfg(target_os = "macos")]
#[allow(dead_code)] // P8 wires the command that calls it
pub fn stop_session(pid: u32, start: f64) -> Result<(), String> {
    use crate::claude::process::{exact_start, ProcessSource};
    let gone = || "The session already ended.".to_string();
    match exact_start(pid) {
        Some(s) if (s - start).abs() <= 0.001 => {}
        _ => return Err(gone()),
    }
    let procs = SysinfoSource.list()?;
    let is_session = procs
        .iter()
        .any(|p| p.pid == pid && crate::claude::sessions::session_data_dir(&p.exe).is_some());
    if !is_session {
        return Err(gone());
    }
    // SAFETY: kill(2) with a pid and a signal number touches no memory.
    let rc = unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
    (rc == 0)
        .then_some(())
        .ok_or_else(|| "Could not ask the session to quit.".into())
}

#[cfg(not(target_os = "macos"))]
#[allow(dead_code)] // P8 wires the command that calls it
pub fn stop_session(_: u32, _: f64) -> Result<(), String> {
    Err("not supported".into())
}

/// `open -n -a Claude [--args --user-data-dir=<root>]`: a new instance, with its own data dir unless it is the default.
pub fn mac_open_args(spec: &LaunchSpec) -> Vec<String> {
    let mut a: Vec<String> = ["-n", "-a", "Claude"].map(String::from).into();
    if let Some(d) = &spec.user_data_dir {
        a.push("--args".into());
        a.push(format!("--user-data-dir={}", d.display()));
    }
    a
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_account_opens_without_user_data_dir() {
        let spec = LaunchSpec {
            user_data_dir: None,
        };
        assert_eq!(mac_open_args(&spec), ["-n", "-a", "Claude"]);
    }

    #[cfg(unix)]
    #[test]
    fn another_account_opens_with_its_data_dir() {
        let spec = LaunchSpec {
            user_data_dir: Some(PathBuf::from("/data/work")),
        };
        assert_eq!(
            mac_open_args(&spec),
            ["-n", "-a", "Claude", "--args", "--user-data-dir=/data/work"]
        );
    }
}
