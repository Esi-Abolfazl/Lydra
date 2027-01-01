//! Tauri commands, the thin layer between the window and the Rust core. Writes return what they saved.
use crate::claude::accounts::{self, Account, AccountKind};
use crate::claude::frames::{self, FrameError};
use crate::claude::real_path;
use crate::claude::status::AccountStatus;
use crate::open::{self, Outcome, QUIT_WAIT_SECS};
use crate::settings::{self, LoginAction, Settings, SettingsPatch};
use crate::sign_in_route::ROUTE;
use crate::state::{now_ms, AppState};
use crate::sync::OS_SYNC;
use crate::system_ops::SystemOps;
use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_notification::NotificationExt as _;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusPayload {
    pub accounts: Vec<AccountStatus>,
    /// Distinct group names across all accounts, sorted.
    pub groups: Vec<String>,
    /// The `groups` whose accounts share their saved environments too.
    pub environment_groups: Vec<String>,
    /// At least one group has 2 or more accounts.
    pub sync_active: bool,
    /// Scheduled-task problems, one line each (`status::task_warnings`).
    pub task_warnings: Vec<String>,
    pub sync: Option<crate::scheduler::LastSync>,
    pub syncing: bool,
    pub now_ms: i64,
    /// Sync is on for this OS.
    pub sync_enabled: bool,
    /// The accounts file could not be read.
    pub error: Option<String>,
    /// The sync line as the tray shows it: one text for both.
    pub sync_line: String,
    /// Full path of accounts.json, for the empty state.
    pub accounts_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    pub settings: Settings,
    /// `std::env::consts::OS`: the page shows Show in Dock on macOS only.
    pub os: &'static str,
    /// False in a debug build: the login item is never registered there.
    pub login_available: bool,
    /// A settings file problem, once.
    pub warning: Option<String>,
}

/// `async` runs it off the main thread: it reads files and the process table.
#[tauri::command(async)]
pub fn get_status(app: AppHandle, state: State<AppState>) -> StatusPayload {
    let (accounts, error) = state.status();
    // The window and the tray show one reading: refresh the tray from the same poll.
    crate::tray::refresh_with(&app, &accounts);
    let (sync, syncing) = (state.runner.last(), state.runner.is_running());
    let sync_active = state.sync_active();
    let mut groups: Vec<String> = vec![];
    for g in accounts.iter().filter_map(|a| a.group.as_deref()) {
        if !groups.iter().any(|x| crate::claude::accounts::group_key(x) == crate::claude::accounts::group_key(g)) {
            groups.push(g.to_string());
        }
    }
    groups.sort_by_key(|g| crate::claude::accounts::group_key(g));
    let on = state.settings.lock().unwrap().environment_groups.clone();
    StatusPayload {
        environment_groups: groups
            .iter()
            .filter(|g| on.contains(&crate::claude::accounts::group_key(g)))
            .cloned()
            .collect(),
        groups,
        sync_active,
        sync_line: crate::tray_menu::sync_line(&sync, syncing, sync_active, &crate::tray_menu::time_label),
        accounts_path: state.accounts_path.display().to_string(),
        task_warnings: crate::claude::status::task_warnings(&accounts),
        accounts,
        sync,
        syncing,
        now_ms: now_ms(),
        sync_enabled: OS_SYNC,
        error,
    }
}

#[tauri::command]
pub fn get_settings(app: AppHandle, state: State<AppState>) -> SettingsView {
    let mut settings = state.settings.lock().unwrap().clone();
    // The login item can change outside Lydra (System Settings): show what the OS has.
    settings::reconcile(&mut settings, app.autolaunch().is_enabled().ok());
    SettingsView {
        settings,
        os: std::env::consts::OS,
        login_available: settings::login_available(cfg!(debug_assertions)),
        warning: state.load_warning.lock().unwrap().take(),
    }
}

/// The Dock policy (macOS only; a no-op elsewhere).
pub fn apply_dock(app: &AppHandle, s: &Settings) {
    #[cfg(target_os = "macos")]
    {
        let policy = if s.show_in_dock {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        };
        let _ = app.set_activation_policy(policy);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, s);
}

/// Carries out the login-item decision, then reads the OS state back into `s` (the OS wins).
pub fn apply_login(app: &AppHandle, s: &mut Settings, action: LoginAction) {
    let login = app.autolaunch();
    let r = match action {
        LoginAction::Enable => login.enable(),
        LoginAction::Disable => login.disable(),
        LoginAction::Nothing => Ok(()),
    };
    if let Err(e) = r {
        app.state::<AppState>().log(&format!("open at login: {e}"));
    }
    settings::reconcile(s, login.is_enabled().ok());
}

#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    state: State<AppState>,
    patch: SettingsPatch,
) -> Result<Settings, String> {
    let dock_changed = patch.show_in_dock.is_some();
    let icon_changed = patch.tray_icon.is_some();
    let action = settings::login_action(false, false, cfg!(debug_assertions), patch.open_at_login);
    let saved = {
        let mut s = state.settings.lock().unwrap();
        let mut next = s.clone();
        next.apply(patch);
        apply_login(&app, &mut next, action);
        settings::save(&state.settings_path, &next).map_err(|e| e.to_string())?;
        *s = next.clone();
        next
    };
    apply_dock(&app, &saved);
    state.request_reschedule();
    if icon_changed {
        // Off the main thread: it reads files and the process table.
        let app = app.clone();
        std::thread::spawn(move || crate::tray::refresh(&app));
    }
    if dock_changed {
        // Switching the Dock policy drops focus: bring the window back so the tray icon stays reachable.
        crate::tray::show_main(&app);
    }
    crate::setup::changed(&app);
    Ok(saved)
}

#[derive(serde::Serialize)]
pub struct TrayPicture {
    svg: String,
    template: bool,
}

/// The tray icon styles for Settings, drawn by the same code as the tray. Each comes in its states: calm, warning,
/// nearly full, sync failed.
#[tauri::command]
pub fn tray_icons() -> std::collections::HashMap<&'static str, Vec<TrayPicture>> {
    use crate::tray_icon::{svg, IconChoice, IconState, STYLES};
    let states = [(IconState::Ok, 0.45, 0.3), (IconState::Warn, 0.7, 0.45), (IconState::Hot, 0.92, 0.6), (IconState::SyncError, 0.45, 0.3)];
    let draw = |style| {
        states
            .iter()
            .map(|&(state, five_hour, week)| {
                let c = IconChoice { state, five_hour, week };
                TrayPicture { svg: svg(style, c), template: c.is_template() }
            })
            .collect()
    };
    STYLES.iter().map(|&(name, style)| (name, draw(style))).collect()
}

#[tauri::command]
pub fn sync_now(state: State<AppState>) {
    state.request_sync();
}

pub fn notifier(app: &AppHandle) -> impl Fn(&str) + '_ {
    move |msg: &str| {
        let _ = app.notification().builder().title("Lydra").body(msg).show();
    }
}

/// The Open flow with the real OS layer. Blocks up to `QUIT_WAIT_SECS`: call it off the main thread.
pub fn open_blocking(app: &AppHandle, id: &str) -> Result<(), String> {
    let state = app.state::<AppState>();
    let accounts = state.accounts()?;
    if let Some(account) = accounts.iter().find(|a| a.id == id && a.is_gemini()) {
        crate::system_ops::open_gemini_terminal(&account.data_dir)?;
        crate::tray::refresh(app);
        return Ok(());
    }
    if let Some(account) = accounts.iter().find(|a| a.id == id && a.is_antigravity()) {
        let is_default = real_path(&account.data_dir) == real_path(&state.home);
        crate::system_ops::open_antigravity_terminal(&account.data_dir, is_default)?;
        crate::tray::refresh(app);
        return Ok(());
    }
    let claude_accounts: Vec<Account> = accounts.into_iter().filter(|a| a.is_claude()).collect();
    let notify = notifier(app);
    let sync_then = |after: &mut dyn FnMut()| {
        state.run_sync_then(Duration::from_secs(10), &notify, after);
    };
    let ops = SystemOps {
        roots: claude_accounts.iter().map(|a| a.data_dir.clone()).collect(),
        default_root: state.default_root.clone(),
        state_file: state.paths.state_file(),
        sync_then: &sync_then,
    };
    let out = open::open_guarded(&state.opening, &ops, &claude_accounts, id, &state.default_root);
    crate::tray::refresh(app);
    let out = out?;
    if let Some(account) = claude_accounts.iter().find(|a| a.id == id) {
        route_sign_in(app, account);
    }
    match out {
        Outcome::Launched | Outcome::Raised => Ok(()),
        Outcome::TimedOut => Err(format!(
            "Claude did not quit in {QUIT_WAIT_SECS} s. Quit it to load new sessions."
        )),
    }
}

/// Linux: the account opened last gets the browser's sign-in link while it waits for its sign-in.
fn route_sign_in(app: &AppHandle, account: &Account) {
    end_sign_in_route(app);
    let state = app.state::<AppState>();
    let is_default = real_path(&account.data_dir) == real_path(&state.default_root);
    if !cfg!(target_os = "linux") || is_default || accounts::uuid(account).is_some() {
        return;
    }
    let (waiting, lookup, logger) = (account.clone(), app.clone(), app.clone());
    let started = app.path().data_dir().map_err(|e| e.to_string()).and_then(|dir| {
        let removed = move |a: &Account| lookup.state::<AppState>().accounts().is_ok_and(|all| all.iter().all(|x| x.id != a.id));
        let done = move || accounts::uuid(&waiting).is_some() || removed(&waiting);
        let log = move |m: &str| logger.state::<AppState>().log(m);
        ROUTE.start(dir, &account.data_dir, done, log).map_err(|e| e.to_string())
    });
    if let Err(e) = started {
        state.log(&format!("sign-in route: {e}"));
        notifier(app)("The browser will send this sign-in to your default account. The log in Lydra's data folder says why.");
    }
}

/// Links open the default account again.
pub fn end_sign_in_route(app: &AppHandle) {
    if !cfg!(target_os = "linux") {
        return;
    }
    let ended = app.path().data_dir().map_err(|e| e.to_string()).and_then(|d| ROUTE.stop(&d).map_err(|e| e.to_string()));
    if let Err(e) = ended {
        app.state::<AppState>().log(&format!("sign-in route: {e}"));
    }
}

/// How long a restart waits for a running scheduled pass. Longer than Open's 10 s: a restart relaunches every
/// window, so a missed sync would leave all of them without new sessions.
const RESTART_LOCK_WAIT: Duration = Duration::from_secs(120);

/// "Restart all Claude windows". Blocks up to `QUIT_WAIT_SECS`: call it off the main thread.
fn restart_all_blocking(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let accounts: Vec<Account> = state.accounts()?.into_iter().filter(|a| a.is_claude()).collect();
    let notify = notifier(app);
    let sync_then = |after: &mut dyn FnMut()| {
        if state
            .run_sync_then(RESTART_LOCK_WAIT, &notify, after)
            .is_none()
        {
            state.log("restart: no sync pass ran (the lock stayed busy). Claude windows relaunched without a fresh sync.");
        }
    };
    let ops = SystemOps {
        roots: accounts.iter().map(|a| a.data_dir.clone()).collect(),
        default_root: state.default_root.clone(),
        state_file: state.paths.state_file(),
        sync_then: &sync_then,
    };
    let out = open::restart_guarded(&state.opening, &ops, &accounts, &state.default_root);
    crate::tray::refresh(app);
    match out? {
        p if p.is_empty() => Ok(()),
        p => Err(p.join(" ")),
    }
}

#[tauri::command]
pub async fn restart_all_claude(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || restart_all_blocking(&app))
        .await
        .map_err(|e| e.to_string())?
}

/// The window's Needs You list, for the menu bar. The hidden window keeps sending it because its config turns
/// background throttling off; before macOS 14 that setting has no effect, so the number can go stale there.
#[tauri::command]
pub fn set_needs_you(app: AppHandle, items: Vec<crate::tray_menu::NeedsItem>) {
    {
        let state = app.state::<AppState>();
        let mut held = state.needs_you.lock().unwrap();
        if *held == items {
            return;
        }
        *held = items;
    }
    // The redraw reads files and processes: keep it off the main thread.
    std::thread::spawn(move || crate::tray::refresh(&app));
}

#[tauri::command]
pub async fn open_account(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_blocking(&app, &id))
        .await
        .map_err(|e| e.to_string())?
}

/// Creates an account: an `accounts.json` entry and its data folder. The error is the line the form shows.
#[tauri::command(async)]
pub fn add_account(
    app: AppHandle,
    state: State<AppState>,
    name: String,
    default_folder: bool,
    kind: Option<AccountKind>,
) -> Result<(), String> {
    let _one_writer = state
        .accounts_lock
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let kind = kind.unwrap_or(AccountKind::Claude);
    let folder = match kind {
        AccountKind::Claude if default_folder => Some(&*state.default_root),
        AccountKind::Antigravity if default_folder => Some(&*state.home),
        _ => None,
    };
    crate::claude::manage::add_account_kind(&state.accounts_path, &state.accounts_dir, &name, folder, kind)?;
    if kind == AccountKind::Antigravity {
        let h = app.clone();
        std::thread::spawn(move || {
            let st = h.state::<AppState>();
            if st.refresh_antigravity(0) {
                crate::tray::refresh(&h);
            }
        });
    }
    crate::tray::refresh(&app);
    crate::setup::changed(&app);
    Ok(())
}

/// Probes `agy usage --json` immediately for all Antigravity accounts and refreshes the tray.
#[tauri::command(async)]
pub fn refresh_antigravity_usage(app: AppHandle, state: State<AppState>) {
    if state.refresh_antigravity(0) {
        crate::tray::refresh(&app);
    }
}

/// Saves the order of the accounts. The tray lists them in the same order.
#[tauri::command(async)]
pub fn reorder_accounts(app: AppHandle, state: State<AppState>, ids: Vec<String>) -> Result<(), String> {
    let _one_writer = state
        .accounts_lock
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    crate::claude::manage::reorder(&state.accounts_path, &ids)?;
    crate::tray::refresh(&app);
    Ok(())
}

/// Puts an account in a sync group, or in none. A new member's sessions are copied to its group on the next pass.
#[tauri::command(async)]
pub fn set_account_group(
    app: AppHandle,
    state: State<AppState>,
    id: String,
    group: Option<String>,
) -> Result<crate::claude::accounts::Account, String> {
    move_accounts(&app, &state, &[(id, group)])?.pop().ok_or_else(|| "Nothing to move.".into())
}

/// All moves in one save, then one sync pass.
pub fn move_accounts(app: &AppHandle, state: &AppState, moves: &[(String, Option<String>)]) -> Result<Vec<Account>, String> {
    let moved = {
        let _one_writer = state
            .accounts_lock
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        crate::claude::manage::set_groups(&state.accounts_path, moves)?
    };
    state.request_sync();
    crate::tray::refresh(app);
    crate::setup::changed(app);
    Ok(moved)
}

/// Turns environment sync on or off for one sync group.
#[tauri::command(async)]
pub fn set_group_environments(app: AppHandle, state: State<AppState>, group: String, on: bool) -> Result<(), String> {
    let key = crate::claude::accounts::group_key(&group);
    state.edit_settings(|s| {
        s.environment_groups.retain(|k| *k != key);
        if on {
            s.environment_groups.push(key);
        }
    })?;
    state.request_sync();
    crate::setup::changed(&app);
    Ok(())
}

/// Renames a sync group. Its accounts, its environment switch and its sync history stay.
#[tauri::command(async)]
pub fn rename_group(app: AppHandle, state: State<AppState>, from: String, to: String) -> Result<(), String> {
    use crate::claude::{accounts::group_key, environments, manage, runctl};
    {
        let _one_writer = state
            .accounts_lock
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        // A pass that runs now would save its lists under the old name.
        let locks = [&*state.paths.lock_file(), &*state.paths.old_lock];
        let _no_pass = runctl::acquire(&locks, Duration::from_secs(10))
            .map_err(|e| e.to_string())?
            .ok_or("A sync is running. Try again in a moment.")?;
        let on = state.settings.lock().unwrap().environment_groups.contains(&group_key(&from));
        let to = manage::rename_group(&state.accounts_path, &from, &to)?;
        // From here the group is renamed. A failure below only costs the switch (off) or the history (lists are joined).
        if on {
            state.edit_settings(|s| {
                s.environment_groups.retain(|k| *k != group_key(&from));
                s.environment_groups.push(group_key(&to));
            })?;
        }
        if let Err(e) = environments::rename_group(&state.paths, &from, &to) {
            state.log(&format!("environments.json: {e}"));
        }
        let sp = state.paths.state_file();
        let mut st = runctl::State::load(&sp);
        st.rename_group(&from, &to);
        if let Err(e) = st.save(&sp) {
            state.log(&format!("state.json: {e}"));
        }
    }
    state.request_sync();
    crate::tray::refresh(&app);
    crate::setup::changed(&app);
    Ok(())
}

/// Removes an account from Lydra. Its folder stays on disk unless `trash_folder` asks for the Trash (manage.rs rules).
#[tauri::command(async)]
pub fn remove_account(app: AppHandle, state: State<AppState>, id: String, trash_folder: bool) -> Result<(), String> {
    let _one_writer = state
        .accounts_lock
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    crate::claude::manage::remove_account(
        &state.accounts_path,
        &state.default_root,
        &state.accounts_dir,
        &id,
        &state.paths,
        trash_folder,
        &crate::claude::process::SysinfoSource,
    )?;
    state.request_sync(); // gives the others their own copy of what they shared with it
    crate::tray::refresh(&app);
    crate::setup::changed(&app);
    Ok(())
}

/// The window reports a problem (a failed update check) here, so it reaches `sync.log` and not only a console.
#[tauri::command]
pub fn log_message(state: State<AppState>, message: String) {
    state.log(&format!("window: {message}"));
}

/// Quit for real. The window calls it after installing a pending update (Windows only).
#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// Installs the `lydra` command (`cli_install`). Returns its path.
#[tauri::command]
pub fn install_cli(app: AppHandle) -> Result<String, String> {
    let home = app.path().home_dir().map_err(|_| "no home folder".to_string())?;
    let exe = std::env::current_exe().map_err(|_| "cannot find the app".to_string())?;
    crate::cli_install::install_cli(&home, &exe).map(|p| p.display().to_string())
}

/// Opens System Settings at Login Items, where the user can turn lydrad back on.
#[tauri::command]
pub fn open_login_items() {
    crate::daemon::open_login_items();
}

#[tauri::command(async)]
pub fn save_frame(
    app: AppHandle,
    state: State<AppState>,
    id: String,
    color: String,
    label: String,
) -> Result<(), String> {
    let account = state
        .accounts()?
        .into_iter()
        .find(|a| a.id == id)
        .ok_or_else(|| format!("Unknown account {id:?}."))?;
    let frame_id = if account.is_gemini() {
        format!("gemini-{}", account.id)
    } else if account.is_antigravity() {
        format!("antigravity-{}", account.id)
    } else {
        crate::claude::accounts::uuid(&account)
            .ok_or("Sign in to this account in Claude first.")?
    };
    let path = frames::frame_path(&state.config_dir, &frame_id);
    frames::set(&path, &color, Some(&label), now_ms()).map_err(|e| match e {
        FrameError::BadColor => "That color is not allowed.".to_string(),
        FrameError::BadLabel => "Use up to 16 characters, without : or ,".to_string(),
        FrameError::Io(m) => m,
    })?;
    crate::tray::refresh(&app);
    Ok(())
}
