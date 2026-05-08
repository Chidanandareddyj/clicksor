use serde::Serialize;
use std::sync::Mutex;

#[allow(dead_code)]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CompanionVoiceState {
    Idle,
    Listening,
    Processing,
    Responding,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionSnapshot {
    pub voice_state: CompanionVoiceState,
    pub last_transcript: Option<String>,
    pub current_audio_power_level: f32,
    pub has_microphone_permission: bool,
    pub has_screen_capture_permission: bool,
    pub is_overlay_visible: bool,
    pub is_clicky_cursor_enabled: bool,
    pub selected_model: String,
}

#[derive(Debug)]
struct CompanionStateInner {
    voice_state: CompanionVoiceState,
    last_transcript: Option<String>,
    current_audio_power_level: f32,
    has_microphone_permission: bool,
    has_screen_capture_permission: bool,
    is_overlay_visible: bool,
    is_clicky_cursor_enabled: bool,
    selected_model: String,
}

#[derive(Debug)]
pub struct SharedCompanionState {
    inner: Mutex<CompanionStateInner>,
}

impl Default for SharedCompanionState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(CompanionStateInner {
                voice_state: CompanionVoiceState::Idle,
                last_transcript: None,
                current_audio_power_level: 0.0,
                has_microphone_permission: false,
                has_screen_capture_permission: false,
                is_overlay_visible: false,
                is_clicky_cursor_enabled: true,
                selected_model: "openai/gpt-4o".to_string(),
            }),
        }
    }
}

impl SharedCompanionState {
    pub fn snapshot(&self) -> CompanionSnapshot {
        let inner = self.inner.lock().expect("companion state poisoned");
        CompanionSnapshot {
            voice_state: inner.voice_state.clone(),
            last_transcript: inner.last_transcript.clone(),
            current_audio_power_level: inner.current_audio_power_level,
            has_microphone_permission: inner.has_microphone_permission,
            has_screen_capture_permission: inner.has_screen_capture_permission,
            is_overlay_visible: inner.is_overlay_visible,
            is_clicky_cursor_enabled: inner.is_clicky_cursor_enabled,
            selected_model: inner.selected_model.clone(),
        }
    }

    pub fn set_voice_state(&self, voice_state: CompanionVoiceState) -> CompanionSnapshot {
        let mut inner = self.inner.lock().expect("companion state poisoned");
        inner.voice_state = voice_state;
        drop(inner);
        self.snapshot()
    }

    pub fn set_clicky_cursor_enabled(&self, enabled: bool) -> CompanionSnapshot {
        let mut inner = self.inner.lock().expect("companion state poisoned");
        inner.is_clicky_cursor_enabled = enabled;
        inner.is_overlay_visible = enabled;
        drop(inner);
        self.snapshot()
    }

    #[allow(dead_code)]
    pub fn set_last_transcript(&self, transcript: Option<String>) -> CompanionSnapshot {
        let mut inner = self.inner.lock().expect("companion state poisoned");
        inner.last_transcript = transcript;
        drop(inner);
        self.snapshot()
    }
}
