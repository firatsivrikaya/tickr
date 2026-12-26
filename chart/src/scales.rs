use tickr_base::number::{larger, smaller};

pub fn clamp(v: f64, low: f64, high: f64) -> f64 {
    smaller(high, larger(low, v))
}

/// Where bars are across the chart.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TimeScale {
    pub width: f64,
    pub spacing: f64,
    /// Which bar is at the right edge, counted from the first.
    pub right: f64,
    pub widest: f64,
    /// How many bars of room to leave for what lies ahead.
    pub ahead: f64,
}

pub const NARROWEST: f64 = 0.5;
pub const WIDEST: f64 = 80.0;
const RIGHT_MARGIN: f64 = 10.0;

impl Default for TimeScale {
    fn default() -> TimeScale {
        TimeScale { width: 0.0, spacing: 6.0, right: 0.0, widest: WIDEST, ahead: 0.0 }
    }
}

impl TimeScale {
    pub fn x(&self, i: f64) -> f64 {
        self.width - (self.right - i) * self.spacing
    }

    pub fn index(&self, x: f64) -> f64 {
        self.right - (self.width - x) / self.spacing
    }

    pub fn zoom(&mut self, factor: f64, anchor_x: f64) {
        let anchor = self.index(anchor_x);
        self.spacing = clamp(self.spacing * factor, NARROWEST, self.widest);
        self.right = anchor + (self.width - anchor_x) / self.spacing;
    }

    pub fn pan(&mut self, dx: f64) {
        self.right -= dx / self.spacing;
    }

    pub fn scroll_to_end(&mut self, count: usize) {
        let part = |share: f64| self.width * share / self.spacing;
        let room = if self.width > 0.0 { RIGHT_MARGIN.min(part(0.1)) } else { RIGHT_MARGIN };
        self.right = count as f64 - 1.0 + room.max(self.ahead.min(part(0.35)));
    }

    /// Keeps some bars in sight.
    pub fn constrain(&mut self, count: usize) {
        let (last, shown) = (count as f64 - 1.0, self.width / self.spacing);
        self.right = clamp(self.right, last.min(5.0), last + shown * 0.8);
    }

    /// The first and last bar in sight.
    pub fn visible(&self, count: usize) -> (i64, i64) {
        let from = self.index(0.0).floor().max(0.0);
        let to = (count as f64 - 1.0).min(self.right.ceil());
        (from as i64, to as i64)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Mode {
    #[default]
    Linear,
    Log,
    Percent,
    /// From 100 at the first bar in sight.
    Indexed,
}

/// Where prices are up and down the chart.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PriceScale {
    pub top: f64,
    pub height: f64,
    pub min: f64,
    pub max: f64,
    pub auto: bool,
    /// Whether everything on it is above nothing.
    pub positive: bool,
    pub mode: Mode,
    /// Whether low prices are on top.
    pub is_flipped: bool,
    /// What percentages are counted from.
    pub base: f64,
    /// Room to leave at the top, in pixels.
    pub clear_top: f64,
    pub margin_top: f64,
    pub margin_bottom: f64,
}

impl PriceScale {
    pub fn new(margin_top: f64, margin_bottom: f64) -> PriceScale {
        PriceScale {
            top: 0.0,
            height: 0.0,
            min: 0.0,
            max: 1.0,
            auto: true,
            positive: false,
            mode: Mode::Linear,
            is_flipped: false,
            base: 1.0,
            clear_top: 0.0,
            margin_top,
            margin_bottom,
        }
    }

    fn unit(&self, p: f64) -> f64 {
        if self.mode == Mode::Log { larger(p, 1e-12).ln() } else { p }
    }

    fn price_of(&self, unit: f64) -> f64 {
        if self.mode == Mode::Log { unit.exp() } else { unit }
    }

    fn units(&self) -> (f64, f64) {
        (self.unit(self.min), self.unit(self.max))
    }

    pub fn bottom(&self) -> f64 {
        self.top + self.height
    }

    pub fn y(&self, price: f64) -> f64 {
        let (low, high) = self.units();
        let down = (high - self.unit(price)) / (high - low);
        self.top + if self.is_flipped { 1.0 - down } else { down } * self.height
    }

    pub fn price(&self, y: f64) -> f64 {
        let (low, high) = self.units();
        let down = (y - self.top) / self.height;
        self.price_of(high - if self.is_flipped { 1.0 - down } else { down } * (high - low))
    }

    /// Where what lies between two prices starts on screen and how high it is, whichever way up the scale is.
    pub fn between(&self, a: f64, b: f64) -> (f64, f64) {
        let (a, b) = (self.y(a), self.y(b));
        (a.min(b), (a - b).abs())
    }

    /// Makes room for everything between two prices.
    pub fn fit(&mut self, low: f64, high: f64) {
        if !low.is_finite() || !high.is_finite() {
            return;
        }
        self.positive = low >= 0.0;
        let low = match self.mode {
            Mode::Log if low <= 0.0 => {
                if high > 0.0 {
                    high / 100.0
                } else {
                    1.0
                }
            }
            _ => low,
        };
        let (mut low, mut high) = (self.unit(low), self.unit(high));
        if low == high {
            let pad = if high == 0.0 { 1.0 } else { high.abs() * 0.01 };
            low -= pad;
            high += pad;
        }
        let clear = if self.height > 0.0 { (self.clear_top / self.height).min(0.5) } else { 0.0 };
        let top = self.margin_top.max(clear);
        let span = (high - low) / (1.0 - top - self.margin_bottom);
        let (below, above) = if self.is_flipped { (top, self.margin_bottom) } else { (self.margin_bottom, top) };
        self.min = self.price_of(low - span * below);
        self.max = self.price_of(high + span * above);
    }

    pub fn scale(&mut self, factor: f64) {
        let (low, high) = self.units();
        let (middle, half) = ((low + high) / 2.0, (high - low) / 2.0 * factor);
        self.min = self.price_of(middle - half);
        self.max = self.price_of(middle + half);
    }

    pub fn pan(&mut self, dy: f64) {
        let (low, high) = self.units();
        let moved = if self.is_flipped { -dy } else { dy } / self.height * (high - low);
        self.min = self.price_of(low + moved);
        self.max = self.price_of(high + moved);
    }
}

fn power_of_ten(e: f64) -> f64 {
    10_f64.powi(e as i32)
}

pub fn nice_step(span: f64, target: f64) -> f64 {
    let raw = span / target.max(1.0);
    let size = power_of_ten(raw.log10().floor());
    let nice = match raw / size {
        n if n < 1.42 => 1.0,
        n if n < 2.24 => 2.0,
        n if n < 3.54 => 2.5,
        n if n < 7.08 => 5.0,
        _ => 10.0,
    };
    nice * size
}

/// Round prices to write beside a scale, and how far apart they are.
pub fn price_ticks(min: f64, max: f64, height: f64) -> (f64, Vec<f64>) {
    let step = nice_step(max - min, height / 32.0);
    if step.is_nan() || step <= 0.0 || step.is_infinite() {
        return (1.0, Vec::new());
    }
    // Multiplied rather than added up, so that they don't drift.
    let ticks = std::iter::successors(Some((min / step).ceil()), |k| Some(k + 1.0)).map(|k| k * step + 0.0);
    (step, ticks.take_while(|v| *v <= max).collect())
}

const LOG_STEPS: [&[f64]; 4] = [
    &[1.0],
    &[1.0, 2.0, 5.0],
    &[1.0, 1.5, 2.0, 3.0, 5.0, 7.0],
    &[1.0, 1.2, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0],
];

/// The same for a logarithmic scale. None where it holds too little for that.
pub fn log_ticks(min: f64, max: f64, height: f64) -> Option<Vec<f64>> {
    if min <= 0.0 || max <= min || min.is_nan() || max.is_nan() {
        return None;
    }
    let per_unit = height / (max / min).ln();
    let mut best = None;
    for steps in LOG_STEPS {
        let powers = min.log10().floor() as i32..=max.log10().ceil() as i32;
        let all = powers.flat_map(|e| steps.iter().map(move |m| m * 10_f64.powi(e)));
        let ticks: Vec<f64> = all.filter(|v| *v >= min && *v <= max).collect();
        let tightest = ticks.windows(2).map(|w| (w[1] / w[0]).ln() * per_unit).fold(f64::INFINITY, f64::min);
        if ticks.len() >= 2 && tightest >= 36.0 {
            best = Some(ticks);
        }
    }
    best.filter(|ticks| ticks.len() >= 3)
}
