use tauri::{AppHandle, Manager};

pub fn toggle_panel_window(app_handle: &AppHandle) -> Result<(), String> {
    let Some(panel_window) = app_handle.get_webview_window("panel") else {
        return Err("panel window was not found".to_string());
    };

    if panel_window.is_visible().map_err(|error| error.to_string())? {
        panel_window.hide().map_err(|error| error.to_string())?;
    } else {
        panel_window.show().map_err(|error| error.to_string())?;
        panel_window.set_focus().map_err(|error| error.to_string())?;
    }

    Ok(())
}
