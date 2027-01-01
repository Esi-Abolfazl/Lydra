//! The built-in tools, Lydra Band and Retro (macOS and Linux). `delivery` installs and updates both. The window calls
//! `tools` for that and `review` for Retro; only the package's script reads or writes Retro's files, and the hub job
//! `retro` is the only owner of its on and off.
#[cfg(unix)]
mod claude_cli;
#[cfg(unix)]
mod codex_cli;
#[cfg(unix)]
mod gemini_cli;
#[cfg(unix)]
mod delivery;
#[cfg(unix)]
mod fetch;
#[cfg(unix)]
mod plugin;
#[cfg(unix)]
mod review;
#[cfg(unix)]
mod takeover;

use serde::Deserialize;
use serde_json::Value;
use tauri::AppHandle;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(not(unix), allow(dead_code))]
pub enum Op {
    View,
    Models,
    /// Gets the package and nothing else: an older Retro can then be moved.
    Download,
    Preview,
    Set { patch: Value },
    Note { id: String, words: String, by: String },
    Drop { id: String, by: String },
    Undo { id: String, by: String },
    Apply { id: String, by: String },
    Run { mode: String },
    Stop,
    /// One review's switch, day and time.
    Review { mode: String, on: Option<bool>, day: Option<u8>, time: Option<String> },
    Enable { patch: Option<Value>, time: Option<String> },
    Disable,
    TakeOver,
}

#[cfg(unix)]
pub(crate) use review::{CLAUDE_MODELS, GEMINI_MODELS, REVIEWS};

/// `review` without the publish, for `setup`.
#[cfg(unix)]
pub(crate) async fn run(app: &AppHandle, op: Op) -> Result<Value, String> {
    let settles = matches!(op, Op::Enable { .. } | Op::Disable | Op::TakeOver);
    let off = matches!(op, Op::Disable);
    // First, so an install that waits does not turn it on again.
    if off {
        delivery::settled(app)?;
        review::OFFS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    let enables = matches!(op, Op::Enable { .. });
    let ctx = place::context(app)?;
    if off && plugin::version(&ctx, plugin::RETRO).is_none() {
        return Ok(Value::Null);
    }
    let out = review::run(&ctx, &crate::hub_view::local_client, op).await?;
    if settles && !off {
        delivery::settled(app)?;
    }
    if enables {
        delivery::freshen(app, plugin::RETRO);
    }
    Ok(out)
}

/// The models of the ChatGPT plan, None when unknown. A failed read is kept too: every view asks, and `codex` must
/// not start more than once a minute for it.
#[cfg(unix)]
pub(crate) async fn codex_models(app: &AppHandle) -> Option<Vec<Value>> {
    static TRIED: claude_cli::Kept<Option<Vec<Value>>> = claude_cli::Kept::new();
    let codex = codex_cli::link(&place::context(app).ok()?)?;
    if let Some(value) = TRIED.get(&codex) {
        return value;
    }
    let value = codex_cli::models(&codex).await;
    TRIED.put(&codex, value.clone());
    value
}

/// Whether `codex` is signed in, None when it is missing or does not say. Kept, as the models are.
#[cfg(unix)]
pub(crate) async fn codex_signed_in(app: &AppHandle) -> Option<bool> {
    static TRIED: claude_cli::Kept<Option<bool>> = claude_cli::Kept::new();
    let codex = codex_cli::link(&place::context(app).ok()?)?;
    if let Some(value) = TRIED.get(&codex) {
        return value;
    }
    let value = codex_cli::signed_in(&codex).await;
    TRIED.put(&codex, value);
    value
}

#[cfg(unix)]
pub(crate) use codex_cli::sol as codex_sol;

/// One change of the tools at a time: two of them would undo each other. Never held through a download.
#[cfg(unix)]
static CHANGING: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());

/// What the window asks about the tools themselves.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(not(unix), allow(dead_code))]
pub enum ToolsOp {
    View,
    /// The first-launch step's Continue.
    Accept { band: bool, retro: bool },
    Set { tool: String, on: bool },
    /// Updates one tool, or tries its install again.
    Update { tool: String },
    Check,
}

#[tauri::command]
pub async fn tools(app: AppHandle, op: ToolsOp) -> Result<Value, String> {
    #[cfg(unix)]
    {
        let ctx = place::context(&app)?;
        match op {
            ToolsOp::View => return Ok(delivery::view(&app, &ctx).await),
            ToolsOp::Accept { band, retro } => delivery::accept(&app, band, retro)?,
            ToolsOp::Set { tool, on } => delivery::set(&app, &ctx, delivery::known(&tool)?, on, false).await?,
            ToolsOp::Update { tool } => delivery::refresh(&app, &ctx, delivery::known(&tool)?).await?,
            ToolsOp::Check => delivery::check(&app, &ctx).await?,
        }
        crate::setup::changed(&app);
        Ok(Value::Null)
    }
    #[cfg(not(unix))]
    {
        let _ = app;
        match op {
            ToolsOp::View => Ok(serde_json::json!({ "supported": false, "accepted": true, "claude": false, "band": null, "retro": null })),
            _ => Err("Lydra Band and Retro work on macOS and Linux only.".into()),
        }
    }
}

#[cfg(unix)]
pub(crate) use delivery::watch;

/// Whether Lydra Band is on, for `setup`. None: Claude did not say, or is not here.
#[cfg(unix)]
pub(crate) async fn band(app: &AppHandle) -> Option<bool> {
    let ctx = place::context(app).ok()?;
    delivery::view(app, &ctx).await.pointer("/band/on")?.as_bool().filter(|_| claude_cli::find(&ctx).is_some())
}

/// Turns Lydra Band on or off for `setup`, and returns once it is done.
#[cfg(unix)]
pub(crate) async fn set_band(app: &AppHandle, on: bool) -> Result<(), String> {
    delivery::set(app, &place::context(app)?, plugin::BAND, on, true).await
}

#[tauri::command]
pub async fn review(app: AppHandle, op: Op) -> Result<Value, String> {
    #[cfg(unix)]
    {
        let looked = matches!(op, Op::View);
        let out = run(&app, op).await?;
        if looked {
            let view = out.clone();
            tauri::async_runtime::spawn(async move { crate::setup::publish(&app, view).await });
        }
        Ok(out)
    }
    #[cfg(not(unix))]
    {
        let _ = app;
        match op {
            Op::View => Ok(serde_json::json!({ "state": "unsupported", "problem": null, "version": null, "time": null,
                "nextRunAt": null, "reviews": null, "brands": { "claude": { "signedIn": null, "problem": null },
                "chatgpt": { "signedIn": null, "problem": null }, "gemini": { "signedIn": null, "problem": null } }, "older": null, "data": null })),
            _ => Err("Retro works on macOS and Linux only.".into()),
        }
    }
}

/// Every folder and program the tool code touches, so nothing below asks the system on its own.
#[cfg(unix)]
pub struct Ctx {
    /// `<app data>/tools`.
    pub tools: std::path::PathBuf,
    pub home: std::path::PathBuf,
    pub claude_config: std::path::PathBuf,
    /// The Claude desktop app's data folder.
    pub desktop: std::path::PathBuf,
    pub launchctl: std::path::PathBuf,
    /// Look for `claude` and `codex` outside the home folder too. Never in a development build.
    pub system_claude: bool,
    /// The real user's home, set in a development build only: nothing under it may be used.
    pub forbidden: Option<std::path::PathBuf>,
    pub source: fetch::Source,
    /// This Lydra's version.
    pub app: semver::Version,
    pub log: Box<dyn Fn(&str) + Send + Sync>,
}

#[cfg(all(test, unix))]
impl Ctx {
    /// Every folder under `root`, and no program or network of this computer.
    pub fn test(root: &std::path::Path) -> Ctx {
        let home = root.join("home");
        Ctx {
            tools: root.join("tools"),
            claude_config: home.join(".claude"),
            desktop: home.join("desktop"),
            home,
            launchctl: "/usr/bin/false".into(),
            system_claude: false,
            forbidden: None,
            source: fetch::Source { base: String::new(), key: String::new() },
            app: semver::Version::new(1, 0, 0),
            log: Box::new(|_| {}),
        }
    }
}

#[cfg(unix)]
mod place {
    use super::fetch::Source;
    use super::Ctx;
    use crate::state::AppState;
    use std::os::unix::fs::MetadataExt;
    use std::path::{Path, PathBuf};
    use tauri::{AppHandle, Manager};

    /// The home entry of the password database: `HOME` can be changed, this cannot.
    #[cfg(debug_assertions)]
    fn real_home() -> Option<PathBuf> {
        use std::os::unix::ffi::OsStrExt;
        // SAFETY: getpwuid returns null or a record that lives until the next call; it is copied at once.
        let dir = unsafe {
            let p = libc::getpwuid(libc::getuid());
            if p.is_null() || (*p).pw_dir.is_null() {
                return None;
            }
            std::ffi::OsStr::from_bytes(std::ffi::CStr::from_ptr((*p).pw_dir).to_bytes()).to_owned()
        };
        Some(dir.into())
    }

    /// True when `dir` is surely not `home` or inside it. Compares files, not names, so a link, another letter case
    /// or `/System/Volumes/Data` does not pass. A folder that cannot be resolved does not pass either.
    pub fn outside(dir: &Path, home: &Path) -> bool {
        let id = |p: &Path| std::fs::metadata(p).map(|m| (m.dev(), m.ino()));
        let (Ok(home), Ok(real)) = (id(home), std::fs::canonicalize(dir)) else { return false };
        dir.is_absolute() && real.ancestors().all(|a| id(a).is_ok_and(|a| a != home))
    }

    /// A development build works only when every folder it could change is a scratch folder.
    #[cfg(debug_assertions)]
    fn scratch() -> Result<(PathBuf, PathBuf), String> {
        let refuse = || "A development build needs scratch folders in HOME, CLAUDE_CONFIG_DIR, LYDRA_HOME and LYDRA_TOOLS_DIR.".to_string();
        let real = real_home().ok_or_else(refuse)?;
        let mut tools = PathBuf::new();
        for name in ["HOME", "CLAUDE_CONFIG_DIR", "LYDRA_HOME", "LYDRA_TOOLS_DIR"] {
            let dir = PathBuf::from(std::env::var_os(name).ok_or_else(refuse)?);
            if !outside(&dir, &real) {
                return Err(refuse());
            }
            tools = dir;
        }
        Ok((tools, real))
    }

    pub fn context(app: &AppHandle) -> Result<Ctx, String> {
        #[cfg(debug_assertions)]
        let (tools, launchctl, system_claude, forbidden) = {
            let (tools, real) = scratch()?;
            // The real launchd is never asked from a development build.
            (tools, std::env::var_os("RETRO_LAUNCHCTL").map_or_else(|| "/usr/bin/false".into(), PathBuf::from), false, Some(real))
        };
        #[cfg(not(debug_assertions))]
        let (tools, launchctl, system_claude, forbidden) = (
            app.path().app_data_dir().map_err(|_| "Lydra has no data folder.")?.join("tools"),
            PathBuf::from("/bin/launchctl"),
            true,
            None,
        );
        let key = app.config().plugins.0.get("updater").and_then(|u| u["pubkey"].as_str()).unwrap_or_default().to_string();
        let source = Source { base: "https://github.com/Esi-Abolfazl/Lydra/releases/download/tools".into(), key };
        // A test list with its own key, in a development build only.
        #[cfg(debug_assertions)]
        let source = match (std::env::var("LYDRA_TOOLS_LIST"), std::env::var("LYDRA_TOOLS_KEY")) {
            (Ok(base), Ok(key)) => Source { base, key },
            _ => source,
        };
        let home = app.path().home_dir().map_err(|_| "Lydra has no home folder.")?;
        let log = app.clone();
        Ok(Ctx {
            claude_config: crate::state::claude_config_dir(&home),
            desktop: app.path().data_dir().map_err(|_| "Lydra has no data folder.")?.join("Claude"),
            tools,
            home,
            launchctl,
            system_claude,
            forbidden,
            source,
            app: app.package_info().version.clone(),
            log: Box::new(move |m| log.state::<AppState>().log(m)),
        })
    }
}
