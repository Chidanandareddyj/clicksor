use tauri::{AppHandle, LogicalPosition, Manager};
#[cfg(not(target_os = "windows"))]
use tauri::PhysicalPosition;

#[cfg(target_os = "windows")]
use windows::Win32::Foundation::POINT;
#[cfg(target_os = "windows")]
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

const PANEL_MARGIN_LOGICAL: f64 = 12.0;

pub fn toggle_panel_window(app_handle: &AppHandle) -> Result<(), String> {
    let Some(panel_window) = app_handle.get_webview_window("panel") else {
        return Err("panel window was not found".to_string());
    };

    if panel_window.is_visible().map_err(|error| error.to_string())? {
        panel_window.hide().map_err(|error| error.to_string())?;
        return Ok(());
    }

    position_panel_near_tray(app_handle);
    panel_window.show().map_err(|error| error.to_string())?;
    panel_window.set_focus().map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn position_panel_near_tray(app_handle: &AppHandle) {
    let Some(panel_window) = app_handle.get_webview_window("panel") else {
        return;
    };

    let scale_factor = panel_window.scale_factor().unwrap_or(1.0);
    let panel_size_logical = panel_window
        .inner_size()
        .ok()
        .map(|physical_size| (physical_size.width as f64 / scale_factor, physical_size.height as f64 / scale_factor))
        .unwrap_or((380.0, 540.0));

    unsafe {
        let mut cursor_point = POINT::default();
        if GetCursorPos(&mut cursor_point).is_err() {
            return;
        }

        let monitor_handle = MonitorFromPoint(cursor_point, MONITOR_DEFAULTTONEAREST);
        let mut monitor_info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };

        if !GetMonitorInfoW(monitor_handle, &mut monitor_info).as_bool() {
            return;
        }

        let work_right_physical = monitor_info.rcWork.right as f64;
        let work_bottom_physical = monitor_info.rcWork.bottom as f64;

        let work_right_logical = work_right_physical / scale_factor;
        let work_bottom_logical = work_bottom_physical / scale_factor;

        let panel_x_logical = work_right_logical - panel_size_logical.0 - PANEL_MARGIN_LOGICAL;
        let panel_y_logical = work_bottom_logical - panel_size_logical.1 - PANEL_MARGIN_LOGICAL;

        let _ = panel_window.set_position(LogicalPosition::new(panel_x_logical, panel_y_logical));
    }
}

#[cfg(not(target_os = "windows"))]
fn position_panel_near_tray(app_handle: &AppHandle) {
    let Some(panel_window) = app_handle.get_webview_window("panel") else {
        return;
    };
    let _ = panel_window.set_position(PhysicalPosition::new(40, 40));
}
