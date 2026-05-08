use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
#[cfg(target_os = "windows")]
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_MENU, VK_SPACE};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetMessageW, SetWindowsHookExW, HHOOK, HC_ACTION, KBDLLHOOKSTRUCT, MSG,
    WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
};

static APP_HANDLE: OnceLock<Mutex<AppHandle>> = OnceLock::new();
static IS_PUSH_TO_TALK_PRESSED: AtomicBool = AtomicBool::new(false);
static LAST_COMBO_KIND: OnceLock<Mutex<&'static str>> = OnceLock::new();

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PushToTalkShortcutEvent {
    state: &'static str,
    source: &'static str,
}

pub struct ShortcutMonitor;

impl ShortcutMonitor {
    pub fn start(app_handle: AppHandle) {
        let _ = APP_HANDLE.set(Mutex::new(app_handle));

        #[cfg(target_os = "windows")]
        thread::spawn(move || unsafe {
            log::info!("Installing low-level keyboard hook for Ctrl+Alt push-to-talk");
            let Ok(_hook) = SetWindowsHookExW(WH_KEYBOARD_LL, Some(low_level_keyboard_proc), None, 0)
            else {
                log::error!("Failed to install low-level keyboard hook");
                emit_push_to_talk_error("failed to install low-level keyboard hook");
                return;
            };
            log::info!("Keyboard hook installed successfully, entering message loop");

            let mut message = MSG::default();
            while GetMessageW(&mut message, None, 0, 0).as_bool() {}
        });
    }
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn low_level_keyboard_proc(
    code: i32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if code == HC_ACTION as i32 {
        let keyboard_event = *(lparam.0 as *const KBDLLHOOKSTRUCT);
        let is_key_transition = matches!(
            wparam.0 as u32,
            WM_KEYDOWN | WM_SYSKEYDOWN | WM_KEYUP | WM_SYSKEYUP
        );

        if is_key_transition {
            let is_control_down = is_virtual_key_down(VK_CONTROL.0 as i32);
            let is_alt_down = is_virtual_key_down(VK_MENU.0 as i32);
            let is_space_down = is_virtual_key_down(VK_SPACE.0 as i32);
            let combo_source = if is_control_down && is_alt_down && is_space_down {
                Some("ctrl_alt_space")
            } else if is_control_down && is_alt_down {
                Some("ctrl_alt")
            } else {
                None
            };
            let should_be_pressed = combo_source.is_some();
            let was_pressed = IS_PUSH_TO_TALK_PRESSED.swap(should_be_pressed, Ordering::SeqCst);

            if should_be_pressed && !was_pressed {
                let source = combo_source.unwrap_or("ctrl_alt");
                log::info!(
                    "Push-to-talk pressed - emitting shortcut://push-to-talk pressed ({source})"
                );
                set_last_combo(source);
                emit_push_to_talk_state("pressed", source);
            } else if should_be_pressed && was_pressed {
                let source = combo_source.unwrap_or("ctrl_alt");
                if source != get_last_combo() {
                    set_last_combo(source);
                    emit_push_to_talk_state("pressed", source);
                }
            } else if !should_be_pressed && was_pressed {
                let source = get_last_combo();
                log::info!(
                    "Push-to-talk released - emitting shortcut://push-to-talk released ({source})"
                );
                emit_push_to_talk_state("released", source);
            }
        }

        let _ = keyboard_event;
    }

    CallNextHookEx(HHOOK(0), code, wparam, lparam)
}

#[cfg(target_os = "windows")]
unsafe fn is_virtual_key_down(virtual_key_code: i32) -> bool {
    GetAsyncKeyState(virtual_key_code) < 0
}

fn emit_push_to_talk_state(state: &'static str, source: &'static str) {
    let Some(app_handle_mutex) = APP_HANDLE.get() else {
        return;
    };

    let Ok(app_handle) = app_handle_mutex.lock() else {
        return;
    };

    log::debug!(
        "Emitting shortcut://push-to-talk with state: {state}, source: {source}"
    );
    let _ = app_handle.emit(
        "shortcut://push-to-talk",
        PushToTalkShortcutEvent { state, source },
    );
}

fn emit_push_to_talk_error(error: &'static str) {
    let Some(app_handle_mutex) = APP_HANDLE.get() else {
        return;
    };

    let Ok(app_handle) = app_handle_mutex.lock() else {
        return;
    };

    log::error!("Emitting shortcut://error: {}", error);
    let _ = app_handle.emit("shortcut://error", error);
}

fn set_last_combo(combo: &'static str) {
    let combo_lock = LAST_COMBO_KIND.get_or_init(|| Mutex::new("ctrl_alt"));
    if let Ok(mut last_combo) = combo_lock.lock() {
        *last_combo = combo;
    }
}

fn get_last_combo() -> &'static str {
    let combo_lock = LAST_COMBO_KIND.get_or_init(|| Mutex::new("ctrl_alt"));
    if let Ok(last_combo) = combo_lock.lock() {
        *last_combo
    } else {
        "ctrl_alt"
    }
}
