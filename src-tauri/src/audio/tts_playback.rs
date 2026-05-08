use parking_lot::Mutex;
use std::io::Cursor;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::OnceLock;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

enum PlaybackCommand {
    Play(Vec<u8>),
    Stop,
}

struct PlaybackChannel {
    command_tx: mpsc::Sender<PlaybackCommand>,
}

fn playback_channel_lock() -> &'static Mutex<Option<PlaybackChannel>> {
    static PLAYBACK_CHANNEL: OnceLock<Mutex<Option<PlaybackChannel>>> = OnceLock::new();
    PLAYBACK_CHANNEL.get_or_init(|| Mutex::new(None))
}

fn ensure_playback_thread(app_handle: AppHandle) -> Result<mpsc::Sender<PlaybackCommand>, String> {
    let mut channel_lock = playback_channel_lock().lock();

    if let Some(channel) = channel_lock.as_ref() {
        return Ok(channel.command_tx.clone());
    }

    let (command_tx, command_rx) = mpsc::channel::<PlaybackCommand>();
    let app_handle_for_thread = app_handle.clone();

    thread::Builder::new()
        .name("clicky-tts-playback".to_string())
        .spawn(move || {
            run_playback_thread(app_handle_for_thread, command_rx);
        })
        .map_err(|error| error.to_string())?;

    *channel_lock = Some(PlaybackChannel {
        command_tx: command_tx.clone(),
    });

    Ok(command_tx)
}

pub fn play_audio_bytes(app_handle: AppHandle, audio_bytes: Vec<u8>) -> Result<(), String> {
    let command_tx = ensure_playback_thread(app_handle)?;
    command_tx
        .send(PlaybackCommand::Play(audio_bytes))
        .map_err(|error| error.to_string())
}

pub fn stop_audio_playback(app_handle: AppHandle) -> Result<(), String> {
    let command_tx = ensure_playback_thread(app_handle)?;
    command_tx
        .send(PlaybackCommand::Stop)
        .map_err(|error| error.to_string())
}

fn run_playback_thread(app_handle: AppHandle, command_rx: mpsc::Receiver<PlaybackCommand>) {
    let (output_stream, output_stream_handle) = match rodio::OutputStream::try_default() {
        Ok(stream_pair) => stream_pair,
        Err(error) => {
            let _ = app_handle.emit(
                "audio://error",
                format!("failed to open audio output device: {error}"),
            );
            return;
        }
    };

    let mut current_sink: Option<rodio::Sink> = None;

    loop {
        match command_rx.recv_timeout(Duration::from_millis(60)) {
            Ok(PlaybackCommand::Stop) => {
                if let Some(sink) = current_sink.take() {
                    sink.stop();
                }
            }
            Ok(PlaybackCommand::Play(audio_bytes)) => {
                if let Some(previous_sink) = current_sink.take() {
                    previous_sink.stop();
                }

                match rodio::Decoder::new(Cursor::new(audio_bytes)) {
                    Ok(decoder) => match rodio::Sink::try_new(&output_stream_handle) {
                        Ok(sink) => {
                            sink.append(decoder);
                            current_sink = Some(sink);
                        }
                        Err(error) => {
                            let _ = app_handle.emit(
                                "audio://error",
                                format!("failed to create rodio sink: {error}"),
                            );
                        }
                    },
                    Err(error) => {
                        let _ = app_handle.emit(
                            "audio://error",
                            format!("failed to decode tts audio: {error}"),
                        );
                    }
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }

        if let Some(sink) = current_sink.as_ref() {
            if sink.empty() {
                current_sink = None;
                let _ = app_handle.emit("tts://done", serde_json::Value::Null);
            }
        }
    }

    drop(output_stream);
}
