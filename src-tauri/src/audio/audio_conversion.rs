#[allow(dead_code)]
pub const DEEPGRAM_SAMPLE_RATE_HZ: u32 = 16_000;
#[allow(dead_code)]
pub const DEEPGRAM_CHANNEL_COUNT: u16 = 1;

#[allow(dead_code)]
pub fn normalize_audio_power_level(raw_power_level: f32) -> f32 {
    raw_power_level.clamp(0.0, 1.0)
}
