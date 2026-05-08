use serde::Serialize;

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PointingCoordinate {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PointingParseResult {
    pub spoken_text: String,
    pub coordinate: Option<PointingCoordinate>,
    pub element_label: Option<String>,
    pub screen_number: Option<u32>,
}

pub fn parse_pointing_coordinates(response_text: &str) -> PointingParseResult {
    let trimmed_response_text = response_text.trim();

    if let Some(spoken_text) = trimmed_response_text.strip_suffix("[POINT:none]") {
        return PointingParseResult {
            spoken_text: spoken_text.trim().to_string(),
            coordinate: None,
            element_label: Some("none".to_string()),
            screen_number: None,
        };
    }

    let Some(point_tag_start_index) = trimmed_response_text.rfind("[POINT:") else {
        return PointingParseResult {
            spoken_text: trimmed_response_text.to_string(),
            coordinate: None,
            element_label: None,
            screen_number: None,
        };
    };

    if !trimmed_response_text.ends_with(']') {
        return PointingParseResult {
            spoken_text: trimmed_response_text.to_string(),
            coordinate: None,
            element_label: None,
            screen_number: None,
        };
    }

    let spoken_text = trimmed_response_text[..point_tag_start_index].trim().to_string();
    let tag_contents = &trimmed_response_text[point_tag_start_index + "[POINT:".len()
        ..trimmed_response_text.len() - 1];

    let mut tag_parts = tag_contents.split(':');
    let coordinate_part = tag_parts.next().unwrap_or_default();
    let element_label = tag_parts
        .next()
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .map(ToString::to_string);
    let screen_number = tag_parts
        .next()
        .and_then(|screen_part| screen_part.trim().strip_prefix("screen"))
        .and_then(|screen_number| screen_number.parse::<u32>().ok());

    let mut coordinate_values = coordinate_part.split(',');
    let x = coordinate_values
        .next()
        .and_then(|value| value.trim().parse::<f64>().ok());
    let y = coordinate_values
        .next()
        .and_then(|value| value.trim().parse::<f64>().ok());

    match (x, y) {
        (Some(x), Some(y)) => PointingParseResult {
            spoken_text,
            coordinate: Some(PointingCoordinate { x, y }),
            element_label,
            screen_number,
        },
        _ => PointingParseResult {
            spoken_text: trimmed_response_text.to_string(),
            coordinate: None,
            element_label: None,
            screen_number: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_point_tag_with_label_and_screen() {
        let result = parse_pointing_coordinates("click there [POINT:120,240:run button:screen2]");

        assert_eq!(result.spoken_text, "click there");
        assert_eq!(result.coordinate, Some(PointingCoordinate { x: 120.0, y: 240.0 }));
        assert_eq!(result.element_label, Some("run button".to_string()));
        assert_eq!(result.screen_number, Some(2));
    }

    #[test]
    fn parses_none_tag() {
        let result = parse_pointing_coordinates("nothing to point at [POINT:none]");

        assert_eq!(result.spoken_text, "nothing to point at");
        assert_eq!(result.coordinate, None);
        assert_eq!(result.element_label, Some("none".to_string()));
    }
}
