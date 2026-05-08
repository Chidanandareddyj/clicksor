mod ai;
mod app_state;
mod audio;
mod companion_manager;
mod config;
mod screen;
mod windows;

use app_state::{CompanionSnapshot, SharedCompanionState};
use companion_manager::CompanionManager;
use screen::screen_capture::ScreenCapture;

#[tauri::command]
fn capture_all_screens() -> Result<Vec<ScreenCapture>, String> {
    screen::screen_capture::capture_all_screens_as_jpeg()
}

#[tauri::command]
fn get_companion_snapshot(state: tauri::State<'_, SharedCompanionState>) -> CompanionSnapshot {
    state.snapshot()
}

#[tauri::command]
fn set_clicky_cursor_enabled(
    enabled: bool,
    state: tauri::State<'_, SharedCompanionState>,
    app_handle: tauri::AppHandle,
) -> Result<CompanionSnapshot, String> {
    let snapshot = state.set_clicky_cursor_enabled(enabled);
    windows::overlay_window::set_overlay_visibility(&app_handle, enabled)?;
    Ok(snapshot)
}

#[tauri::command]
fn start_push_to_talk(
    state: tauri::State<'_, SharedCompanionState>,
    app_handle: tauri::AppHandle,
) -> Result<CompanionSnapshot, String> {
    CompanionManager::start_push_to_talk(&state, &app_handle)
}

#[tauri::command]
fn stop_push_to_talk(
    state: tauri::State<'_, SharedCompanionState>,
    app_handle: tauri::AppHandle,
) -> Result<CompanionSnapshot, String> {
    CompanionManager::stop_push_to_talk(&state, &app_handle)
}

#[tauri::command]
fn parse_pointing_tag(response_text: String) -> ai::point_tag_parser::PointingParseResult {
    ai::point_tag_parser::parse_pointing_coordinates(&response_text)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(SharedCompanionState::default())
        .setup(|app| {
            windows::tray::build_tray(app.handle())?;
            windows::overlay_window::prepare_overlay_window(app.handle())?;
            CompanionManager::start(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_companion_snapshot,
            set_clicky_cursor_enabled,
            start_push_to_talk,
            stop_push_to_talk,
            parse_pointing_tag,
            capture_all_screens
        ])
        .run(tauri::generate_context!())
        .expect("error while running Clicky");
}
