#[allow(dead_code)]
pub struct TtsPlaybackState {
    pub is_playing: bool,
}

impl TtsPlaybackState {
    #[allow(dead_code)]
    pub fn idle() -> Self {
        Self { is_playing: false }
    }
}
