//! System tray: builds the icon and menu from `tray_icon` and `tray_menu`, and keeps them current.
//! Mirrors Qanary `tray.rs`: runtime-drawn icon, left click toggles the window, menu changes go to the main thread
//! without waiting (a worker that waited while holding a lock could deadlock a menu click).
use crate::state::AppState;
use crate::tray_icon::{self, IconChoice, SIZE};
use crate::tray_menu::{self, Dot, Entry};
use tauri::{
    image::Image,
    menu::{IconMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};

pub const EVENT_NAVIGATE: &str = "navigate";
pub const EVENT_REQUEST_QUIT: &str = "request-quit";

/// Show, un-minimize and focus the main window.
pub fn show_main(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

fn toggle_main(app: &AppHandle) {
    match app.get_webview_window("main") {
        Some(w) if w.is_visible().unwrap_or(false) => {
            let _ = w.hide();
        }
        _ => show_main(app),
    }
}

fn icon_image(choice: IconChoice) -> Image<'static> {
    Image::new_owned(tray_icon::render(choice), SIZE, SIZE)
}

/// A filled circle in the icon palette, for the account rows.
fn dot_image(dot: Dot) -> Image<'static> {
    let rgb = tray_icon::dot_rgb(dot);
    let mut px = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    for y in 0..SIZE {
        for x in 0..SIZE {
            let d = ((x as f32 + 0.5 - 22.0).powi(2) + (y as f32 + 0.5 - 22.0).powi(2)).sqrt();
            let a = (16.0 - d + 0.5).clamp(0.0, 1.0);
            px.extend([rgb[0], rgb[1], rgb[2], (a * 255.0) as u8]);
        }
    }
    Image::new_owned(px, SIZE, SIZE)
}

fn build_menu(app: &AppHandle, entries: &[Entry]) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    for e in entries {
        match e {
            Entry::Separator => menu.append(&PredefinedMenuItem::separator(app)?)?,
            Entry::Item {
                id,
                label,
                enabled,
                dot: Some(d),
            } => menu.append(&IconMenuItem::with_id(
                app,
                id,
                label,
                *enabled,
                Some(dot_image(*d)),
                None::<&str>,
            )?)?,
            Entry::Item {
                id, label, enabled, ..
            } => menu.append(&MenuItem::with_id(app, id, label, *enabled, None::<&str>)?)?,
        }
    }
    Ok(menu)
}

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let menu = build_menu(
        app,
        &tray_menu::model(&[], &None, false, false, &tray_menu::time_label),
    )?;
    TrayIconBuilder::with_id("main")
        .icon(icon_image(tray_icon::choose(false, &[])))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            // A click fires for press and release; only the release counts.
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        tray_menu::ID_OPEN => show_main(app),
        tray_menu::ID_SYNC_NOW => app.state::<AppState>().request_sync(),
        tray_menu::ID_SETTINGS => {
            show_main(app);
            let _ = app.emit(EVENT_NAVIGATE, "settings");
        }
        // Windows installs a downloaded update on quit: the window does it, then calls `quit_app`.
        tray_menu::ID_RESTART_ALL => {
            let app = app.clone();
            std::thread::spawn(move || {
                if let Err(e) = crate::commands::restart_all_blocking(&app) {
                    app.state::<AppState>().log(&format!("restart all: {e}"));
                    crate::commands::notifier(&app)(&e);
                }
            });
        }
        tray_menu::ID_QUIT if cfg!(windows) => {
            let _ = app.emit(EVENT_REQUEST_QUIT, ());
        }
        tray_menu::ID_QUIT => app.exit(0),
        id => {
            if let Some(acct) = id.strip_prefix(tray_menu::ID_ACCOUNT_PREFIX) {
                let (app, acct) = (app.clone(), acct.to_string());
                std::thread::spawn(move || {
                    if let Err(e) = crate::commands::open_blocking(&app, &acct) {
                        app.state::<AppState>().log(&format!("open {acct}: {e}"));
                    }
                });
            }
        }
    }
}

/// The unread count next to the icon (macOS menu bar); blank at 0.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn set_unread(app: &AppHandle, n: usize) {
    let title = match n {
        0 => None,
        1..=99 => Some(n.to_string()),
        _ => Some("99+".to_string()),
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(tray) = handle.tray_by_id("main") {
            let _ = tray.set_title(title);
        }
    });
}

/// Redraw the icon and menu from the current files and sync state. Cheap: it skips an unchanged result.
pub fn refresh(app: &AppHandle) {
    let (accounts, _) = app.state::<AppState>().status();
    refresh_with(app, &accounts);
}

/// `refresh` from a status the caller already read, so one poll reads the files once.
pub fn refresh_with(app: &AppHandle, accounts: &[crate::claude::status::AccountStatus]) {
    let state = app.state::<AppState>();
    let last = state.runner.last();
    let syncing = state.runner.is_running();
    let choice = tray_icon::choose(last.as_ref().is_some_and(|l| !l.ok), accounts);
    let entries = tray_menu::model(accounts, &last, syncing, state.sync_active(), &tray_menu::time_label);
    {
        let mut shown = state.last_tray.lock().unwrap();
        if shown.as_ref() == Some(&(choice, entries.clone())) {
            return;
        }
        *shown = Some((choice, entries.clone()));
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(tray) = handle.tray_by_id("main") {
            let _ = tray.set_icon(Some(icon_image(choice)));
            if let Ok(menu) = build_menu(&handle, &entries) {
                let _ = tray.set_menu(Some(menu));
            }
        }
    });
}
