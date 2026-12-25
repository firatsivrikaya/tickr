use tickr_base::color::Color;

/// The colours everything but the chart is drawn in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Palette {
    pub is_dark: bool,
    pub back: Color,
    pub panel: Color,
    pub border: Color,
    pub text: Color,
    pub muted: Color,
    pub hover: Color,
    pub active: Color,
    pub accent: Color,
    pub field: Color,
    pub up: Color,
    pub down: Color,
    pub up_text: Color,
    pub down_text: Color,
    /// Laid over the window while a dialog is open.
    pub backdrop: Color,
    /// How dark the edge around something that floats is, and its shadow.
    pub edge: Color,
    pub shadow: Color,
}

const BLACK: Color = Color::rgb(0);

impl Palette {
    pub fn new(is_dark: bool) -> Palette {
        if is_dark {
            return Palette {
                is_dark,
                back: Color::rgb(0x0a0a0b),
                panel: Color::rgb(0x111113),
                border: Color::rgb(0x212126),
                text: Color::rgb(0xededef),
                muted: Color::rgb(0x8f8f98),
                hover: Color::rgb(0x1a1a1e),
                active: Color::rgb(0x26262c),
                accent: Color::rgb(0x5aa2ff),
                field: Color::rgb(0x62626a),
                up: Color::rgb(0x089981),
                down: Color::rgb(0xf23645),
                up_text: Color::rgb(0x089981),
                down_text: Color::rgb(0xf23645),
                backdrop: BLACK.faded(0.45),
                edge: BLACK.faded(0.3),
                shadow: BLACK.faded(0.55),
            };
        }
        Palette {
            is_dark,
            back: Color::rgb(0xffffff),
            panel: Color::rgb(0xfafafa),
            border: Color::rgb(0xe8e8ea),
            text: Color::rgb(0x171719),
            muted: Color::rgb(0x6b6b73),
            hover: Color::rgb(0xf1f1f3),
            active: Color::rgb(0xe7e7ea),
            accent: Color::rgb(0x0064d6),
            field: Color::rgb(0x8c8c93),
            up: Color::rgb(0x089981),
            down: Color::rgb(0xf23645),
            up_text: Color::rgb(0x067462),
            down_text: Color::rgb(0xc22b37),
            backdrop: BLACK.faded(0.28),
            edge: BLACK.faded(0.07),
            shadow: BLACK.faded(0.22),
        }
    }

    pub fn change(&self, by: f64) -> Color {
        if by >= 0.0 { self.up_text } else { self.down_text }
    }
}

/// One colour with some of another in it.
pub fn mixed(a: Color, b: Color, share: f64) -> Color {
    let (a, b) = (a.0.to_be_bytes(), b.0.to_be_bytes());
    let part = |k: usize| (f64::from(a[k]) * (1.0 - share) + f64::from(b[k]) * share).round() as u8;
    Color(u32::from_be_bytes([part(0), part(1), part(2), part(3)]))
}
