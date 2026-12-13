use std::io;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Manager, Window, WindowEvent,
};

const MAIN_WINDOW: &str = "main";
const OPEN: &str = "tray-open";
const HIDE: &str = "tray-hide";
const EXIT: &str = "tray-exit";

pub fn setup(app: &App) -> Result<(), Box<dyn std::error::Error>> {
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| io::Error::other("Main window is missing"))?;
    let icon = app
        .default_window_icon()
        .ok_or_else(|| io::Error::other("Default application icon is missing"))?;

    let open = MenuItem::with_id(app, OPEN, "Открыть", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, HIDE, "Скрыть", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, EXIT, "Выход", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &hide, &exit])?;

    TrayIconBuilder::with_id("main-tray")
        .icon(icon.clone())
        .tooltip(app.package_info().name.clone())
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            OPEN => show_main(app),
            HIDE => {
                if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                    log_window_error(window.hide());
                }
            }
            EXIT => crate::shutdown::request_exit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;

    // Tray actions remain available even if Windows cannot register the relaunch marker.
    let hwnd = window.hwnd()?.0;
    let activation = crate::windows_lifecycle::register(hwnd, app.handle().clone())
        .and_then(|()| crate::single_instance::mark_window(hwnd, &app.config().identifier));
    if let Err(error) = activation {
        eprintln!("Could not register the main window for activation: {error}");
    }
    Ok(())
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if window.label() == MAIN_WINDOW {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            log_window_error(window.hide());
        }
    }
}

pub(crate) fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        log_window_error(
            window
                .show()
                .and_then(|()| window.unminimize())
                .and_then(|()| window.set_focus()),
        );
    }
}

fn log_window_error(result: tauri::Result<()>) {
    if let Err(error) = result {
        eprintln!("Could not change main window visibility or focus: {error}");
    }
}
