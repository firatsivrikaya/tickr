//! The drawing tools: how they are grouped, named and shown, and the keys that take them.

use crate::settings::{ToolGroup, tool_name};
use tickr_chart::drawing::{Kind, Tool};

pub struct ToolInfo {
    pub name: &'static str,
    pub group: ToolGroup,
    /// Which part of its group begins with it.
    pub section: &'static str,
    pub label: &'static str,
    pub key: &'static str,
    pub icon: &'static str,
}

const fn info(
    name: &'static str,
    group: ToolGroup,
    section: &'static str,
    label: &'static str,
    key: &'static str,
    icon: &'static str,
) -> ToolInfo {
    ToolInfo { name, group, section, label, key, icon }
}

impl ToolInfo {
    pub fn tool(&self) -> Tool {
        Tool::named(self.name).unwrap_or_default()
    }
}

pub const LONG_ICON: &str = r##"<rect x="2.5" y="2.5" width="11" height="6" rx="1" class="fill rail-up" /><rect x="2.5" y="8.5" width="11" height="5" rx="1" /><path d="M8 11.5V5M5.5 7.5 8 5l2.5 2.5" />"##;
pub const SHORT_ICON: &str = r##"<rect x="2.5" y="2.5" width="11" height="5" rx="1" /><rect x="2.5" y="7.5" width="11" height="6" rx="1" class="fill rail-down" /><path d="M8 4.5V11M5.5 8.5 8 11l2.5-2.5" />"##;

pub fn info_of(tool: Tool) -> Option<&'static ToolInfo> {
    TOOLS.iter().find(|t| t.name == tool_name(tool))
}

pub fn icon_of(tool: Tool) -> &'static str {
    match tool {
        Tool::Draw(Kind::Long) => LONG_ICON,
        Tool::Draw(Kind::Short) => SHORT_ICON,
        _ => info_of(tool).map_or("", |t| t.icon),
    }
}

/// The tool a letter takes together with Alt.
pub fn shortcut(letter: char) -> Option<Tool> {
    let kind = match letter {
        't' => Kind::Trend,
        'h' => Kind::HLine,
        'j' => Kind::HRay,
        'v' => Kind::VLine,
        'f' => Kind::Fib,
        'b' => Kind::Rect,
        'm' => Kind::Measure,
        'n' => Kind::Text,
        'w' => Kind::Arrow,
        'p' => Kind::Channel,
        'l' => Kind::Long,
        'k' => Kind::Short,
        _ => return None,
    };
    Some(Tool::Draw(kind))
}

#[rustfmt::skip]
pub static TOOLS: &[ToolInfo] = &[
    info("cursor", ToolGroup::Cursor, "Cursors", "Cross", "Esc", r##"<path d="M8 1.5v13M1.5 8h13" />"##),
    info("dot", ToolGroup::Cursor, "", "Dot", "", r##"<circle cx="8" cy="8" r="2.2" class="fill" />"##),
    info("arrowcursor", ToolGroup::Cursor, "", "Arrow", "", r##"<path d="M3 2v11l3-3 2 5 2-1-2-5h4z" />"##),
    info("demo", ToolGroup::Cursor, "", "Demonstration", "", r##"<circle cx="8" cy="8" r="6" stroke-opacity="0.5" /><circle cx="8" cy="8" r="2" class="fill" />"##),
    info("zoom", ToolGroup::Cursor, "Tools", "Zoom in (drag across the bars)", "", r##"<circle cx="6.5" cy="6.5" r="4.5" /><path d="M10 10l4.5 4.5M4.5 6.5h4M6.5 4.5v4" />"##),
    info("eraser", ToolGroup::Cursor, "", "Eraser", "", r##"<path d="M6 14h8M2.5 10.5 9 4l4 4-6 6H5.5z" /><path d="M5.5 7.5l4 4" />"##),
    info("trend", ToolGroup::Line, "Lines", "Trend line", "Alt+T", r##"<path d="M2.5 13.5 13.5 2.5" /><circle cx="2.5" cy="13.5" r="1.5" /><circle cx="13.5" cy="2.5" r="1.5" />"##),
    info("ray", ToolGroup::Line, "", "Ray", "", r##"<path d="M3 13 14 2" /><circle cx="3" cy="13" r="1.5" /><path d="M10.5 2H14v3.5" />"##),
    info("infoline", ToolGroup::Line, "", "Info line", "", r##"<path d="M2 14 9 7" /><circle cx="2" cy="14" r="1.3" /><circle cx="9" cy="7" r="1.3" /><rect x="9.5" y="1.5" width="5" height="4" rx="0.8" />"##),
    info("extended", ToolGroup::Line, "", "Extended line", "", r##"<path d="M1 15 15 1" /><circle cx="5.5" cy="10.5" r="1.4" /><circle cx="10.5" cy="5.5" r="1.4" />"##),
    info("trendangle", ToolGroup::Line, "", "Trend angle", "", r##"<path d="M2 13 13 4M2 13h12" /><path d="M8 13a6 6 0 0 0-1.2-3.6" />"##),
    info("arrow", ToolGroup::Line, "", "Arrow", "Alt+W", r##"<path d="M2.5 13.5 13 3" /><path d="M7.5 3H13v5.5" />"##),
    info("hline", ToolGroup::Line, "", "Horizontal line", "Alt+H", r##"<path d="M1 8h14" /><circle cx="8" cy="8" r="1.5" />"##),
    info("hray", ToolGroup::Line, "", "Horizontal ray", "Alt+J", r##"<path d="M4.5 8H15" /><circle cx="3" cy="8" r="1.5" />"##),
    info("vline", ToolGroup::Line, "", "Vertical line", "Alt+V", r##"<path d="M8 1v14" /><circle cx="8" cy="8" r="1.5" />"##),
    info("crossline", ToolGroup::Line, "", "Cross line", "", r##"<path d="M8 1v14M1 8h14" /><circle cx="8" cy="8" r="1.5" />"##),
    info("channel", ToolGroup::Line, "Channels", "Parallel channel", "Alt+P", r##"<path d="M1.5 11 11 3.5M5 14.5l9.5-7.5" /><circle cx="1.5" cy="11" r="1.2" /><circle cx="11" cy="3.5" r="1.2" />"##),
    info("flattop", ToolGroup::Line, "", "Flat top/bottom", "", r##"<path d="M1.5 4h13M1.5 13 14.5 7" /><circle cx="1.5" cy="13" r="1.2" /><circle cx="14.5" cy="7" r="1.2" />"##),
    info("regression", ToolGroup::Line, "", "Regression trend", "", r##"<path d="M1.5 6 14.5 1.5M1.5 14.5 14.5 10" /><path d="M1.5 10.2 14.5 5.8" stroke-dasharray="1.5 1.5" />"##),
    info("disjoint", ToolGroup::Line, "", "Disjoint channel", "", r##"<path d="M1.5 9 14.5 3M1.5 11l13 3" /><circle cx="1.5" cy="9" r="1.2" /><circle cx="14.5" cy="3" r="1.2" />"##),
    info("pitchfork", ToolGroup::Line, "Pitchforks", "Pitchfork", "", r##"<circle cx="2.2" cy="9" r="1.3" /><path d="M3.5 9H6M6 4v10M6 4h8M6 9h8M6 14h8" />"##),
    info("schiff", ToolGroup::Line, "", "Schiff pitchfork", "", r##"<circle cx="2.2" cy="11" r="1.3" /><path d="M3.5 10.3 6 9M6 4v10M6 4h8M6 9h8M6 14h8" />"##),
    info("modschiff", ToolGroup::Line, "", "Modified Schiff pitchfork", "", r##"<circle cx="3.5" cy="11.5" r="1.3" /><path d="M4.5 10.6 6 9M6 4v10M6 4h8M6 9h8M6 14h8" />"##),
    info("xabcd", ToolGroup::Pattern, "Chart patterns", "XABCD pattern", "", r##"<path d="M1.5 13 4.5 3l3 6 3-4 4 9" /><path d="M1.5 13 7.5 9" stroke-dasharray="1.5 1.5" />"##),
    info("cypher", ToolGroup::Pattern, "", "Cypher pattern", "", r##"<path d="M1.5 12 5 4l3 5 3-7 3.5 10" /><path d="M1.5 12 8 9" stroke-dasharray="1.5 1.5" />"##),
    info("headshoulders", ToolGroup::Pattern, "", "Head and shoulders", "", r##"<path d="M1 13 3.5 7 6 10l2-7 2 7 2.5-3 2.5 6" /><path d="M1 10h14" stroke-dasharray="1.5 1.5" />"##),
    info("abcd", ToolGroup::Pattern, "", "ABCD pattern", "", r##"<path d="M2 13 6 4l3 5 5-7" /><path d="M2 13l7-4" stroke-dasharray="1.5 1.5" />"##),
    info("trianglepattern", ToolGroup::Pattern, "", "Triangle pattern", "", r##"<path d="M1.5 3 5 13l3.5-7 3 4" /><path d="M1.5 3 14 9M5 13l9-4" stroke-dasharray="1.5 1.5" />"##),
    info("threedrives", ToolGroup::Pattern, "", "Three drives pattern", "", r##"<path d="M1 14 4 9l1.5 2L9 6l1.5 2L14 2" />"##),
    info("elliottimpulse", ToolGroup::Pattern, "Elliott waves", "Elliott impulse wave (12345)", "", r##"<path d="M1 14 4 9l2 2.5 3-7.5 2 3L15 2" />"##),
    info("elliottcorrection", ToolGroup::Pattern, "", "Elliott correction wave (ABC)", "", r##"<path d="M1.5 3 6 11l3-4 5 7" />"##),
    info("elliotttriangle", ToolGroup::Pattern, "", "Elliott triangle wave (ABCDE)", "", r##"<path d="M1 2 4 13 7 4l2.5 7.5L12 6l3 4" />"##),
    info("elliottdouble", ToolGroup::Pattern, "", "Elliott double combo wave (WXY)", "", r##"<path d="M1.5 3 6 10l3-4 5 8" />"##),
    info("elliotttriple", ToolGroup::Pattern, "", "Elliott triple combo wave (WXYXZ)", "", r##"<path d="M1 2 4 8l2-2 3 5 2-2 4 5" />"##),
    info("cyclic", ToolGroup::Pattern, "Cycles", "Cyclic lines", "", r##"<path d="M2 2v12M6 2v12M10 2v12M14 2v12" />"##),
    info("timecycles", ToolGroup::Pattern, "", "Time cycles", "", r##"<path d="M1 12a3.5 3.5 0 0 1 7 0 3.5 3.5 0 0 1 7 0M1 12h14" />"##),
    info("sineline", ToolGroup::Pattern, "", "Sine line", "", r##"<path d="M1 8c2-6 4-6 5 0s3 6 5 0 3-6 4 0" />"##),
    info("rect", ToolGroup::Shape, "Shapes", "Rectangle", "Alt+B", r##"<rect x="2.5" y="4" width="11" height="8" rx="1" />"##),
    info("rotrect", ToolGroup::Shape, "", "Rotated rectangle", "", r##"<path d="M2 9.5 9.5 2l4.5 4.5L6.5 14z" />"##),
    info("circle", ToolGroup::Shape, "", "Circle", "", r##"<circle cx="8" cy="8" r="5.8" />"##),
    info("ellipse", ToolGroup::Shape, "", "Ellipse", "", r##"<ellipse cx="8" cy="8" rx="6" ry="4.2" />"##),
    info("triangle", ToolGroup::Shape, "", "Triangle", "", r##"<path d="M8 3 14 13H2z" />"##),
    info("path", ToolGroup::Shape, "", "Path", "", r##"<path d="M2 13 6 6l4 5 4-8" /><path d="M11.5 3.5 14 3l.3 2.6" />"##),
    info("polyline", ToolGroup::Shape, "", "Polyline", "", r##"<path d="M2 12 5 4l5 6 4-7" /><circle cx="2" cy="12" r="1.2" /><circle cx="14" cy="3" r="1.2" />"##),
    info("arc", ToolGroup::Shape, "", "Arc", "", r##"<path d="M2 12a6.5 6.5 0 0 1 12 0" />"##),
    info("curve", ToolGroup::Shape, "", "Curve", "", r##"<path d="M2 13Q8 0 14 13" />"##),
    info("doublecurve", ToolGroup::Shape, "", "Double curve", "", r##"<path d="M1.5 13C5 0 11 16 14.5 3" />"##),
    info("brush", ToolGroup::Shape, "Brushes and arrows", "Brush", "", r##"<path d="M2 12.5c2-4 3.5 1.5 6-2s3.5-5.5 6-6.5" />"##),
    info("highlighter", ToolGroup::Shape, "", "Highlighter", "", r##"<path d="M2 11c3-3 5 1 8-2s3-4 4-5" stroke-width="3.2" stroke-opacity="0.45" />"##),
    info("arrowmarker", ToolGroup::Shape, "", "Arrow marker", "", r##"<path d="M2 12.5 9 5.5 7 4h6.5v6.5L12 8.5 5 15.5z" class="fill" />"##),
    info("arrowup", ToolGroup::Shape, "", "Arrow mark up", "", r##"<path d="M8 2 13 8H10v6H6V8H3z" class="fill" />"##),
    info("arrowdown", ToolGroup::Shape, "", "Arrow mark down", "", r##"<path d="M8 14 3 8h3V2h4v6h3z" class="fill" />"##),
    info("fib", ToolGroup::Fib, "Fibonacci", "Fibonacci retracement", "Alt+F", r##"<path d="M2 3h12M2 6.5h12M2 9.5h12M2 13h12" /><path d="M3 13 13 3" stroke-dasharray="1.5 1.5" />"##),
    info("fibext", ToolGroup::Fib, "", "Trend-based Fibonacci extension", "", r##"<path d="M6 2.5h8M6 5.5h8M6 8.5h8" /><path d="M1.5 14 4.5 9l3 4" stroke-dasharray="1.5 1.5" />"##),
    info("fibchannel", ToolGroup::Fib, "", "Fib channel", "", r##"<path d="M1.5 9 12 3M1.5 11.5 12 5.5M1.5 14 12 8" /><circle cx="14" cy="2" r="1.2" />"##),
    info("fibtimezone", ToolGroup::Fib, "", "Fib time zone", "", r##"<path d="M2 2v12M4 2v12M6.5 2v12M10.5 2v12" />"##),
    info("fibfan", ToolGroup::Fib, "", "Fib speed resistance fan", "", r##"<path d="M2 14 14 2M2 14 14 6M2 14 14 10M2 14 10 2M2 14 6 2" />"##),
    info("fibtime", ToolGroup::Fib, "", "Trend-based fib time", "", r##"<path d="M8 2v12M11 2v12M14.5 2v12" /><path d="M1.5 12 4 6l3 5" stroke-dasharray="1.5 1.5" />"##),
    info("fibcircles", ToolGroup::Fib, "", "Fib circles", "", r##"<circle cx="8" cy="8" r="2.5" /><circle cx="8" cy="8" r="4.5" /><circle cx="8" cy="8" r="6.5" />"##),
    info("fibspiral", ToolGroup::Fib, "", "Fib spiral", "", r##"<path d="M8.5 8.5a1 1 0 0 1-1.5-1.3 2.4 2.4 0 0 1 3.4 2.5 4 4 0 0 1-5.2 3A5.6 5.6 0 0 1 3 5a6.5 6.5 0 0 1 11.5 3" />"##),
    info("fibarcs", ToolGroup::Fib, "", "Fib speed resistance arcs", "", r##"<path d="M14 13a3 3 0 0 0-6 0M14 13a6 6 0 0 0-12 0" /><path d="M14 13 3 4" />"##),
    info("fibwedge", ToolGroup::Fib, "", "Fib wedge", "", r##"<path d="M2 13 14 3M2 13h12" /><path d="M8 13a6 6 0 0 0-1.4-3.8M12 13a10 10 0 0 0-2.4-6.4" />"##),
    info("pitchfan", ToolGroup::Fib, "", "Pitchfan", "", r##"<path d="M2 9 14 2M2 9l12 3.5M2 9l12 6.5M14 2v13.5" />"##),
    info("gannbox", ToolGroup::Fib, "Gann", "Gann box", "", r##"<rect x="2" y="2" width="12" height="12" /><path d="M5 2v12M8 2v12M11 2v12M2 5h12M2 8h12M2 11h12" stroke-width="0.8" />"##),
    info("gannsquare", ToolGroup::Fib, "", "Gann square", "", r##"<rect x="2" y="2" width="12" height="12" /><path d="M2 14 14 2M2 2l12 12" />"##),
    info("gannfixed", ToolGroup::Fib, "", "Gann square fixed", "", r##"<rect x="2" y="2" width="12" height="12" /><path d="M2 14 14 2M2 14l12-6M2 14 8 2" /><path d="M2 8a6 6 0 0 1 6 6" />"##),
    info("gannfan", ToolGroup::Fib, "", "Gann fan", "", r##"<path d="M2 14 14 2M2 14 14 8M2 14l12-1M2 14 8 2M2 14 3.5 2" />"##),
    info("forecast", ToolGroup::Measure, "Forecasting", "Position forecast", "", r##"<path d="M2.5 12 13 4" /><circle cx="2.5" cy="12" r="1.5" /><circle cx="13" cy="4" r="1.5" /><path d="M9 14h5" />"##),
    info("barspattern", ToolGroup::Measure, "", "Bars pattern", "", r##"<path d="M3 5v7M6 3v6M9 6v7M12 4v6M2 7h1M6 7h1M8 9h1M12 6h1" />"##),
    info("ghostfeed", ToolGroup::Measure, "", "Ghost feed", "", r##"<path d="M3 8v5M6 5v6M9 6v5M12 2v6" stroke-dasharray="1.5 1" /><path d="M2 11 7 6l3 2 4-5" />"##),
    info("sector", ToolGroup::Measure, "", "Sector", "", r##"<path d="M3 13 13 5M3 13h10a10 10 0 0 0 0-8" />"##),
    info("measure", ToolGroup::Measure, "Measurers", "Measure (or Shift+drag)", "Alt+M", r##"<path d="M8 2v12M5 5l3-3 3 3M5 11l3 3 3-3" />"##),
    info("pricerange", ToolGroup::Measure, "", "Price range", "", r##"<path d="M8 4v10M5.5 6.5 8 4l2.5 2.5M3 2h10M3 14h10" />"##),
    info("daterange", ToolGroup::Measure, "", "Date range", "", r##"<path d="M4 8h10M11.5 5.5 14 8l-2.5 2.5M2 3v10M14 3v10" />"##),
    info("datepricerange", ToolGroup::Measure, "", "Date and price range", "", r##"<rect x="2" y="2" width="12" height="12" rx="1" /><path d="M8 4.5v7M4.5 8h7" />"##),
    info("vprofile", ToolGroup::Measure, "Volume", "Fixed range volume profile", "", r##"<path d="M2 2v12M2 4h5M2 6.5h9M2 9h12M2 11.5h7" />"##),
    info("anchoredvp", ToolGroup::Measure, "", "Anchored volume profile", "", r##"<path d="M3 2v12M3 4h4M3 6.5h8M3 9h11M3 11.5h6" /><circle cx="3" cy="14" r="1.4" />"##),
    info("avwap", ToolGroup::Measure, "", "Anchored VWAP", "", r##"<path d="M3 12c3-1 4-6.5 7-6.5s3 2 4 1.5" /><circle cx="2.4" cy="12.4" r="1.4" />"##),
    info("text", ToolGroup::Note, "Text and notes", "Text note", "Alt+N", r##"<path d="M3 3.5h10M8 3.5V13M6 13h4" />"##),
    info("callout", ToolGroup::Note, "", "Callout", "", r##"<path d="M2.5 3h11v7H7l-3.5 3.5V10h-1z" /><path d="M5 5.5h6M5 7.7h4" />"##),
    info("pricenote", ToolGroup::Note, "", "Price note", "", r##"<path d="M2.5 13.5 7 9" /><circle cx="2.5" cy="13.5" r="1.3" /><rect x="6" y="3" width="8.5" height="5.5" rx="1" />"##),
    info("pin", ToolGroup::Note, "", "Pin", "", r##"<path d="M8 15V9" /><circle cx="8" cy="5.5" r="3.5" class="fill" />"##),
    info("signpost", ToolGroup::Note, "", "Signpost", "", r##"<path d="M8 15V7" /><rect x="3" y="1.5" width="10" height="5.5" rx="1" />"##),
    info("pricelabel", ToolGroup::Note, "", "Price label", "", r##"<path d="M3 4h10v6H7l-2.5 3.5V10H3z" /><path d="M5.5 7h5" />"##),
    info("comment", ToolGroup::Note, "", "Comment", "", r##"<path d="M3 2.5h10a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H6.5L3.5 14v-3.5H3A1.5 1.5 0 0 1 1.5 9V4A1.5 1.5 0 0 1 3 2.5z" />"##),
    info("table", ToolGroup::Note, "", "Table", "", r##"<rect x="1.5" y="3" width="13" height="10" rx="1" /><path d="M1.5 6.5h13M1.5 9.8h13M6 3v10M10.5 3v10" />"##),
    info("flag", ToolGroup::Note, "", "Flag mark", "", r##"<path d="M4 14.5V2" /><path d="M4 2.5h9l-2 3 2 3H4" class="fill" />"##),
    info("image", ToolGroup::Note, "Content", "Image", "", r##"<rect x="1.5" y="2.5" width="13" height="11" rx="1" /><circle cx="5.5" cy="6" r="1.3" /><path d="M1.5 12 6 8.5l3 2.5 2.5-2 3 2.5" />"##),
    info("icon", ToolGroup::Note, "", "Icon (emoji)", "", r##"<circle cx="8" cy="8" r="6.3" /><path d="M5.5 9.8a3 3 0 0 0 5 0" /><circle cx="6" cy="6.6" r=".6" class="fill" /><circle cx="10" cy="6.6" r=".6" class="fill" />"##),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_tool_is_known_to_the_chart() {
        for t in TOOLS {
            assert_eq!(tool_name(Tool::named(t.name).unwrap_or_else(|| panic!("{} isn't a tool", t.name))), t.name);
        }
    }
}
