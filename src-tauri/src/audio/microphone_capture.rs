use base64::{engine::general_purpose, Engine as _};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use parking_lot::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const TARGET_SAMPLE_RATE_HZ: u32 = 16_000;
const TARGET_CHANNELS: u16 = 1;
const CHUNK_SAMPLES: usize = 1_600; // 100 ms of 16 kHz mono.

struct MicSession {
    stop_signal: Arc<AtomicBool>,
    join_handle: Option<thread::JoinHandle<()>>,
}

fn mic_session_lock() -> &'static Mutex<Option<MicSession>> {
    static MIC_SESSION: OnceLock<Mutex<Option<MicSession>>> = OnceLock::new();
    MIC_SESSION.get_or_init(|| Mutex::new(None))
}

pub fn start_microphone_capture(app_handle: AppHandle) -> Result<(), String> {
    let mut session_lock = mic_session_lock().lock();

    if session_lock.is_some() {
        log::debug!("start_microphone_capture called while already running");
        return Ok(());
    }

    let stop_signal = Arc::new(AtomicBool::new(false));
    let stop_signal_for_thread = stop_signal.clone();
    let app_handle_for_thread = app_handle.clone();

    let join_handle = thread::Builder::new()
        .name("clicky-mic-capture".to_string())
        .spawn(move || {
            if let Err(error) = run_microphone_thread(app_handle_for_thread.clone(), stop_signal_for_thread) {
                let _ = app_handle_for_thread.emit("audio://error", error);
            }
        })
        .map_err(|error| error.to_string())?;

    *session_lock = Some(MicSession {
        stop_signal,
        join_handle: Some(join_handle),
    });

    log::info!("Microphone capture started");
    Ok(())
}

pub fn stop_microphone_capture() -> Result<(), String> {
    let session = {
        let mut session_lock = mic_session_lock().lock();
        session_lock.take()
    };

    if let Some(mut session) = session {
        log::info!("Stopping microphone capture");
        session.stop_signal.store(true, Ordering::SeqCst);
        if let Some(handle) = session.join_handle.take() {
            let _ = handle.join();
        }
    }

    Ok(())
}

fn run_microphone_thread(
    app_handle: AppHandle,
    stop_signal: Arc<AtomicBool>,
) -> Result<(), String> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or_else(|| "no default audio input device".to_string())?;

    let supported_config = device
        .default_input_config()
        .map_err(|error| format!("failed to read default input config: {error}"))?;

    let device_sample_rate = supported_config.sample_rate().0;
    let device_channel_count = supported_config.channels();
    let sample_format = supported_config.sample_format();
    let stream_config: cpal::StreamConfig = supported_config.into();

    let (sample_tx, sample_rx) = mpsc::channel::<Vec<f32>>();

    let stream = build_input_stream(
        &device,
        &stream_config,
        sample_format,
        device_channel_count,
        sample_tx,
    )?;

    let device_name = device.name().unwrap_or_else(|_| "unknown-device".to_string());
    log::info!(
        "Mic device selected: {device_name}, sample_rate={}, channels={}, sample_format={sample_format:?}",
        device_sample_rate,
        device_channel_count
    );

    stream
        .play()
        .map_err(|error| format!("failed to start mic stream: {error}"))?;

    let mut accumulated_target_samples: Vec<f32> = Vec::with_capacity(CHUNK_SAMPLES * 4);
    let mut emitted_chunk_count: u64 = 0;

    while !stop_signal.load(Ordering::SeqCst) {
        let received = match sample_rx.recv_timeout(Duration::from_millis(50)) {
            Ok(samples) => samples,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };

        let resampled = if device_sample_rate == TARGET_SAMPLE_RATE_HZ {
            received
        } else {
            resample_linear(&received, device_sample_rate, TARGET_SAMPLE_RATE_HZ)
        };

        accumulated_target_samples.extend(resampled);

        while accumulated_target_samples.len() >= CHUNK_SAMPLES {
            let chunk: Vec<f32> = accumulated_target_samples.drain(..CHUNK_SAMPLES).collect();
            let power_level = compute_audio_power_level(&chunk);
            let pcm_bytes = float_samples_to_pcm16_le_bytes(&chunk);
            let pcm_base64 = general_purpose::STANDARD.encode(pcm_bytes);

            let _ = app_handle.emit("audio://chunk", pcm_base64);
            let _ = app_handle.emit("audio://power", power_level);
            emitted_chunk_count += 1;

            if emitted_chunk_count % 25 == 0 {
                log::debug!(
                    "Mic chunks emitted: {emitted_chunk_count}, last_power_level={:.3}",
                    power_level
                );
            }
        }
    }

    log::info!("Microphone capture loop exiting");
    drop(stream);
    Ok(())
}

fn build_input_stream(
    device: &cpal::Device,
    stream_config: &cpal::StreamConfig,
    sample_format: cpal::SampleFormat,
    channel_count: u16,
    sample_tx: mpsc::Sender<Vec<f32>>,
) -> Result<cpal::Stream, String> {
    let error_callback = move |error: cpal::StreamError| {
        log::error!("[mic] stream error: {error}");
    };

    let make_mono = move |interleaved: &[f32]| -> Vec<f32> {
        if channel_count <= 1 {
            interleaved.to_vec()
        } else {
            let frame_count = interleaved.len() / channel_count as usize;
            let mut mono = Vec::with_capacity(frame_count);
            for frame_index in 0..frame_count {
                let frame_offset = frame_index * channel_count as usize;
                let mut sum = 0.0_f32;
                for channel_index in 0..channel_count as usize {
                    sum += interleaved[frame_offset + channel_index];
                }
                mono.push(sum / channel_count as f32);
            }
            mono
        }
    };

    match sample_format {
        cpal::SampleFormat::F32 => {
            let make_mono = make_mono.clone();
            let sample_tx = sample_tx.clone();
            device
                .build_input_stream(
                    stream_config,
                    move |data: &[f32], _info: &cpal::InputCallbackInfo| {
                        let mono = make_mono(data);
                        let _ = sample_tx.send(mono);
                    },
                    error_callback,
                    None,
                )
                .map_err(|error| format!("failed to build f32 input stream: {error}"))
        }
        cpal::SampleFormat::I16 => {
            let make_mono = make_mono.clone();
            let sample_tx = sample_tx.clone();
            device
                .build_input_stream(
                    stream_config,
                    move |data: &[i16], _info: &cpal::InputCallbackInfo| {
                        let floats: Vec<f32> = data.iter().map(|sample| *sample as f32 / 32_768.0).collect();
                        let mono = make_mono(&floats);
                        let _ = sample_tx.send(mono);
                    },
                    error_callback,
                    None,
                )
                .map_err(|error| format!("failed to build i16 input stream: {error}"))
        }
        cpal::SampleFormat::U16 => {
            let make_mono = make_mono.clone();
            let sample_tx = sample_tx.clone();
            device
                .build_input_stream(
                    stream_config,
                    move |data: &[u16], _info: &cpal::InputCallbackInfo| {
                        let floats: Vec<f32> = data
                            .iter()
                            .map(|sample| (*sample as f32 - 32_768.0) / 32_768.0)
                            .collect();
                        let mono = make_mono(&floats);
                        let _ = sample_tx.send(mono);
                    },
                    error_callback,
                    None,
                )
                .map_err(|error| format!("failed to build u16 input stream: {error}"))
        }
        other_format => Err(format!("unsupported sample format: {other_format:?}")),
    }
}

fn resample_linear(input_samples: &[f32], source_rate: u32, target_rate: u32) -> Vec<f32> {
    if input_samples.is_empty() {
        return Vec::new();
    }

    let resample_ratio = source_rate as f64 / target_rate as f64;
    let output_length = ((input_samples.len() as f64) / resample_ratio).floor() as usize;
    let mut output_samples = Vec::with_capacity(output_length);

    for output_index in 0..output_length {
        let source_position = output_index as f64 * resample_ratio;
        let source_index = source_position.floor() as usize;
        let interpolation_fraction = (source_position - source_position.floor()) as f32;
        let sample_a = input_samples.get(source_index).copied().unwrap_or(0.0);
        let sample_b = input_samples
            .get(source_index + 1)
            .copied()
            .unwrap_or(sample_a);
        output_samples.push(sample_a + (sample_b - sample_a) * interpolation_fraction);
    }

    output_samples
}

fn float_samples_to_pcm16_le_bytes(samples: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(samples.len() * 2);
    for sample in samples {
        let clamped = sample.clamp(-1.0, 1.0);
        let pcm_value = if clamped < 0.0 {
            (clamped * 32_768.0) as i16
        } else {
            (clamped * 32_767.0) as i16
        };
        bytes.extend_from_slice(&pcm_value.to_le_bytes());
    }
    bytes
}

fn compute_audio_power_level(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }

    let sum_of_squares: f32 = samples.iter().map(|sample| sample * sample).sum();
    let root_mean_square = (sum_of_squares / samples.len() as f32).sqrt();
    (root_mean_square * 8.0).clamp(0.0, 1.0)
}

#[allow(dead_code)]
pub const TARGET_DEEPGRAM_SAMPLE_RATE_HZ: u32 = TARGET_SAMPLE_RATE_HZ;
#[allow(dead_code)]
pub const TARGET_DEEPGRAM_CHANNEL_COUNT: u16 = TARGET_CHANNELS;
