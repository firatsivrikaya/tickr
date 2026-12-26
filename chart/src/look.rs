//! The chart's colours.

use std::sync::LazyLock;
use tickr_base::json::Json;
use tickr_base::number::round;
use tickr_study::color::Color;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Theme {
    pub background: Color,
    pub grid: Color,
    pub pre_market_back: Color,
    pub post_market_back: Color,
    pub overnight_back: Color,
    pub border: Color,
    pub text: Color,
    pub muted: Color,
    pub up: Color,
    pub down: Color,
    pub up_text: Color,
    pub down_text: Color,
    pub up_volume: Color,
    pub down_volume: Color,
    pub line: Color,
    pub area_top: Color,
    pub area_bottom: Color,
    pub crosshair: Color,
    pub label_back: Color,
    pub label_text: Color,
    pub drawing: Color,
    pub holding: Color,
    pub holding_line: Color,
    pub levels: Color,
    pub alert: Color,
    pub pre_market: Color,
    pub post_market: Color,
    pub overnight: Color,
    pub candle_up: Candle,
    pub candle_down: Candle,
    pub bar_up: Color,
    pub bar_down: Color,
    pub vertical_grid: Color,
    pub horizontal_grid: Color,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Candle {
    pub body: Color,
    pub border: Color,
    pub wick: Color,
}

const fn hex(rgb: u32) -> Color {
    Color::rgb(rgb)
}

fn faint(rgb: u32, strength: f64) -> Color {
    Color::rgb(rgb).faded(strength)
}

fn plain(color: Color) -> Candle {
    Candle { body: color, border: color, wick: color }
}

pub static DARK: LazyLock<Theme> = LazyLock::new(|| {
    let (up, down, grid) = (hex(0x089981), hex(0xf23645), faint(0xffffff, 0.045));
    Theme {
        background: hex(0x0a0a0b),
        grid,
        pre_market_back: faint(0xff9800, 0.07),
        post_market_back: faint(0x2962ff, 0.09),
        overnight_back: faint(0x9c6ade, 0.09),
        border: hex(0x212126),
        text: hex(0xd6d6da),
        muted: hex(0x85858e),
        up,
        down,
        up_text: up,
        down_text: down,
        up_volume: up.faded(0.3),
        down_volume: down.faded(0.3),
        line: hex(0x4c8dff),
        area_top: faint(0x4c8dff, 0.32),
        area_bottom: faint(0x4c8dff, 0.0),
        crosshair: faint(0xc3c9d4, 0.45),
        label_back: hex(0x2e2e35),
        label_text: hex(0xf2f4f7),
        drawing: hex(0x4c8dff),
        holding: hex(0xffeb3b),
        holding_line: hex(0xffeb3b),
        levels: faint(0xa0aec0, 0.35),
        alert: hex(0xf29b2e),
        pre_market: hex(0xff9800),
        post_market: hex(0x2962ff),
        overnight: hex(0x9c6ade),
        candle_up: plain(up),
        candle_down: plain(down),
        bar_up: up,
        bar_down: down,
        vertical_grid: grid,
        horizontal_grid: grid,
    }
});

pub static LIGHT: LazyLock<Theme> = LazyLock::new(|| {
    let (up, down, grid) = (hex(0x089981), hex(0xf23645), faint(0x1e293b, 0.06));
    Theme {
        background: hex(0xffffff),
        grid,
        pre_market_back: faint(0xff9800, 0.08),
        post_market_back: faint(0x2962ff, 0.06),
        overnight_back: faint(0x8e4fd6, 0.06),
        border: hex(0xe8e8ea),
        text: hex(0x171719),
        muted: hex(0x6b6b73),
        up,
        down,
        up_text: hex(0x067462),
        down_text: hex(0xc22b37),
        up_volume: up.faded(0.25),
        down_volume: down.faded(0.25),
        line: hex(0x2563eb),
        area_top: faint(0x2563eb, 0.25),
        area_bottom: faint(0x2563eb, 0.0),
        crosshair: faint(0x2a3140, 0.4),
        label_back: hex(0x2a3140),
        label_text: hex(0xffffff),
        drawing: hex(0x2563eb),
        holding: hex(0xfbc02d),
        holding_line: hex(0xb8860b),
        levels: faint(0x2a3140, 0.3),
        alert: hex(0xd97706),
        pre_market: hex(0xff9800),
        post_market: hex(0x2962ff),
        overnight: hex(0x8e4fd6),
        candle_up: plain(up),
        candle_down: plain(down),
        bar_up: up,
        bar_down: down,
        vertical_grid: grid,
        horizontal_grid: grid,
    }
});

pub const INK: Color = Color::rgb(0x131722);
pub const WHITE: Color = Color::rgb(0xffffff);

fn channels(color: Color) -> [f64; 3] {
    [24, 16, 8].map(|shift| f64::from((color.0 >> shift) as u8))
}

fn from_channels([r, g, b]: [f64; 3]) -> Color {
    Color::rgb((r as u32) << 16 | (g as u32) << 8 | b as u32)
}

fn luminance(rgb: [f64; 3]) -> f64 {
    let linear = |c: f64| {
        let c = c / 255.0;
        if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
    };
    let [r, g, b] = rgb.map(linear);
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

/// Black or white, whichever reads better on a colour.
pub fn text_on(back: Color) -> Color {
    if back.alpha() == 255 && luminance(channels(back)) > 0.5 { INK } else { WHITE }
}

/// The same for ink on a filled label.
pub fn ink_on(back: Color) -> Color {
    let [r, g, b] = channels(back);
    if 0.2126 * r + 0.7152 * g + 0.0722 * b > 160.0 { INK } else { WHITE }
}

const LEAST_CONTRAST: f64 = 1.8;
const GREY_SPREAD: f64 = 24.0;

fn contrast(a: f64, b: f64) -> f64 {
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

/// The colour, moved away from the background as far as it takes to be seen on it.
pub fn legible(color: Color, theme: &Theme) -> Color {
    if color.alpha() != 255 {
        return color;
    }
    let (rgb, behind) = (channels(color), luminance(channels(theme.background)));
    if contrast(luminance(rgb), behind) >= LEAST_CONTRAST {
        return color;
    }
    let spread = rgb.iter().copied().fold(0.0, f64::max) - rgb.iter().copied().fold(255.0, f64::min);
    if spread < GREY_SPREAD {
        return theme.text;
    }
    let step = if behind > 0.5 { -6.0 } else { 6.0 };
    let shifted = (1..=42).map(|k| rgb.map(|c| (c + step * f64::from(k)).clamp(0.0, 255.0)));
    let seen = shifted.into_iter().find(|c| contrast(luminance(*c), behind) >= LEAST_CONTRAST);
    seen.map_or(theme.text, from_channels)
}

/// Reads `#rrggbb`.
pub fn read_hex(text: &str) -> Option<Color> {
    let digits = text.strip_prefix('#').filter(|d| d.len() == 6 && d.bytes().all(|b| b.is_ascii_hexdigit()))?;
    u32::from_str_radix(digits, 16).ok().map(Color::rgb)
}

pub fn hex_text(color: Color) -> String {
    format!("#{:06x}", color.0 >> 8)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    BodyUp,
    BodyDown,
    BorderUp,
    BorderDown,
    WickUp,
    WickDown,
    Background,
    VerticalGrid,
    HorizontalGrid,
    Crosshair,
}

/// Each part whose colour can be picked, with the name it is saved under.
pub const PARTS: [(Part, &str); 10] = [
    (Part::BodyUp, "bodyUp"),
    (Part::BodyDown, "bodyDown"),
    (Part::BorderUp, "borderUp"),
    (Part::BorderDown, "borderDown"),
    (Part::WickUp, "wickUp"),
    (Part::WickDown, "wickDown"),
    (Part::Background, "background"),
    (Part::VerticalGrid, "vertGrid"),
    (Part::HorizontalGrid, "horzGrid"),
    (Part::Crosshair, "crosshair"),
];

/// Colours a person picked. The rest are the theme's.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Picked([Option<Color>; 10]);

impl Picked {
    pub fn get(&self, part: Part) -> Option<Color> {
        self.0[part as usize]
    }

    pub fn set(&mut self, part: Part, color: Option<Color>) {
        self.0[part as usize] = color;
    }

    fn read(v: &Json) -> Picked {
        let mut out = Picked::default();
        for (part, name) in PARTS {
            out.set(part, v.get(name).text().and_then(read_hex));
        }
        out
    }

    fn json(&self) -> Json {
        let entry = |(part, name): (Part, &str)| Some((name.to_string(), hex_text(self.get(part)?).into()));
        Json::Object(PARTS.into_iter().filter_map(entry).collect())
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Dash {
    Solid,
    #[default]
    Dashed,
    Dotted,
}

impl Dash {
    /// How long its strokes are, and the gaps between them.
    pub fn pattern(self) -> [f64; 2] {
        match self {
            Dash::Solid => [0.0; 2],
            Dash::Dashed => [7.0, 4.0],
            Dash::Dotted => [1.0, 4.0],
        }
    }

    pub fn read(v: &Json) -> Option<Dash> {
        match v.text()? {
            "solid" => Some(Dash::Solid),
            "dashed" => Some(Dash::Dashed),
            "dotted" => Some(Dash::Dotted),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Dash::Solid => "solid",
            Dash::Dashed => "dashed",
            Dash::Dotted => "dotted",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Look {
    pub dark: Picked,
    pub light: Picked,
    pub vertical_grid: bool,
    pub horizontal_grid: bool,
    pub crosshair: Dash,
    pub price_line: bool,
    pub symbol_label: bool,
    pub previous_close: bool,
    /// Lines at the highest and lowest price in sight.
    pub high_low: bool,
    pub plus_button: bool,
}

impl Default for Look {
    fn default() -> Look {
        Look {
            dark: Picked::default(),
            light: Picked::default(),
            vertical_grid: true,
            horizontal_grid: true,
            crosshair: Dash::Dashed,
            price_line: true,
            symbol_label: true,
            previous_close: false,
            high_low: false,
            plus_button: true,
        }
    }
}

impl Look {
    pub fn read(v: &Json) -> Look {
        let on = |key: &str| v.get(key).bool() != Some(false);
        let colors = v.get("colors");
        Look {
            dark: Picked::read(colors.get("dark")),
            light: Picked::read(colors.get("light")),
            vertical_grid: on("vertGrid"),
            horizontal_grid: on("horzGrid"),
            crosshair: Dash::read(v.get("crosshair")).unwrap_or_default(),
            price_line: on("priceLine"),
            symbol_label: on("symbolLabel"),
            previous_close: v.get("previousClose").bool() == Some(true),
            high_low: v.get("highLow").bool() == Some(true),
            plus_button: on("plusButton"),
        }
    }

    pub fn json(&self) -> Json {
        let colors = tickr_base::object! { "dark" => self.dark.json(), "light" => self.light.json() };
        tickr_base::object! {
            "colors" => colors, "vertGrid" => self.vertical_grid, "horzGrid" => self.horizontal_grid,
            "crosshair" => self.crosshair.name(), "priceLine" => self.price_line, "symbolLabel" => self.symbol_label,
            "previousClose" => self.previous_close, "highLow" => self.high_low, "plusButton" => self.plus_button,
        }
    }

    pub fn picked(&self, is_dark: bool) -> &Picked {
        if is_dark { &self.dark } else { &self.light }
    }

    /// The colours to draw with.
    pub fn theme(&self, is_dark: bool) -> Theme {
        let own = self.picked(is_dark);
        let plain = if is_dark { *DARK } else { *LIGHT };
        let back = own.get(Part::Background);
        let is_dark = back.map_or(is_dark, |back| text_on(back) == WHITE);
        let base = if is_dark { *DARK } else { *LIGHT };
        let theme = Theme {
            background: back.unwrap_or(plain.background),
            crosshair: own.get(Part::Crosshair).unwrap_or(base.crosshair),
            ..base
        };
        let candle = |body: Color, border: Part, wick: Part| {
            let outline = legible(body, &theme);
            Candle { body, border: own.get(border).unwrap_or(outline), wick: own.get(wick).unwrap_or(outline) }
        };
        let (up, down) = (own.get(Part::BodyUp).unwrap_or(base.up), own.get(Part::BodyDown).unwrap_or(base.down));
        let (bar_up, bar_down) = (legible(up, &theme), legible(down, &theme));
        let volume = if is_dark { 0.3 } else { 0.25 };
        Theme {
            up_volume: bar_up.faded(volume),
            down_volume: bar_down.faded(volume),
            candle_up: candle(up, Part::BorderUp, Part::WickUp),
            candle_down: candle(down, Part::BorderDown, Part::WickDown),
            bar_up,
            bar_down,
            vertical_grid: own.get(Part::VerticalGrid).unwrap_or(base.grid),
            horizontal_grid: own.get(Part::HorizontalGrid).unwrap_or(base.grid),
            ..theme
        }
    }

    /// The colour a part shows in, as it can be picked: without any of it shining through.
    pub fn shown(&self, is_dark: bool, part: Part) -> Color {
        let t = self.theme(is_dark);
        let solid = |color: Color| {
            let strength = f64::from(color.alpha()) / 255.0;
            let (own, behind) = (channels(color), channels(t.background));
            from_channels([0, 1, 2].map(|k| round(own[k] * strength + behind[k] * (1.0 - strength))))
        };
        match part {
            Part::BodyUp => t.candle_up.body,
            Part::BodyDown => t.candle_down.body,
            Part::BorderUp => t.candle_up.border,
            Part::BorderDown => t.candle_down.border,
            Part::WickUp => t.candle_up.wick,
            Part::WickDown => t.candle_down.wick,
            Part::Background => t.background,
            Part::VerticalGrid => solid(t.vertical_grid),
            Part::HorizontalGrid => solid(t.horizontal_grid),
            Part::Crosshair => solid(t.crosshair),
        }
    }
}
