mod ai;
mod app_state;
mod audio;
mod companion_manager;
mod config;
mod screen;
mod windows;

use app_state::{CompanionSnapshot, SharedCompanionState};
use base64::{engine::general_purpose, Engine as _};
use companion_manager::CompanionManager;
use screen::screen_capture::ScreenCapture;
use tauri::{Manager, RunEvent};

#[tauri::command]
fn capture_all_screens(app_handle: tauri::AppHandle) -> Result<Vec<ScreenCapture>, String> {
    screen::screen_capture::capture_all_screens_as_jpeg(&app_handle)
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

#[tauri::command]
fn start_mic_capture(app_handle: tauri::AppHandle) -> Result<(), String> {
    audio::microphone_capture::start_microphone_capture(app_handle)
}

#[tauri::command]
fn stop_mic_capture() -> Result<(), String> {
    audio::microphone_capture::stop_microphone_capture()
}

#[tauri::command]
fn play_tts_audio(audio_base64: String, app_handle: tauri::AppHandle) -> Result<(), String> {
    let audio_bytes = general_purpose::STANDARD
        .decode(audio_base64.as_bytes())
        .map_err(|error| format!("invalid base64 tts audio: {error}"))?;
    audio::tts_playback::play_audio_bytes(app_handle, audio_bytes)
}

#[tauri::command]
fn stop_tts_audio(app_handle: tauri::AppHandle) -> Result<(), String> {
    audio::tts_playback::stop_audio_playback(app_handle)
}

#[tauri::command]
fn show_panel_window(app_handle: tauri::AppHandle) -> Result<(), String> {
    windows::panel_window::toggle_panel_window(&app_handle)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(SharedCompanionState::default())
        .setup(|app| {
            windows::tray::build_tray(app.handle())?;
            windows::overlay_window::prepare_overlay_window(app.handle())?;
            CompanionManager::start(app.handle());

            if let Some(panel_window) = app.handle().get_webview_window("panel") {
                let _ = panel_window.hide();
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_companion_snapshot,
            set_clicky_cursor_enabled,
            start_push_to_talk,
            stop_push_to_talk,
            parse_pointing_tag,
            capture_all_screens,
            start_mic_capture,
            stop_mic_capture,
            play_tts_audio,
            stop_tts_audio,
            show_panel_window
        ])
        .build(context)
        .expect("error while building Clicky");

    app.run(|_app_handle, event| {
        if let RunEvent::ExitRequested { api, code, .. } = event {
            if code.is_none() {
                api.prevent_exit();
            }
        }
    });
}
