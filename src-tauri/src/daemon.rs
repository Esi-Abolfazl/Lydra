//! Registers `lydrad` as a login agent (SMAppService) and restarts it after an app update.
use serde::Serialize;
#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const LABEL: &str = "io.github.esi-abolfazl.lydra.daemon";

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub enum DaemonState {
    Enabled,
    /// The user switched it off in Login Items. Lydra never turns it back on.
    TurnedOff,
    NotRegistered,
    NotFound,
    /// `restart_if_stale` runs. It takes the login item out for up to a minute or two, and that is no missing hub.
    Starting,
    /// Not macOS, or a debug build (no bundle in `tauri dev`).
    Unsupported,
    /// The app runs from a quarantine path; nothing is registered until it is moved.
    Translocated,
}

#[cfg(target_os = "macos")]
static STARTING: AtomicBool = AtomicBool::new(false);

/// Holds `STARTING` and clears it on every way out.
#[cfg(target_os = "macos")]
struct Starting;

#[cfg(target_os = "macos")]
impl Starting {
    fn begin() -> Starting {
        STARTING.store(true, Ordering::SeqCst);
        Starting
    }
}

#[cfg(target_os = "macos")]
impl Drop for Starting {
    fn drop(&mut self) {
        STARTING.store(false, Ordering::SeqCst);
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use objc2_foundation::NSString;
    use objc2_service_management::{SMAppService, SMAppServiceStatus};

    const PLIST: &str = "io.github.esi-abolfazl.lydra.daemon.plist";

    fn service() -> objc2::rc::Retained<SMAppService> {
        // SAFETY: plain Objective-C constructor call with a valid NSString.
        unsafe { SMAppService::agentServiceWithPlistName(&NSString::from_str(PLIST)) }
    }

    pub fn status() -> DaemonState {
        // SAFETY: `status` has no preconditions.
        match unsafe { service().status() } {
            SMAppServiceStatus::Enabled => DaemonState::Enabled,
            SMAppServiceStatus::RequiresApproval => DaemonState::TurnedOff,
            SMAppServiceStatus::NotRegistered => DaemonState::NotRegistered,
            _ => DaemonState::NotFound,
        }
    }

    /// Registers the agent. Returns the NSError code on failure (never its text).
    pub fn register() -> Result<(), isize> {
        // SAFETY: `registerAndReturnError` has no preconditions.
        unsafe { service().registerAndReturnError() }.map_err(|e| e.code())
    }

    /// Unregisters the agent. Errors are ignored: the job may already be gone.
    pub fn unregister() {
        // SAFETY: `unregisterAndReturnError` has no preconditions.
        let _ = unsafe { service().unregisterAndReturnError() };
    }

    pub fn open_login_items() {
        // SAFETY: `openSystemSettingsLoginItems` has no preconditions.
        unsafe { SMAppService::openSystemSettingsLoginItems() }
    }
}

pub fn open_login_items() {
    #[cfg(target_os = "macos")]
    mac::open_login_items();
}

pub fn status() -> DaemonState {
    if cfg!(debug_assertions) {
        return DaemonState::Unsupported;
    }
    #[cfg(target_os = "macos")]
    {
        let exe = std::env::current_exe().unwrap_or_default();
        if exe.to_string_lossy().contains("/AppTranslocation/") {
            return DaemonState::Translocated;
        }
        if STARTING.load(Ordering::SeqCst) {
            return DaemonState::Starting;
        }
        mac::status()
    }
    #[cfg(not(target_os = "macos"))]
    DaemonState::Unsupported
}

/// Registers the daemon when it is not registered. It leaves a running `restart_if_stale` alone: a register in the
/// middle of that renews the old pin. A turned-off daemon stays off: the user's choice wins.
pub fn ensure(log: &dyn Fn(&str)) -> DaemonState {
    if cfg!(debug_assertions) {
        return DaemonState::Unsupported;
    }
    #[cfg(target_os = "macos")]
    {
        let st = status();
        if matches!(st, DaemonState::NotRegistered | DaemonState::NotFound) {
            if let Err(code) = mac::register() {
                log(&format!("lydrad: register failed (NSError code {code})"));
            }
            return mac::status();
        }
        st
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = log;
        DaemonState::Unsupported
    }
}

/// After an app update the running lydrad is the old version. Restart it through launchd and wait
/// for the new version (its shutdown can take 15 s). A lydrad that stays down, or never comes back
/// on the bundled version, gets its login item registered again (see `remove_job`). So does a
/// replaced bundle: the old lydrad can still answer while the login item already points at nothing.
#[cfg(target_os = "macos")]
pub async fn restart_if_stale(log: impl Fn(&str)) {
    use std::time::Duration;
    let _starting = Starting::begin();
    // Parses `x.y.z` as numbers; None when it is not that shape.
    fn parse(v: &str) -> Option<(u64, u64, u64)> {
        let mut p = v.split('.').map(|n| n.parse::<u64>().ok());
        Some((p.next()??, p.next()??, p.next()??)).filter(|_| p.next().is_none())
    }
    let Ok(root) = hub::store::root(std::env::consts::OS, &|k| std::env::var(k).ok()) else { return };
    // Records which bundled lydrad the login item was last registered for.
    let marker = root.parent().map(|p| p.join("lydrad-registered"));
    let Ok(store) = hub::store::Store::new(root) else { return };
    let version = || async {
        let c = hub::client::Client::local(&store, &hub::client::Who::Owner).map_err(|e| e.to_string())?;
        let v = c.status().await.map_err(|e| e.to_string())?;
        Ok::<_, String>(v.get("version").and_then(|v| v.as_str()).unwrap_or("").to_string())
    };
    let on_bundled = || async { version().await.is_ok_and(|v| v == hub::VERSION) };
    let wait_bundled = |secs: u32| async move {
        for _ in 0..secs {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if on_bundled().await {
                return true;
            }
        }
        false
    };
    let ident = bundled_ident();
    let reregister = || async {
        log("lydrad: registering the login item again");
        // shortcut: Lydra is ad-hoc signed, so launchd pins the job to lydrad's cdhash ("needs
        // LWCR update", every spawn exits with EX_CONFIG) and each update breaks the pin until the
        // app runs this. Registering again renews the pin only once launchd and Background Task
        // Management have both dropped the old job, and neither says when that is done, so this
        // waits on the state it can read plus a settle pause, and retries once with a longer one.
        // Developer ID signing retires this: the pin then names the team, which survives updates.
        for settle in [6u64, 12] {
            if let Err(e) = remove_job(settle).await {
                log(&format!("lydrad: {e}"));
            }
            if let Err(code) = mac::register() {
                return log(&format!("lydrad: register failed (NSError code {code})"));
            }
            if let (Some(m), Some(id)) = (&marker, &ident) {
                let _ = std::fs::write(m, id);
            }
            if wait_bundled(if settle == 6 { 15 } else { 30 }).await {
                return log(&format!("lydrad: running {} after registering again", hub::VERSION));
            }
            log(&format!("lydrad: still down after registering again (settle {settle} s)"));
        }
    };
    let registered = marker.as_ref().and_then(|m| std::fs::read_to_string(m).ok());
    if ident.is_some() && registered != ident {
        log("lydrad: the app bundle changed since the last registration");
        return reregister().await;
    }
    let mut running = version().await;
    // A lydrad that launchd is starting answers within a few seconds.
    for _ in 0..10 {
        if running.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
        running = version().await;
    }
    let running = match running {
        Ok(v) => v,
        Err(e) => {
            log(&format!("lydrad: not answering ({e})"));
            return reregister().await;
        }
    };
    match (parse(&running), parse(hub::VERSION)) {
        (Some(r), Some(b)) if r < b => {}
        (Some(_), Some(_)) => return,
        _ => return log(&format!("lydrad: cannot compare versions {running} and {}; not restarting", hub::VERSION)),
    }
    log(&format!("lydrad: running {running}, bundled {}; restarting", hub::VERSION));
    if let Err(e) = kickstart().await {
        log(&format!("lydrad: restart failed: {e}"));
        return reregister().await;
    }
    if wait_bundled(30).await {
        return log(&format!("lydrad: restarted on {}", hub::VERSION));
    }
    log("lydrad: still not on the bundled version after 30 s");
    reregister().await;
}

/// Identity of the bundled lydrad file: inode, size and change time. A replaced bundle has a new one.
#[cfg(target_os = "macos")]
fn bundled_ident() -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::metadata(std::env::current_exe().ok()?.with_file_name("lydrad")).ok()?;
    Some(format!("{} {} {}", m.ino(), m.size(), m.ctime()))
}

/// Removes the job: boots it out, waits until launchd no longer has it and its process has
/// exited, unregisters it, waits until SMAppService reports it gone, then pauses `settle` seconds.
#[cfg(target_os = "macos")]
async fn remove_job(settle: u64) -> Result<(), String> {
    use std::time::Duration;
    let tick = Duration::from_millis(250);
    // launchd starts lydrad with a relative argv[0], so the pid comes from launchd, not pgrep.
    let pid = launchctl_out(&["print", &target()])
        .await
        .ok()
        .and_then(|o| o.lines().find_map(|l| l.trim().strip_prefix("pid = ").and_then(|p| p.trim().parse::<i32>().ok())));
    let _ = launchctl(&["bootout", &target()]).await;
    let mut gone = false;
    for _ in 0..80 {
        // SAFETY: signal 0 only checks that the pid exists.
        let alive = pid.is_some_and(|p| unsafe { libc::kill(p, 0) } == 0);
        if !alive && launchctl(&["print", &target()]).await.is_err() {
            gone = true;
            break;
        }
        tokio::time::sleep(tick).await;
    }
    mac::unregister();
    for _ in 0..40 {
        if matches!(mac::status(), DaemonState::NotRegistered | DaemonState::NotFound) {
            break;
        }
        tokio::time::sleep(tick).await;
    }
    tokio::time::sleep(Duration::from_secs(settle)).await;
    if gone { Ok(()) } else { Err("the old login item job was still loaded after 20 s".into()) }
}

#[cfg(target_os = "macos")]
async fn launchctl_out(args: &[&str]) -> Result<String, String> {
    let bin = std::env::var("LYDRA_LAUNCHCTL").unwrap_or_else(|_| "/bin/launchctl".into());
    let out = tokio::process::Command::new(bin).args(args).output().await.map_err(|e| format!("{:?}", e.kind()))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(format!("launchctl exit {:?}", out.status.code()))
    }
}

#[cfg(target_os = "macos")]
fn target() -> String {
    // SAFETY: getuid cannot fail.
    format!("gui/{}/{LABEL}", unsafe { libc::getuid() })
}

#[cfg(target_os = "macos")]
async fn launchctl(args: &[&str]) -> Result<(), String> {
    launchctl_out(args).await.map(|_| ())
}

/// `launchctl kickstart -k gui/<uid>/<label>`. `LYDRA_LAUNCHCTL` replaces the binary (tests, odd setups).
#[cfg(target_os = "macos")]
async fn kickstart() -> Result<(), String> {
    launchctl(&["kickstart", "-k", &target()]).await
}

