use crate::app_state::{CompanionSnapshot, CompanionVoiceState, SharedCompanionState};
use crate::windows::overlay_window;
use tauri::{AppHandle, Emitter, Manager};

pub struct CompanionManager;

impl CompanionManager {
    pub fn start(app_handle: &AppHandle) {
        if let Some(overlay_window) = app_handle.get_webview_window("overlay") {
            let _ = overlay_window.hide();
        }

        crate::windows::shortcut_monitor::ShortcutMonitor::start(app_handle.clone());
    }

    pub fn start_push_to_talk(
        state: &SharedCompanionState,
        app_handle: &AppHandle,
    ) -> Result<CompanionSnapshot, String> {
        overlay_window::set_overlay_visibility(app_handle, true)?;
        let snapshot = state.set_voice_state(CompanionVoiceState::Listening);
        app_handle
            .emit("companion://snapshot", &snapshot)
            .map_err(|error| error.to_string())?;
        Ok(snapshot)
    }

    pub fn stop_push_to_talk(
        state: &SharedCompanionState,
        app_handle: &AppHandle,
    ) -> Result<CompanionSnapshot, String> {
        let transcript = "voice pipeline stub: Deepgram STT wiring comes next".to_string();
        state.set_last_transcript(Some(transcript));
        let snapshot = state.set_voice_state(CompanionVoiceState::Processing);
        app_handle
            .emit("companion://snapshot", &snapshot)
            .map_err(|error| error.to_string())?;
        Ok(snapshot)
    }
}
