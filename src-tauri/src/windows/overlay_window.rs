use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager};

#[cfg(target_os = "windows")]
use windows::Win32::Foundation::HWND;
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, GetWindowLongW, SetWindowLongW, GWL_EXSTYLE, SM_CXVIRTUALSCREEN,
    SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, WS_EX_LAYERED, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
};

pub fn prepare_overlay_window(app_handle: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let Some(overlay_window) = app_handle.get_webview_window("overlay") else {
        return Ok(());
    };

    let _ = overlay_window.set_ignore_cursor_events(true);
    let _ = overlay_window.set_always_on_top(true);
    let _ = overlay_window.set_skip_taskbar(true);
    let _ = overlay_window.set_resizable(false);
    let _ = overlay_window.set_decorations(false);

    size_overlay_to_virtual_desktop(app_handle);
    apply_clickthrough_styles(app_handle);

    let _ = overlay_window.hide();
    Ok(())
}

pub fn set_overlay_visibility(app_handle: &AppHandle, visible: bool) -> Result<(), String> {
    let Some(overlay_window) = app_handle.get_webview_window("overlay") else {
        return Err("overlay window was not found".to_string());
    };

    if visible {
        size_overlay_to_virtual_desktop(app_handle);
        overlay_window.show().map_err(|error| error.to_string())?;
        apply_clickthrough_styles(app_handle);
    } else {
        overlay_window.hide().map_err(|error| error.to_string())?;
    }

    Ok(())
}

pub fn hide_overlay_for_capture(app_handle: &AppHandle) -> bool {
    let Some(overlay_window) = app_handle.get_webview_window("overlay") else {
        return false;
    };

    let was_visible = overlay_window.is_visible().unwrap_or(false);
    if was_visible {
        let _ = overlay_window.hide();
    }
    was_visible
}

pub fn restore_overlay_after_capture(app_handle: &AppHandle, was_visible: bool) {
    if !was_visible {
        return;
    }

    let Some(overlay_window) = app_handle.get_webview_window("overlay") else {
        return;
    };

    let _ = overlay_window.show();
    apply_clickthrough_styles(app_handle);
}

#[cfg(target_os = "windows")]
fn size_overlay_to_virtual_desktop(app_handle: &AppHandle) {
    let Some(overlay_window) = app_handle.get_webview_window("overlay") else {
        return;
    };

    unsafe {
        let virtual_x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let virtual_y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let virtual_width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let virtual_height = GetSystemMetrics(SM_CYVIRTUALSCREEN);

        if virtual_width <= 0 || virtual_height <= 0 {
            return;
        }

        let scale_factor = overlay_window.scale_factor().unwrap_or(1.0);
        let logical_x = virtual_x as f64 / scale_factor;
        let logical_y = virtual_y as f64 / scale_factor;
        let logical_width = virtual_width as f64 / scale_factor;
        let logical_height = virtual_height as f64 / scale_factor;

        let _ = overlay_window.set_position(LogicalPosition::new(logical_x, logical_y));
        let _ = overlay_window.set_size(LogicalSize::new(logical_width, logical_height));
    }
}

#[cfg(not(target_os = "windows"))]
fn size_overlay_to_virtual_desktop(_app_handle: &AppHandle) {}

#[cfg(target_os = "windows")]
fn apply_clickthrough_styles(app_handle: &AppHandle) {
    let Some(overlay_window) = app_handle.get_webview_window("overlay") else {
        return;
    };

    let _ = overlay_window.set_ignore_cursor_events(true);

    let raw_handle = match overlay_window.hwnd() {
        Ok(handle) => handle,
        Err(_) => return,
    };

    unsafe {
        let hwnd = HWND(raw_handle.0 as isize);
        let current_styles = GetWindowLongW(hwnd, GWL_EXSTYLE);
        let extended_styles = WS_EX_LAYERED.0
            | WS_EX_TRANSPARENT.0
            | WS_EX_TOOLWINDOW.0
            | WS_EX_NOACTIVATE.0;
        let new_styles = current_styles | extended_styles as i32;
        if new_styles != current_styles {
            SetWindowLongW(hwnd, GWL_EXSTYLE, new_styles);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_clickthrough_styles(_app_handle: &AppHandle) {}
