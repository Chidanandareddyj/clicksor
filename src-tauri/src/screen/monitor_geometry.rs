use serde::Serialize;

#[allow(dead_code)]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorGeometry {
    pub screen_number: u32,
    pub origin_x: f64,
    pub origin_y: f64,
    pub width_logical: f64,
    pub height_logical: f64,
    pub scale_factor: f64,
}
