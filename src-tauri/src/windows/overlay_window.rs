use tauri::{AppHandle, Manager};

pub fn prepare_overlay_window(app_handle: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if let Some(overlay_window) = app_handle.get_webview_window("overlay") {
        let _ = overlay_window.set_ignore_cursor_events(true);
        let _ = overlay_window.set_always_on_top(true);
        let _ = overlay_window.show();
    }

    Ok(())
}

pub fn set_overlay_visibility(app_handle: &AppHandle, visible: bool) -> Result<(), String> {
    let Some(overlay_window) = app_handle.get_webview_window("overlay") else {
        return Err("overlay window was not found".to_string());
    };

    if visible {
        overlay_window.show().map_err(|error| error.to_string())?;
    } else {
        overlay_window.hide().map_err(|error| error.to_string())?;
    }

    Ok(())
}
