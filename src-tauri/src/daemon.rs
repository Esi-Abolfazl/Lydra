//! Registers `lydrad` as a login agent (SMAppService) and restarts it after an app update.
use serde::Serialize;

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
    /// Not macOS, or a debug build (no bundle in `tauri dev`).
    Unsupported,
    /// The app runs from a quarantine path; nothing is registered until it is moved.
    Translocated,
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

    /// Unregisters and registers again, so Background Task Management records the bundle as it
    /// is now. Replacing the app bundle (an update, a reinstall) can leave the old record pointing
    /// at nothing; launchd then fails every spawn with EX_CONFIG.
    pub fn reregister() -> Result<(), isize> {
        // SAFETY: neither call has preconditions.
        let _ = unsafe { service().unregisterAndReturnError() };
        register()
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
        mac::status()
    }
    #[cfg(not(target_os = "macos"))]
    DaemonState::Unsupported
}

/// Registers the daemon when it is not registered. A turned-off daemon stays off: the user's choice wins.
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
/// on the bundled version, gets its login item registered again (see `mac::reregister`). So does a
/// replaced bundle: the old lydrad can still answer while the login item already points at nothing.
#[cfg(target_os = "macos")]
pub async fn restart_if_stale(log: impl Fn(&str)) {
    use std::time::Duration;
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
        if let Err(code) = mac::reregister() {
            return log(&format!("lydrad: register failed (NSError code {code})"));
        }
        if let (Some(m), Some(id)) = (&marker, &ident) {
            let _ = std::fs::write(m, id);
        }
        if wait_bundled(30).await {
            log(&format!("lydrad: running {} after registering again", hub::VERSION));
        } else {
            log("lydrad: still down after registering again");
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

/// `launchctl kickstart -k gui/<uid>/<label>`. `LYDRA_LAUNCHCTL` replaces the binary (tests, odd setups).
#[cfg(target_os = "macos")]
async fn kickstart() -> Result<(), String> {
    let bin = std::env::var("LYDRA_LAUNCHCTL").unwrap_or_else(|_| "/bin/launchctl".into());
    // SAFETY: getuid cannot fail.
    let uid = unsafe { libc::getuid() };
    let out = tokio::process::Command::new(bin)
        .args(["kickstart", "-k", &format!("gui/{uid}/{LABEL}")])
        .output()
        .await
        .map_err(|e| format!("{:?}", e.kind()))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("launchctl exit {:?}", out.status.code()))
    }
}
