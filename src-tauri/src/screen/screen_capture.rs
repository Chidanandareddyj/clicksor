use crate::windows::overlay_window;
use base64::{engine::general_purpose, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::ExtendedColorType;
use screenshots::Screen;
use serde::Serialize;
use std::thread;
use std::time::Duration;
use tauri::AppHandle;

#[cfg(target_os = "windows")]
use windows::Win32::Foundation::POINT;
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenCapture {
    pub screen_number: u32,
    pub image_jpeg_base64: String,
    pub screenshot_width_pixels: u32,
    pub screenshot_height_pixels: u32,
    pub display_width_logical: f64,
    pub display_height_logical: f64,
    pub display_origin_x: f64,
    pub display_origin_y: f64,
    pub is_cursor_screen: bool,
}

pub fn capture_all_screens_as_jpeg(app_handle: &AppHandle) -> Result<Vec<ScreenCapture>, String> {
    let was_overlay_visible = overlay_window::hide_overlay_for_capture(app_handle);

    if was_overlay_visible {
        thread::sleep(Duration::from_millis(80));
    }

    let capture_result = capture_all_screens_inner();

    overlay_window::restore_overlay_after_capture(app_handle, was_overlay_visible);

    capture_result
}

fn capture_all_screens_inner() -> Result<Vec<ScreenCapture>, String> {
    let screens = Screen::all().map_err(|error| error.to_string())?;
    let cursor_position = current_cursor_position();
    let mut captures = Vec::with_capacity(screens.len());

    for (screen_index, screen) in screens.iter().enumerate() {
        let image = screen.capture().map_err(|error| error.to_string())?;
        let width = image.width();
        let height = image.height();
        let rgba_bytes = image.into_raw();

        let mut jpeg_bytes = Vec::new();
        let mut encoder = JpegEncoder::new_with_quality(&mut jpeg_bytes, 72);
        encoder
            .encode(&rgba_bytes, width, height, ExtendedColorType::Rgba8)
            .map_err(|error| error.to_string())?;

        let display_origin_x = screen.display_info.x as f64;
        let display_origin_y = screen.display_info.y as f64;
        let scale_factor = screen.display_info.scale_factor as f64;
        let display_width_logical = screen.display_info.width as f64;
        let display_height_logical = screen.display_info.height as f64;

        let is_cursor_screen = match cursor_position {
            Some((cursor_x, cursor_y)) => {
                let display_right = display_origin_x + display_width_logical;
                let display_bottom = display_origin_y + display_height_logical;
                cursor_x >= display_origin_x as i32
                    && cursor_x < display_right as i32
                    && cursor_y >= display_origin_y as i32
                    && cursor_y < display_bottom as i32
            }
            None => screen_index == 0,
        };

        captures.push(ScreenCapture {
            screen_number: (screen_index + 1) as u32,
            image_jpeg_base64: general_purpose::STANDARD.encode(jpeg_bytes),
            screenshot_width_pixels: width,
            screenshot_height_pixels: height,
            display_width_logical,
            display_height_logical,
            display_origin_x,
            display_origin_y,
            is_cursor_screen,
        });

        let _ = scale_factor;
    }

    if !captures.iter().any(|capture| capture.is_cursor_screen) {
        if let Some(first_capture) = captures.first_mut() {
            first_capture.is_cursor_screen = true;
        }
    }

    Ok(captures)
}

#[cfg(target_os = "windows")]
fn current_cursor_position() -> Option<(i32, i32)> {
    unsafe {
        let mut point = POINT::default();
        if GetCursorPos(&mut point).is_ok() {
            Some((point.x, point.y))
        } else {
            None
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn current_cursor_position() -> Option<(i32, i32)> {
    None
}
