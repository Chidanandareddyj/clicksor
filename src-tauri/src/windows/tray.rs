use crate::windows::panel_window;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::AppHandle;

pub fn build_tray(app_handle: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let show_panel_item = MenuItem::with_id(app_handle, "show_panel", "Show Clicky", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app_handle, "quit", "Quit", true, None::<&str>)?;
    let tray_menu = Menu::with_items(app_handle, &[&show_panel_item, &quit_item])?;

    let mut tray_builder = TrayIconBuilder::with_id("clicky-tray")
        .tooltip("Clicky")
        .menu(&tray_menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id.as_ref() {
            "show_panel" => {
                let _ = panel_window::toggle_panel_window(app_handle);
            }
            "quit" => {
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray_icon, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = panel_window::toggle_panel_window(tray_icon.app_handle());
            }
        });

    if let Some(default_window_icon) = app_handle.default_window_icon() {
        tray_builder = tray_builder.icon(default_window_icon.clone());
    }

    tray_builder.build(app_handle)?;

    Ok(())
}
