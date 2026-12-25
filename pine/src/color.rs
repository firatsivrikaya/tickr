//! Pine's colours are `tickr_study::color::Color`; here is what its `color` functions do with them.

use tickr_base::number::round;
use tickr_study::color::Color;

pub const PALETTE: [(&str, Color); 17] = [
    ("aqua", Color::rgb(0x00bcd4)),
    ("black", Color::rgb(0x363a45)),
    ("blue", Color::rgb(0x2196f3)),
    ("fuchsia", Color::rgb(0xe040fb)),
    ("gray", Color::rgb(0x787b86)),
    ("green", Color::rgb(0x4caf50)),
    ("lime", Color::rgb(0x00e676)),
    ("maroon", Color::rgb(0x880e4f)),
    ("navy", Color::rgb(0x311b92)),
    ("olive", Color::rgb(0x808000)),
    ("orange", Color::rgb(0xff9800)),
    ("purple", Color::rgb(0x9c27b0)),
    ("red", Color::rgb(0xf23645)),
    ("silver", Color::rgb(0xb2b5be)),
    ("teal", Color::rgb(0x089981)),
    ("white", Color::rgb(0xffffff)),
    ("yellow", Color::rgb(0xfdd835)),
];

/// Red, green, blue and strength, each from 0 to 255.
pub fn parts(c: Color) -> [f64; 4] {
    c.0.to_be_bytes().map(f64::from)
}

pub fn from_parts(parts: [f64; 4]) -> Color {
    Color(u32::from_be_bytes(parts.map(|v| round(v).clamp(0.0, 255.0) as u8)))
}

/// The strength, from 0 to 255, for Pine's transparency in percent. A missing one is opaque.
pub fn strength(transparency: f64) -> f64 {
    if transparency.is_nan() { 255.0 } else { (100.0 - transparency.clamp(0.0, 100.0)) / 100.0 * 255.0 }
}

pub fn with_transparency(c: Color, transparency: f64) -> Color {
    c.with_alpha(round(strength(transparency)) as u8)
}

/// The transparency in whole percent.
pub fn transparency(c: Color) -> f64 {
    round((100.0 * (255.0 - f64::from(c.alpha()))) / 255.0)
}

/// The colour of `value` on the way from `low` to `high`.
pub fn gradient(value: f64, low: f64, high: f64, from: Color, to: Color) -> Option<Color> {
    if value.is_nan() {
        return None;
    }
    let t = if high == low { 0.0 } else { ((value - low) / (high - low)).clamp(0.0, 1.0) };
    let (a, b) = (parts(from), parts(to));
    Some(from_parts([0, 1, 2, 3].map(|i| a[i] + (b[i] - a[i]) * t)))
}

/// As `str.tostring` writes one: `#rrggbb`, with the strength when it isn't full.
pub fn text(c: Color) -> String {
    if c.alpha() == 255 { format!("#{:06x}", c.0 >> 8) } else { format!("#{:08x}", c.0) }
}
