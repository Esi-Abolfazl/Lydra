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
    fn raise(&self, pid: u32, _: &LaunchSpec) -> Result<(), OpsError> {
        // AppKit, not System Events: bringing another app forward needs no Automation permission this way.
        use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
        if let Some(app) =
            NSRunningApplication::runningApplicationWithProcessIdentifier(pid as libc::pid_t)
        {
            app.activateWithOptions(NSApplicationActivationOptions::ActivateAllWindows);
        }
        Ok(())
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

    #[cfg(windows)]
    fn launch(&self, spec: &LaunchSpec) -> Result<(), OpsError> {
        let local = std::env::var_os("LOCALAPPDATA")
            .ok_or_else(|| OpsError::Failed("Could not start Claude: LOCALAPPDATA is not set.".into()))?;
        // Not `Path::exists`: the alias is a special link that Windows may refuse to follow.
        let exists = |p: &Path| std::fs::symlink_metadata(p).is_ok();
        let (program, args) = windows_command(spec, Path::new(&local), &exists)?;
        std::process::Command::new(program)
            .args(args)
            .spawn()
            .map(drop)
            .map_err(|e| OpsError::Failed(format!("Could not start Claude: {e}")))
    }

    #[cfg(not(any(target_os = "macos", windows)))]
    fn launch(&self, spec: &LaunchSpec) -> Result<(), OpsError> {
        use std::process::{Command, Stdio};
        let mut child = Command::new("claude-desktop")
            .args(data_dir_arg(spec))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| match e.kind() {
                std::io::ErrorKind::NotFound => {
                    OpsError::Failed("Could not find Claude. Install Claude for Linux, then try again.".into())
                }
                _ => OpsError::Failed(format!("Could not start Claude: {e}")),
            })?;
        // Linux keeps an ended child in the process list until its parent waits for it.
        std::thread::spawn(move || child.wait());
        Ok(())
    }

    /// A second start on a folder in use hands over to the window that has it.
    #[cfg(not(target_os = "macos"))]
    fn raise(&self, _: u32, spec: &LaunchSpec) -> Result<(), OpsError> {
        self.launch(spec)
    }

    // shortcut: no quit off macOS. Restart Manager (`RmShutdown`, flags 0) quits Claude politely. Add it with
    // Windows sync: without sync nothing is pending, so Open never quits a window.
    #[cfg(not(target_os = "macos"))]
    fn quit(&self, _: u32) -> Result<(), OpsError> {
        Err(OpsError::Unsupported("quit waits for sync on this system"))
    }

    #[cfg(not(target_os = "macos"))]
    fn alive(&self, _: u32) -> bool {
        false
    }
}

/// Ask one live session to quit. Refuses when the pid was reused (start time differs) or is no longer a session.
/// One SIGTERM, never SIGKILL, never a process group. The confirm dialog is the UI's job.
#[cfg(target_os = "macos")]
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
pub fn stop_session(_: u32, _: f64) -> Result<(), String> {
    Err("not supported".into())
}

/// `open -n -a Claude [--args --user-data-dir=<root>]`: a new instance, with its own data dir unless it is the default.
pub fn mac_open_args(spec: &LaunchSpec) -> Vec<String> {
    let mut a: Vec<String> = ["-n", "-a", "Claude"].map(String::from).into();
    if let Some(d) = data_dir_arg(spec) {
        a.push("--args".into());
        a.push(d);
    }
    a
}

/// The program and arguments that start Claude on Windows: the app package's alias, else the older installer's program.
/// `local` is `%LOCALAPPDATA%`; `exists` is a parameter so tests need no install.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn windows_command(
    spec: &LaunchSpec,
    local: &Path,
    exists: &dyn Fn(&Path) -> bool,
) -> Result<(PathBuf, Vec<String>), OpsError> {
    let alias = local.join("Microsoft").join("WindowsApps").join("claude-desktop.exe");
    let older = local.join("AnthropicClaude").join("claude.exe");
    let program = [alias, older].into_iter().find(|p| exists(p)).ok_or_else(|| {
        OpsError::Failed("Could not find Claude. Install it, or turn on its alias in Windows Settings, Apps, Advanced app settings, App execution aliases.".into())
    })?;
    // `Command` quotes an argument with spaces itself.
    Ok((program, data_dir_arg(spec).into_iter().collect()))
}

/// Shell command to launch Antigravity CLI (`agy`), using the default profile or an isolated `HOME`.
pub fn antigravity_shell_command(data_dir: &Path, is_default: bool) -> String {
    if is_default {
        return "agy".into();
    }
    let raw = data_dir.to_string_lossy();
    let escaped = raw.replace('\'', "'\\''");
    format!("HOME='{escaped}' AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 agy")
}

/// Opens a terminal window running Antigravity CLI (`agy`).
pub fn open_antigravity_terminal(data_dir: &Path, is_default: bool) -> Result<(), String> {
    if !is_default && !data_dir.is_dir() {
        std::fs::create_dir_all(data_dir)
            .map_err(|e| format!("Could not prepare Antigravity profile folder: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        let cmd = antigravity_shell_command(data_dir, is_default);
        let as_str = cmd.replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!("tell application \"Terminal\"\nactivate\ndo script \"{as_str}\"\nend tell");
        let status = std::process::Command::new("osascript")
            .args(["-e", &script])
            .status()
            .map_err(|e| format!("Could not open Terminal for Antigravity: {e}"))?;
        return status
            .success()
            .then_some(())
            .ok_or_else(|| "Could not open Terminal for Antigravity.".into());
    }
    #[cfg(windows)]
    {
        let cmd = if is_default {
            "agy".to_string()
        } else {
            let raw = data_dir.to_string_lossy().replace('"', "");
            format!("set USERPROFILE={raw} && set AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 && agy")
        };
        std::process::Command::new("cmd")
            .args(["/C", "start", "cmd", "/K", &cmd])
            .spawn()
            .map(drop)
            .map_err(|e| format!("Could not open terminal for Antigravity: {e}"))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let cmd = format!("{}; exec ${{SHELL:-sh}}", antigravity_shell_command(data_dir, is_default));
        for (term, args) in [
            ("x-terminal-emulator", vec!["-e", "sh", "-lc", &cmd]),
            ("gnome-terminal", vec!["--", "sh", "-lc", &cmd]),
            ("konsole", vec!["-e", "sh", "-lc", &cmd]),
            ("xterm", vec!["-e", "sh", "-lc", &cmd]),
        ] {
            if let Ok(mut child) = std::process::Command::new(term).args(args).spawn() {
                std::thread::spawn(move || child.wait());
                return Ok(());
            }
        }
        Err("Could not find a terminal emulator to open Antigravity.".into())
    }
}

/// Shell command to launch Gemini CLI inside an isolated `GEMINI_CLI_HOME`.
pub fn gemini_shell_command(data_dir: &Path) -> String {
    let raw = data_dir.to_string_lossy();
    let escaped = raw.replace('\'', "'\\''");
    format!("GEMINI_CLI_HOME='{escaped}' gemini")
}

/// Opens a terminal window running Gemini CLI with `GEMINI_CLI_HOME` set to `data_dir`.
pub fn open_gemini_terminal(data_dir: &Path) -> Result<(), String> {
    if !data_dir.is_dir() {
        std::fs::create_dir_all(data_dir)
            .map_err(|e| format!("Could not prepare Gemini profile folder: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        let cmd = gemini_shell_command(data_dir);
        let as_str = cmd.replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!("tell application \"Terminal\"\nactivate\ndo script \"{as_str}\"\nend tell");
        let status = std::process::Command::new("osascript")
            .args(["-e", &script])
            .status()
            .map_err(|e| format!("Could not open Terminal for Gemini CLI: {e}"))?;
        return status
            .success()
            .then_some(())
            .ok_or_else(|| "Could not open Terminal for Gemini CLI.".into());
    }
    #[cfg(windows)]
    {
        let raw = data_dir.to_string_lossy().replace('"', "");
        std::process::Command::new("cmd")
            .args(["/C", "start", "cmd", "/K", &format!("set GEMINI_CLI_HOME={raw} && gemini")])
            .spawn()
            .map(drop)
            .map_err(|e| format!("Could not open terminal for Gemini CLI: {e}"))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let cmd = format!("{}; exec ${{SHELL:-sh}}", gemini_shell_command(data_dir));
        for (term, args) in [
            ("x-terminal-emulator", vec!["-e", "sh", "-lc", &cmd]),
            ("gnome-terminal", vec!["--", "sh", "-lc", &cmd]),
            ("konsole", vec!["-e", "sh", "-lc", &cmd]),
            ("xterm", vec!["-e", "sh", "-lc", &cmd]),
        ] {
            if let Ok(mut child) = std::process::Command::new(term).args(args).spawn() {
                std::thread::spawn(move || child.wait());
                return Ok(());
            }
        }
        Err("Could not find a terminal emulator to open Gemini CLI.".into())
    }
}

/// `--user-data-dir=<root>`, or nothing for the default account.
fn data_dir_arg(spec: &LaunchSpec) -> Option<String> {
    spec.user_data_dir.as_ref().map(|d| format!("--user-data-dir={}", d.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_starts_the_alias_then_the_older_install() {
        let local = Path::new("local");
        let alias = local.join("Microsoft").join("WindowsApps").join("claude-desktop.exe");
        let older = local.join("AnthropicClaude").join("claude.exe");
        let run = |dir: Option<&str>, there: &[&PathBuf]| {
            let spec = LaunchSpec { user_data_dir: dir.map(PathBuf::from) };
            windows_command(&spec, local, &|p| there.iter().any(|t| *t == p))
        };
        assert_eq!(run(None, &[&alias, &older]), Ok((alias.clone(), vec![])));
        assert_eq!(run(None, &[&older]), Ok((older, vec![])));
        assert_eq!(
            run(Some(r"C:\Users\A B\.lydra\Claude-work"), &[&alias]),
            Ok((alias, vec![r"--user-data-dir=C:\Users\A B\.lydra\Claude-work".to_string()]))
        );
        let Err(OpsError::Failed(m)) = run(None, &[]) else { panic!("found a missing Claude") };
        assert!(m.starts_with("Could not find Claude."), "{m}");
    }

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

    #[test]
    fn gemini_shell_command_escapes_single_quotes() {
        let cmd = gemini_shell_command(Path::new("/tmp/it's work/Gemini-a"));
        assert_eq!(cmd, "GEMINI_CLI_HOME='/tmp/it'\\''s work/Gemini-a' gemini");
    }

    #[test]
    fn antigravity_shell_command_handles_default_and_isolated_profiles() {
        assert_eq!(antigravity_shell_command(Path::new("/Users/me"), true), "agy");
        assert_eq!(
            antigravity_shell_command(Path::new("/tmp/it's work/Antigravity-a"), false),
            "HOME='/tmp/it'\\''s work/Antigravity-a' AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 agy"
        );
    }
}
