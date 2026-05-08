use base64::{engine::general_purpose, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::ExtendedColorType;
use screenshots::Screen;
use serde::Serialize;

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

pub fn capture_all_screens_as_jpeg() -> Result<Vec<ScreenCapture>, String> {
    let screens = Screen::all().map_err(|error| error.to_string())?;
    let mut captures = Vec::with_capacity(screens.len());

    for (screen_index, screen) in screens.iter().enumerate() {
        let image = screen.capture().map_err(|error| error.to_string())?;
        let width = image.width();
        let height = image.height();
        let rgba_bytes = image.into_raw();

        let mut jpeg_bytes = Vec::new();
        let mut encoder = JpegEncoder::new_with_quality(&mut jpeg_bytes, 72);
        encoder
            .encode(
                &rgba_bytes,
                width,
                height,
                ExtendedColorType::Rgba8,
            )
            .map_err(|error| error.to_string())?;

        captures.push(ScreenCapture {
            screen_number: (screen_index + 1) as u32,
            image_jpeg_base64: general_purpose::STANDARD.encode(jpeg_bytes),
            screenshot_width_pixels: width,
            screenshot_height_pixels: height,
            display_width_logical: width as f64,
            display_height_logical: height as f64,
            display_origin_x: screen.display_info.x as f64,
            display_origin_y: screen.display_info.y as f64,
            is_cursor_screen: screen_index == 0,
        });
    }

    Ok(captures)
}
