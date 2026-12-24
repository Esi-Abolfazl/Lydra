//! System tray: builds the icon and menu from `tray_icon` and `tray_menu`, and keeps them current.
//! Mirrors Qanary `tray.rs`: runtime-drawn icon, left click shows and focuses the window (closing it hides it), menu changes go to the main thread
//! without waiting (a worker that waited while holding a lock could deadlock a menu click).
use crate::state::AppState;
use crate::tray_icon::{self, Style};
use crate::tray_menu::{self, Entry};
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

fn image(svg: &str) -> Image<'static> {
    let (px, w, h) = tray_icon::render(svg);
    Image::new_owned(px, w, h)
}

fn build_menu(app: &AppHandle, entries: &[Entry]) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    for e in entries {
        // muda reads a single "&" as a mnemonic marker and drops it; "&&" shows one.
        let mut e = e.clone();
        if let Entry::Item { label, .. } = &mut e {
            *label = label.replace('&', "&&");
        }
        match &e {
            Entry::Separator => menu.append(&PredefinedMenuItem::separator(app)?)?,
            Entry::Item {
                id,
                label,
                enabled,
                ring: Some((dot, pct)),
            } => menu.append(&IconMenuItem::with_id(
                app,
                id,
                label,
                *enabled,
                Some(image(&tray_icon::ring_svg(*dot, *pct))),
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
        &tray_menu::model(&[], &[], &None, false, false, &tray_menu::time_label),
    )?;
    let choice = tray_icon::choose(false, &[]);
    let style = Style::parse(&app.state::<AppState>().settings.lock().unwrap().tray_icon);
    let icon = image(&tray_icon::svg(style, choice));
    let tray = TrayIconBuilder::with_id("main").tooltip(choice.tooltip());
    let tray = if choice.is_template() { tray.icon_templated(icon) } else { tray.icon(icon) };
    tray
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
                show_main(tray.app_handle());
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
        // The window asks before it restarts anything.
        tray_menu::ID_RESTART_ALL => {
            show_main(app);
            let _ = app.emit(EVENT_NAVIGATE, "restart-all");
        }
        tray_menu::ID_NEEDS_MORE => {
            show_main(app);
            let _ = app.emit(EVENT_NAVIGATE, "needs");
        }
        // Windows installs a downloaded update on quit: the window does it, then calls `quit_app`.
        tray_menu::ID_QUIT if cfg!(windows) => {
            let _ = app.emit(EVENT_REQUEST_QUIT, ());
        }
        tray_menu::ID_QUIT => app.exit(0),
        id => {
            if let Some(need) = id.strip_prefix(tray_menu::ID_NEED_PREFIX) {
                show_main(app);
                let _ = app.emit(EVENT_NAVIGATE, format!("needs/{need}"));
            } else if let Some(acct) = id.strip_prefix(tray_menu::ID_ACCOUNT_PREFIX) {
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

/// Redraw the icon and menu from the current files and sync state. Cheap: it skips an unchanged result.
pub fn refresh(app: &AppHandle) {
    let (accounts, _) = app.state::<AppState>().status();
    refresh_with(app, &accounts);
}

/// `refresh` from a status the caller already read, so one poll reads the files once.
pub fn refresh_with(app: &AppHandle, accounts: &[crate::claude::status::AccountStatus]) {
    let state = app.state::<AppState>();
    // Held until the redraw is queued (which does not wait), so an older Needs You list or sync line never lands after a newer one.
    let mut shown = state.last_tray.lock().unwrap();
    let last = state.runner.last();
    let syncing = state.runner.is_running();
    let choice = tray_icon::choose(last.as_ref().is_some_and(|l| !l.ok), accounts);
    let style = Style::parse(&state.settings.lock().unwrap().tray_icon);
    let sync_active = state.sync_active();
    let needs = state.needs_you.lock().unwrap().clone();
    let entries = tray_menu::model(&needs, accounts, &last, syncing, sync_active, &tray_menu::time_label);
    if shown.as_ref() == Some(&(style, choice, entries.clone())) {
        return;
    }
    *shown = Some((style, choice, entries.clone()));
    #[cfg(target_os = "macos")]
    let title = tray_menu::badge(needs.len());
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(tray) = handle.tray_by_id("main") {
            let icon = Some(image(&tray_icon::svg(style, choice)));
            let _ = if choice.is_template() { tray.set_icon_templated(icon) } else { tray.set_icon(icon) };
            let _ = tray.set_tooltip(Some(choice.tooltip()));
            #[cfg(target_os = "macos")]
            let _ = tray.set_title(title);
            if let Ok(menu) = build_menu(&handle, &entries) {
                let _ = tray.set_menu(Some(menu));
            }
        }
    });
}
