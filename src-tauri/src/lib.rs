//! Lydra backend entrypoint: load settings, manage shared state, build the tray, start the sync scheduler.
pub mod adopt;
pub mod bootstrap;
mod choices;
mod cli_install;
mod daemon;
mod hub_view;
pub mod claude;
mod commands;
pub mod open;
pub mod scheduler;
pub mod settings;
mod setup;
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod sign_in_route;
mod state;
pub mod status_cli;
pub mod sync;
mod system_ops;
mod tools;
mod tray;
pub mod tray_icon;
pub mod tray_menu;

use state::AppState;
use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_autostart::ManagerExt as _;

pub fn run() {
    let mut builder = tauri::Builder::default();
    // A second launch focuses the first. Registered first, as the plugin requires.
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_main(app);
        }));
    }
    let app = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        // Open at login registers a LaunchAgent that passes --hidden, so the app starts in the tray.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .setup(|app| {
            let handle = app.handle().clone();
            let config = app.path().app_config_dir().expect("resolve app config dir");
            let home = app.path().home_dir().expect("resolve home dir");
            let settings_path = config.join("settings.json");
            let (settings, existed, load_warning) = settings::load(&settings_path);
            if !existed {
                let _ = settings::save(&settings_path, &settings);
            }
            let claude_config = state::claude_config_dir(&home);
            let paths = claude::SyncPaths {
                state_dir: app.path().app_data_dir().expect("resolve app data dir"),
                old_lock: home.join(".local/state/agent-setup/session-sync.lock"),
                claude_projects: home.join(".claude/projects"),
            };
            let data_dir = app.path().data_dir().expect("resolve data dir");
            let local_data_dir = app.path().local_data_dir().expect("resolve local data dir");
            let default_root = state::default_claude_root(
                &data_dir,
                &app.path().config_dir().expect("resolve config dir"),
                &local_data_dir,
            );
            app.manage(AppState {
                settings: Mutex::new(settings.clone()),
                settings_path,
                accounts_path: config.join("accounts.json"),
                paths,
                config_dir: claude_config.clone(),
                home: home.clone(),
                accounts_dir: claude::manage::accounts_dir(std::env::consts::OS, &default_root, &home),
                default_root,
                runner: Default::default(),
                wake: Default::default(),
                load_warning: Mutex::new(load_warning),
                accounts_lock: Mutex::new(()),
                opening: Default::default(),
                needs_you: Mutex::new(Vec::new()),
                last_tray: Mutex::new(None),
            });
            let state = handle.state::<AppState>();
            let mut settings = settings;
            let os_enabled = handle.autolaunch().is_enabled().unwrap_or(false);
            commands::apply_login(
                &handle,
                &mut settings,
                settings::login_action(!existed, os_enabled, cfg!(debug_assertions), None),
            );
            commands::apply_dock(&handle, &settings);
            *state.settings.lock().unwrap() = settings;
            // Accounts, frame colors and the old state, before the first pass reads them.
            let agent_setup =
                std::env::var_os("SESSION_SYNC_ACCOUNTS").map(std::path::PathBuf::from);
            let report = bootstrap::run(&bootstrap::Bootstrap {
                accounts_path: &state.accounts_path,
                config_dir: &state.config_dir,
                home: &home,
                old_state_dir: &home.join(".local/state/agent-setup"),
                paths: &state.paths,
                default_root: &state.default_root,
                accounts_dir: &state.accounts_dir,
                roaming: &data_dir,
                local: &local_data_dir,
                agent_setup_accounts: agent_setup.as_deref(),
                now_ms: state::now_ms(),
            });
            for e in &report.errors {
                state.log(&format!("first run: {e}"));
            }
            commands::end_sign_in_route(&handle);
            tray::build(&handle)?;
            // The window starts hidden (tauri.conf.json); an autostart launch keeps it that way.
            if !std::env::args().any(|a| a == "--hidden") {
                tray::show_main(&handle);
            }
            let h = handle.clone();
            let start_hub = move || {
                let state = h.state::<AppState>();
                #[cfg(windows)]
                if let Err(e) = h.path().home_dir().map_err(|_| "no home folder".to_string()).and_then(|home| cli_install::refresh(&home)) {
                    state.log(&format!("lydra command: {e}"));
                }
                let st = daemon::ensure(&|m| state.log(m));
                if st != daemon::DaemonState::Unsupported {
                    state.log(&format!("lydrad: {st:?}"));
                }
                if st == daemon::DaemonState::Enabled {
                    let h = h.clone();
                    tauri::async_runtime::spawn(daemon::restart_if_stale(move |m| h.state::<AppState>().log(m)));
                }
            };
            // systemd can answer slowly, a start on Windows takes a moment, and the window must not wait for either.
            if !cfg!(target_os = "macos") {
                std::thread::spawn(start_hub);
            } else {
                start_hub();
            }
            setup::watch_hub(handle.clone());
            #[cfg(unix)]
            tools::watch(handle.clone());
            scheduler::spawn(handle);
            Ok(())
        })
        // Close and Cmd+W hide the window; Quit lives in the tray menu.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_status,
            commands::get_settings,
            commands::update_settings,
            commands::tray_icons,
            commands::sync_now,
            commands::open_account,
            commands::refresh_antigravity_usage,
            commands::restart_all_claude,
            commands::set_needs_you,
            commands::save_frame,
            commands::add_account,
            commands::remove_account,
            commands::reorder_accounts,
            commands::set_account_group,
            commands::set_group_environments,
            commands::rename_group,
            commands::log_message,
            commands::quit_app,
            commands::install_cli,
            commands::open_login_items,
            hub_view::hub,
            tools::review,
            tools::tools,
            setup::setup_view,
            setup::setup_act,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Lydra");
    app.run(|app, event| {
        // A Dock click with no visible window brings it back (Qanary lacks this).
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } = event
        {
            tray::show_main(app);
        }
        #[cfg(not(target_os = "macos"))]
        if let tauri::RunEvent::Exit = event {
            commands::end_sign_in_route(app);
        }
    });
}
