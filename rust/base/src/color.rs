/// Red, green, blue and strength, a byte each.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Color(pub u32);

const STEP: f64 = 137.5;

impl Color {
    pub const fn rgb(hex: u32) -> Color {
        Color(hex << 8 | 0xff)
    }

    pub const fn alpha(self) -> u8 {
        self.0 as u8
    }

    pub const fn with_alpha(self, alpha: u8) -> Color {
        Color(self.0 & !0xff | alpha as u32)
    }

    /// `strength` from 0 to 1.
    pub fn faded(self, strength: f64) -> Color {
        self.with_alpha((strength * 255.0).round() as u8)
    }

    /// The same colour turned round the colour wheel.
    pub fn turned(self, degrees: f64) -> Color {
        let part = |shift: u32| f64::from((self.0 >> shift) as u8) / 255.0;
        let (r, g, b) = (part(24), part(16), part(8));
        let max = r.max(g).max(b);
        let min = r.min(g).min(b);
        let d = max - min;
        if degrees % 360.0 == 0.0 || d == 0.0 {
            return self;
        }
        let l = (max + min) / 2.0;
        let s = d / (1.0 - (2.0 * l - 1.0).abs());
        let sector = if max == r {
            ((g - b) / d) % 6.0
        } else if max == g {
            (b - r) / d + 2.0
        } else {
            (r - g) / d + 4.0
        };
        let hue = (((sector * 60.0 + degrees) % 360.0) + 360.0) % 360.0;
        let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
        let x = c * (1.0 - ((hue / 60.0) % 2.0 - 1.0).abs());
        let (r, g, b) = match hue {
            h if h < 60.0 => (c, x, 0.0),
            h if h < 120.0 => (x, c, 0.0),
            h if h < 180.0 => (0.0, c, x),
            h if h < 240.0 => (0.0, x, c),
            h if h < 300.0 => (x, 0.0, c),
            _ => (c, 0.0, x),
        };
        let m = l - c / 2.0;
        let byte = |v: f64| ((v + m) * 255.0 + 0.5).floor() as u32;
        Color(byte(r) << 24 | byte(g) << 16 | byte(b) << 8 | u32::from(self.alpha()))
    }
}

/// How far to turn the colours of one more indicator of a kind that is on the chart already.
pub fn next_hue(used: &[f64]) -> f64 {
    if used.is_empty() {
        return 0.0;
    }
    (1..).map(|k| (f64::from(k) * STEP) % 360.0).find(|hue| !used.contains(hue)).unwrap_or(0.0)
}

pub const PINE_GREEN: Color = Color::rgb(0x4caf50);
pub const PINE_RED: Color = Color::rgb(0xf23645);
pub const UP: Color = Color::rgb(0x26b67f);
pub const DOWN: Color = Color::rgb(0xef4f5f);
pub const NEUTRAL: Color = Color::rgb(0x8b93a7);
pub const BLUE: Color = Color::rgb(0x2962ff);
pub const ORANGE: Color = Color::rgb(0xff6d00);
pub const PURPLE_BAND: Color = Color::rgb(0x7e57c2).with_alpha(26);
pub const BLUE_BAND: Color = Color::rgb(0x2196f3).with_alpha(26);
pub const LIGHT_BLUE_FILL: Color = Color::rgb(0x2196f3).with_alpha(13);
