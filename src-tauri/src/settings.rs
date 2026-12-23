//! App settings (`settings.json` in the app config dir). Mirrors Qanary `store.rs`: atomic write, a schema
//! version, and an unusable file is moved aside (never overwritten) before the app starts from defaults.
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

pub const CURRENT_SCHEMA: u32 = 1;
pub const MIN_SYNC_SECS: u64 = 30;
pub const MAX_SYNC_SECS: u64 = 3600;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub schema_version: u32,
    /// macOS only; the flag persists on other systems and does nothing there.
    pub show_in_dock: bool,
    pub open_at_login: bool,
    pub auto_update: bool,
    pub sync_interval_secs: u64,
    /// Keys of the sync groups whose accounts share their saved environments too. A new group is off.
    pub environment_groups: Vec<String>,
    /// Hub host (`.` is this Mac) to the newest notification ID the owner marked read.
    pub last_read: std::collections::BTreeMap<String, String>,
    /// Per host key: IDs above that host's `last_read` the owner marked read one by one.
    pub read_ids: std::collections::BTreeMap<String, Vec<String>>,
    /// launchd labels the owner picked to show under Jobs (read only, `adopt.rs`).
    pub adopted_labels: Vec<String>,
    /// How job log stamps show: `day` ("20 Dec 10:15:04"), `iso` ("2026-12-20 10:15:04") or `time` ("10:15:04").
    pub log_time_format: String,
    /// Which tray icon to draw, one of `tray_icon::STYLES`.
    pub tray_icon: String,
}

pub const LOG_TIME_FORMATS: [&str; 3] = ["day", "iso", "time"];

impl Default for Settings {
    fn default() -> Self {
        Settings {
            schema_version: CURRENT_SCHEMA,
            show_in_dock: true,
            open_at_login: true,
            auto_update: true,
            sync_interval_secs: 120,
            environment_groups: vec![],
            last_read: Default::default(),
            read_ids: Default::default(),
            adopted_labels: vec![],
            log_time_format: "day".into(),
            tray_icon: crate::tray_icon::STYLES[0].0.into(),
        }
    }
}

/// The Settings form's Save: `None` leaves a field as it is.
#[derive(Deserialize, Default, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct SettingsPatch {
    pub show_in_dock: Option<bool>,
    pub open_at_login: Option<bool>,
    pub auto_update: Option<bool>,
    pub sync_interval_secs: Option<u64>,
    pub log_time_format: Option<String>,
    pub tray_icon: Option<String>,
}

impl Settings {
    pub fn apply(&mut self, p: SettingsPatch) {
        if let Some(v) = p.show_in_dock {
            self.show_in_dock = v;
        }
        if let Some(v) = p.open_at_login {
            self.open_at_login = v;
        }
        if let Some(v) = p.auto_update {
            self.auto_update = v;
        }
        if let Some(v) = p.sync_interval_secs {
            self.sync_interval_secs = v;
        }
        if let Some(v) = p.log_time_format {
            self.log_time_format = v;
        }
        if let Some(v) = p.tray_icon {
            self.tray_icon = v;
        }
        self.normalize();
    }

    pub fn normalize(&mut self) {
        self.sync_interval_secs = self.sync_interval_secs.clamp(MIN_SYNC_SECS, MAX_SYNC_SECS);
        if !LOG_TIME_FORMATS.contains(&self.log_time_format.as_str()) {
            self.log_time_format = "day".into();
        }
        if !crate::tray_icon::STYLES.iter().any(|(name, _)| *name == self.tray_icon) {
            self.tray_icon = crate::tray_icon::STYLES[0].0.into();
        }
    }
}

/// Returns the settings, whether the file existed, and a warning when a file was unusable (it was moved aside).
pub fn load(path: &Path) -> (Settings, bool, Option<String>) {
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == ErrorKind::NotFound => return (Settings::default(), false, None),
        Err(e) => return quarantine(path, &format!("could not be read ({e})")),
    };
    let mut s: Settings = match serde_json::from_str(&text) {
        Ok(s) => s,
        Err(e) => return quarantine(path, &format!("is not valid ({e})")),
    };
    if s.schema_version > CURRENT_SCHEMA {
        return quarantine(
            path,
            &format!("was written by a newer Lydra (schema {})", s.schema_version),
        );
    }
    s.schema_version = CURRENT_SCHEMA;
    s.normalize();
    (s, true, None)
}

fn quarantine(path: &Path, reason: &str) -> (Settings, bool, Option<String>) {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let backup = path.with_extension(format!("json.bad-{ms}"));
    let msg = match fs::rename(path, &backup) {
        Ok(()) => format!(
            "The settings file {reason}. It was kept as {}. Lydra started with defaults.",
            backup.display()
        ),
        Err(e) => format!(
            "The settings file {reason} and could not be moved aside ({e}). Lydra started with defaults."
        ),
    };
    (Settings::default(), true, Some(msg))
}

pub fn save(path: &Path, s: &Settings) -> io::Result<()> {
    if let Some(d) = path.parent() {
        fs::create_dir_all(d)?;
    }
    let tmp = crate::claude::tmp_sibling(path);
    fs::write(&tmp, serde_json::to_vec_pretty(s)?)?;
    fs::rename(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum LoginAction {
    Enable,
    Disable,
    Nothing,
}

/// What to do about the login item. It is enabled on the first run (no settings file yet), when the user turns it
/// on, and again at each start while the OS has it on: that re-registers the running binary, so the item survives a
/// rename or move of the app. A debug build never enables it (it would register a dev binary). Otherwise the OS
/// state is left alone and read back into the setting (`reconcile`).
pub fn login_action(
    first_run: bool,
    os_enabled: bool,
    debug_build: bool,
    user_toggle: Option<bool>,
) -> LoginAction {
    match user_toggle {
        Some(false) => LoginAction::Disable,
        Some(true) if !debug_build => LoginAction::Enable,
        None if (first_run || os_enabled) && !debug_build => LoginAction::Enable,
        _ => LoginAction::Nothing,
    }
}

/// Whether the Open at login toggle can work in this build (false for a debug build).
pub fn login_available(debug_build: bool) -> bool {
    !debug_build
}

/// The OS state wins: the setting shows whether the login item exists.
pub fn reconcile(s: &mut Settings, os_enabled: Option<bool>) {
    if let Some(on) = os_enabled {
        s.open_at_login = on;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::tmp;

    #[test]
    fn login_item_decisions() {
        use LoginAction::*;
        // (first_run, os_enabled, debug, toggle) -> action
        for (args, want) in [
            ((true, false, false, None), Enable),
            ((true, false, true, None), Nothing),
            ((false, false, false, None), Nothing),
            ((false, false, true, None), Nothing),
            // On at the OS: re-register the running binary (a renamed or moved app keeps its login item).
            ((false, true, false, None), Enable),
            ((false, true, true, None), Nothing),
            ((false, false, false, Some(true)), Enable),
            ((false, false, true, Some(true)), Nothing),
            ((false, false, false, Some(false)), Disable),
            ((false, true, true, Some(false)), Disable),
        ] {
            assert_eq!(
                login_action(args.0, args.1, args.2, args.3),
                want,
                "{args:?}"
            );
        }
    }

    #[test]
    fn login_available_follows_whether_the_toggle_can_enable() {
        for debug in [true, false] {
            let can_enable = login_action(false, false, debug, Some(true)) == LoginAction::Enable;
            assert_eq!(login_available(debug), can_enable, "debug={debug}");
        }
        assert!(!login_available(true));
        assert!(login_available(false));
    }

    #[test]
    fn the_os_state_is_read_back_into_the_setting() {
        let mut s = Settings::default();
        reconcile(&mut s, Some(false));
        assert!(!s.open_at_login);
        reconcile(&mut s, Some(true));
        assert!(s.open_at_login);
        // A failed read leaves the saved value.
        reconcile(&mut s, None);
        assert!(s.open_at_login);
    }

    #[test]
    fn defaults_match_the_owner_decisions() {
        let s = Settings::default();
        assert!(s.show_in_dock && s.open_at_login && s.auto_update);
        assert!(s.environment_groups.is_empty());
        assert_eq!(s.sync_interval_secs, 120);
    }

    #[test]
    fn settings_round_trip_through_the_file() {
        let t = tmp();
        let p = t.path().join("cfg/settings.json");
        let mut s = Settings::default();
        s.apply(SettingsPatch {
            show_in_dock: Some(false),
            open_at_login: Some(false),
            auto_update: Some(false),
            sync_interval_secs: Some(300),
            log_time_format: Some("iso".into()),
            tray_icon: Some("tile".into()),
        });
        save(&p, &s).unwrap();
        let (back, existed, warn) = load(&p);
        assert_eq!((back, existed, warn), (s, true, None));
    }

    #[test]
    fn a_missing_file_gives_defaults_and_says_so() {
        let t = tmp();
        let (s, existed, warn) = load(&t.path().join("none.json"));
        assert_eq!((s, existed, warn), (Settings::default(), false, None));
    }

    #[test]
    fn a_patch_changes_only_the_given_fields() {
        let mut s = Settings::default();
        s.apply(SettingsPatch {
            auto_update: Some(false),
            ..Default::default()
        });
        assert_eq!(
            s,
            Settings {
                auto_update: false,
                ..Settings::default()
            }
        );
    }

    #[test]
    fn the_sync_interval_is_clamped() {
        let mut s = Settings::default();
        s.apply(SettingsPatch {
            sync_interval_secs: Some(1),
            ..Default::default()
        });
        assert_eq!(s.sync_interval_secs, MIN_SYNC_SECS);
        s.apply(SettingsPatch {
            sync_interval_secs: Some(10_000_000),
            ..Default::default()
        });
        assert_eq!(s.sync_interval_secs, MAX_SYNC_SECS);
        s.apply(SettingsPatch {
            log_time_format: Some("bogus".into()),
            tray_icon: Some("bogus".into()),
            ..Default::default()
        });
        assert_eq!((s.log_time_format.as_str(), s.tray_icon.as_str()), ("day", "dragons"));
    }

    #[test]
    fn a_missing_field_in_the_file_takes_its_default() {
        let t = tmp();
        let p = t.path().join("s.json");
        fs::write(&p, r#"{"schemaVersion":1,"autoUpdate":false}"#).unwrap();
        let (s, _, warn) = load(&p);
        assert!(!s.auto_update && s.open_at_login && warn.is_none());
    }

    #[test]
    fn an_unusable_file_is_moved_aside_not_overwritten() {
        let t = tmp();
        let p = t.path().join("s.json");
        fs::write(&p, "not json").unwrap();
        let (s, existed, warn) = load(&p);
        assert_eq!((s, existed), (Settings::default(), true));
        assert!(warn.unwrap().contains("not valid"));
        assert!(!p.exists());
        let kept = fs::read_dir(t.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .any(|e| e.file_name().to_string_lossy().contains(".bad-"));
        assert!(kept);
    }

    #[test]
    fn a_newer_schema_is_moved_aside() {
        let t = tmp();
        let p = t.path().join("s.json");
        fs::write(&p, r#"{"schemaVersion":99}"#).unwrap();
        let (_, _, warn) = load(&p);
        assert!(warn.unwrap().contains("newer"));
    }
}
