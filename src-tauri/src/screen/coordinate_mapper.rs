use serde::Serialize;

#[allow(dead_code)]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalPoint {
    pub x: f64,
    pub y: f64,
}

#[allow(dead_code)]
pub fn map_screenshot_pixel_to_global_point(
    screenshot_x: f64,
    screenshot_y: f64,
    screenshot_width_pixels: f64,
    screenshot_height_pixels: f64,
    display_origin_x: f64,
    display_origin_y: f64,
    display_width_logical: f64,
    display_height_logical: f64,
) -> GlobalPoint {
    let clamped_x = screenshot_x.clamp(0.0, screenshot_width_pixels);
    let clamped_y = screenshot_y.clamp(0.0, screenshot_height_pixels);
    let local_x = clamped_x * (display_width_logical / screenshot_width_pixels);
    let local_y = clamped_y * (display_height_logical / screenshot_height_pixels);

    GlobalPoint {
        x: display_origin_x + local_x,
        y: display_origin_y + local_y,
    }
}
