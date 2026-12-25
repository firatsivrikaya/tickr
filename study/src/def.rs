use crate::color::Color;
use crate::report::Report;
use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Time};
use tickr_base::interval::{Interval, Zone};
use tickr_base::session::new_york_day;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Params(Vec<(String, f64)>);

impl Params {
    pub fn get(&self, key: &str) -> Option<f64> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| *v)
    }

    /// NaN when there is none.
    pub fn n(&self, key: &str) -> f64 {
        self.get(key).unwrap_or(f64::NAN)
    }

    /// A number of bars, at least one.
    pub fn len(&self, key: &str) -> usize {
        (self.n(key) as usize).max(1)
    }

    pub fn on(&self, key: &str) -> bool {
        self.get(key).is_some_and(|v| v != 0.0 && !v.is_nan())
    }

    /// Which of a list of choices, or one past any list when it is none of them.
    pub fn choice(&self, key: &str) -> usize {
        self.get(key).filter(|v| *v >= 0.0 && v.fract() == 0.0).map_or(usize::MAX, |v| v as usize)
    }

    pub fn set(&mut self, key: &str, value: f64) {
        match self.0.iter_mut().find(|(k, _)| k == key) {
            Some(entry) => entry.1 = value,
            None => self.0.push((key.to_string(), value)),
        }
    }

    pub fn entries(&self) -> &[(String, f64)] {
        &self.0
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Texts(pub Vec<(String, String)>);

impl Texts {
    pub fn get(&self, key: &str) -> Option<&str> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum InputKind {
    Number,
    Toggle,
    Choice(Vec<String>),
    Text(String),
    Color,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Input {
    pub key: String,
    pub label: String,
    pub value: f64,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub step: Option<f64>,
    pub kind: InputKind,
    /// The name an older version saved it under.
    pub legacy_key: Option<String>,
    /// Belongs with the colours and widths rather than the settings.
    pub style: bool,
    /// Picks what the indicator is worked out from.
    pub source: bool,
    pub group: Option<String>,
    pub inline: Option<String>,
    pub tooltip: Option<String>,
}

impl Input {
    pub fn new(key: &str, label: &str, value: f64, kind: InputKind) -> Input {
        Input {
            key: key.to_string(),
            label: label.to_string(),
            value,
            min: None,
            max: None,
            step: None,
            kind,
            legacy_key: None,
            style: false,
            source: false,
            group: None,
            inline: None,
            tooltip: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Shape {
    #[default]
    Line,
    Histogram,
    Dots,
    Area,
    /// Candles that open where the series at this place says.
    Candles {
        open: usize,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Stepped {
    #[default]
    No,
    Gap,
    Riser,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub label: String,
    pub color: Color,
    pub shape: Shape,
    pub base: Option<f64>,
    pub stepped: Stepped,
    pub offset: i32,
    pub hidden: bool,
    pub width: Option<f64>,
}

impl Line {
    pub fn new(label: impl Into<String>, color: Color) -> Line {
        Line {
            label: label.into(),
            color,
            shape: Shape::Line,
            base: None,
            stepped: Stepped::No,
            offset: 0,
            hidden: false,
            width: None,
        }
    }

    pub fn shape(self, shape: Shape) -> Line {
        Line { shape, ..self }
    }

    pub fn offset(self, offset: i32) -> Line {
        Line { offset, ..self }
    }

    pub fn hidden(self, hidden: bool) -> Line {
        Line { hidden, ..self }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fill {
    pub a: usize,
    pub b: usize,
    pub color: Color,
    pub color_below: Option<Color>,
    /// The series whose colours it takes, bar by bar.
    pub colors: Option<usize>,
    pub gradient: Option<(usize, usize)>,
}

impl Fill {
    pub fn new(a: usize, b: usize, color: Color) -> Fill {
        Fill { a, b, color, color_below: None, colors: None, gradient: None }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place {
    Above,
    Below,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    /// Bars back from the one being worked out.
    pub back: usize,
    pub price: f64,
    pub place: Place,
    pub color: Color,
    pub text: Option<String>,
    pub dot: bool,
    pub away: bool,
}

impl Mark {
    pub fn new(price: f64, place: Place, color: Color) -> Mark {
        Mark { back: 0, price, place, color, text: None, dot: false, away: false }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ray {
    pub index: usize,
    pub price: f64,
    pub color: Color,
}

/// What a study shows at one bar. The same one is handed in for every bar, so nothing is allocated for each.
#[derive(Clone, Debug, Default)]
pub struct Shown {
    pub values: Vec<f64>,
    pub colors: Vec<Option<Color>>,
    pub marks: Vec<Mark>,
}

impl Shown {
    pub fn clear(&mut self) {
        self.values.clear();
        self.colors.clear();
        self.marks.clear();
    }

    pub fn put(&mut self, values: &[f64]) {
        self.values.extend_from_slice(values);
    }

    pub fn color(&mut self, color: Color) {
        self.colors.push(Some(color));
    }
}

/// Prices taken from other indicators' lines, by input. None where the input reads the chart.
pub type Lines<'a> = &'a [Option<f64>];

pub trait Study: Send {
    fn step(&mut self, c: &Bar, commit: bool, lines: Lines, out: &mut Shown);

    fn rays(&self) -> Vec<Ray> {
        Vec::new()
    }

    fn drawings(&self) -> Option<Arc<Drawings>> {
        None
    }

    /// Which other symbols and shorter intervals it has asked for.
    fn asks(&self) -> Vec<String> {
        Vec::new()
    }

    /// Why it stopped, when it did.
    fn problem(&self) -> Option<Stopped> {
        None
    }

    fn report(&self) -> Option<Report> {
        None
    }

    /// Told of the chart's last bar before it is stepped through the ones up to it.
    fn expect(&mut self, _last_index: usize, _last_time: Time) {}
}

/// Where a script stopped and why.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Stopped {
    pub message: String,
    pub line: u32,
    pub column: u32,
}

/// A study that only turns bars into values.
pub fn study(step: impl FnMut(&Bar, bool, &mut Shown) + Send + 'static) -> Box<dyn Study> {
    struct Plain<F>(F);
    impl<F: FnMut(&Bar, bool, &mut Shown) + Send> Study for Plain<F> {
        fn step(&mut self, c: &Bar, commit: bool, _lines: Lines, out: &mut Shown) {
            (self.0)(c, commit, out);
        }
    }
    Box::new(Plain(step))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Along {
    Bar,
    Time,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Extend {
    None,
    Left,
    Right,
    Both,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stroke {
    Solid,
    Dashed,
    Dotted,
    ArrowLeft,
    ArrowRight,
    ArrowBoth,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextSize {
    Auto,
    Tiny,
    Small,
    Normal,
    Large,
    Huge,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Align {
    Start,
    Center,
    End,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LabelPlace {
    Price,
    AboveBar,
    BelowBar,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LabelStyle {
    None,
    Up,
    Down,
    Left,
    Right,
    LowerLeft,
    LowerRight,
    UpperLeft,
    UpperRight,
    Center,
    XCross,
    Cross,
    Circle,
    Square,
    Diamond,
    Flag,
    ArrowUp,
    ArrowDown,
    TriangleUp,
    TriangleDown,
    TextOutline,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrawnLine {
    pub from: (f64, f64),
    pub to: (f64, f64),
    pub along: Along,
    pub extend: Extend,
    pub color: Option<Color>,
    pub stroke: Stroke,
    pub width: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DrawnLabel {
    pub at: (f64, f64),
    pub along: Along,
    pub place: LabelPlace,
    pub text: String,
    pub color: Option<Color>,
    pub style: LabelStyle,
    pub text_color: Option<Color>,
    pub size: TextSize,
    pub align: Align,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DrawnBox {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub along: Along,
    pub extend: Extend,
    pub border: Option<Color>,
    pub border_width: f64,
    pub border_stroke: Stroke,
    pub fill: Option<Color>,
    pub text: String,
    pub text_size: TextSize,
    pub text_color: Option<Color>,
    pub across: Align,
    pub down: Align,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Cell {
    pub text: String,
    pub text_color: Option<Color>,
    pub fill: Option<Color>,
    pub size: TextSize,
    pub across: Align,
    pub down: Align,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Merge {
    pub from: (usize, usize),
    pub to: (usize, usize),
}

#[derive(Clone, Debug, PartialEq)]
pub struct DrawnTable {
    pub down: Align,
    pub across: Align,
    pub columns: usize,
    pub rows: usize,
    pub fill: Option<Color>,
    pub frame: Option<Color>,
    pub frame_width: f64,
    pub border: Option<Color>,
    pub border_width: f64,
    pub cells: Vec<Option<Cell>>,
    pub merges: Vec<Merge>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Drawings {
    pub lines: Vec<DrawnLine>,
    pub labels: Vec<DrawnLabel>,
    pub boxes: Vec<DrawnBox>,
    pub tables: Vec<DrawnTable>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Derivative {
    Funding,
    OpenInterest,
    LongShort,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub time: Time,
    pub value: f64,
}

/// A company's figures over twelve months, from when they were told. NaN where a figure is missing.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fundamentals {
    pub time: Time,
    pub revenue: f64,
    pub net_income: f64,
    pub eps: f64,
    pub shares: f64,
    pub equity: f64,
}

/// What a study may need beyond the chart's own bars.
pub trait Outside: Send + Sync {
    fn derivatives(&self, _kind: Derivative) -> Arc<Vec<Point>> {
        Arc::default()
    }
    fn fundamentals(&self) -> Arc<Vec<Fundamentals>> {
        Arc::default()
    }
    /// The chart's symbol at a longer interval, to warm up on.
    fn history(&self, _interval: Interval) -> Option<Arc<Vec<Bar>>> {
        None
    }
    /// Bars of what `Study::asks` named.
    fn series(&self, _key: &str) -> Option<Arc<Vec<Bar>>> {
        None
    }
}

struct Nothing;
impl Outside for Nothing {}

#[derive(Clone)]
pub struct Setup {
    pub interval_ms: Time,
    pub symbol: String,
    pub zone: Zone,
    pub regular_hours: bool,
    /// Which trading day a moment belongs to, where the market's day isn't its zone's.
    pub day_of: Option<DayOf>,
    pub outside: Arc<dyn Outside>,
}

pub type DayOf = Arc<dyn Fn(Time) -> i64 + Send + Sync>;

impl Setup {
    pub fn new(interval_ms: Time, zone: Zone) -> Setup {
        let outside = Arc::new(Nothing);
        Setup { interval_ms, symbol: String::new(), zone, regular_hours: false, day_of: None, outside }
    }

    /// Which trading day a moment belongs to.
    pub fn session(&self, t: Time) -> i64 {
        if let Some(day_of) = &self.day_of {
            return day_of(t);
        }
        match self.zone {
            Zone::Utc => t.div_euclid(DAY),
            Zone::NewYork => new_york_day(t),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Group {
    MovingAverages,
    Trend,
    Momentum,
    Volume,
    Volatility,
    Levels,
    Derivatives,
    Fundamentals,
    Strategies,
    Scripts,
}

impl Group {
    pub fn name(self) -> &'static str {
        match self {
            Group::MovingAverages => "Moving averages",
            Group::Trend => "Trend & bands",
            Group::Momentum => "Momentum",
            Group::Volume => "Volume",
            Group::Volatility => "Volatility",
            Group::Levels => "Levels & signals",
            Group::Derivatives => "Derivatives",
            Group::Fundamentals => "Fundamentals",
            Group::Strategies => "Strategies",
            Group::Scripts => "Scripts",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Needs {
    Bars,
    Derivative(Derivative),
    Fundamentals,
    OtherSymbol,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Profile {
    No,
    Visible,
    Sessions,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PriceScale {
    Right,
    Left,
    None,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Band {
    pub color: Color,
    pub gradient: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ScriptAlert {
    pub title: String,
    pub message: String,
    pub series: usize,
}

type LabelOf = Arc<dyn Fn(&Params, &Texts) -> String + Send + Sync>;
type LinesOf = Arc<dyn Fn(&Params) -> Vec<Line> + Send + Sync>;
type FillsOf = Arc<dyn Fn(&Params) -> Vec<Fill> + Send + Sync>;
type Create = Arc<dyn Fn(&Params, &Setup, &Texts) -> Box<dyn Study> + Send + Sync>;

#[derive(Clone)]
pub struct Def {
    pub id: String,
    pub name: String,
    pub group: Group,
    pub author: Option<String>,
    pub about: Option<String>,
    pub overlay: bool,
    pub inputs: Vec<Input>,
    pub label: LabelOf,
    /// With every setting, where the usual one leaves some out.
    pub full_label: Option<LabelOf>,
    pub lines: LinesOf,
    pub range: Option<(f64, f64)>,
    pub levels: Vec<f64>,
    pub level_colors: Vec<Color>,
    pub midline: Option<f64>,
    pub band: Option<Band>,
    pub fills: FillsOf,
    pub bar_colors: Option<usize>,
    pub backgrounds: Vec<usize>,
    pub autoscale: bool,
    pub price_scale: PriceScale,
    pub profile: Profile,
    pub alerts: Vec<ScriptAlert>,
    pub source: Option<Arc<str>>,
    pub needs: Needs,
    pub price_source: Option<usize>,
    /// Which average smooths it at first, when it offers one.
    pub smoothing: Option<usize>,
    pub strategy: bool,
    pub create: Create,
}

impl Def {
    pub fn new(id: &str, name: &str, group: Group) -> Def {
        let label = name.to_string();
        Def {
            id: id.to_string(),
            name: name.to_string(),
            group,
            author: None,
            about: None,
            overlay: false,
            inputs: Vec::new(),
            label: Arc::new(move |_, _| label.clone()),
            full_label: None,
            lines: Arc::new(|_| Vec::new()),
            range: None,
            levels: Vec::new(),
            level_colors: Vec::new(),
            midline: None,
            band: None,
            fills: Arc::new(|_| Vec::new()),
            bar_colors: None,
            backgrounds: Vec::new(),
            autoscale: true,
            price_scale: PriceScale::Right,
            profile: Profile::No,
            alerts: Vec::new(),
            source: None,
            needs: Needs::Bars,
            price_source: None,
            smoothing: None,
            strategy: false,
            create: Arc::new(|_, _, _| study(|_, _, _| {})),
        }
    }

    pub fn defaults(&self) -> Params {
        Params(self.inputs.iter().map(|i| (i.key.clone(), i.value)).collect())
    }

    /// The saved settings over the defaults, leaving out any below what its input allows.
    pub fn params(&self, saved: &Params) -> Params {
        let mut p = self.defaults();
        for (key, value) in saved.entries() {
            p.set(key, *value);
        }
        for input in &self.inputs {
            let legacy = input.legacy_key.as_deref().and_then(|k| saved.get(k));
            if let (None, Some(value)) = (saved.get(&input.key), legacy) {
                p.set(&input.key, value);
            }
            if input.min.is_some_and(|min| p.n(&input.key) < min) {
                p.set(&input.key, input.value);
            }
        }
        p
    }

    pub fn title(&self, p: &Params, texts: &Texts) -> String {
        (self.label)(p, texts)
    }

    /// The name with the settings after it, as the list and the settings window show it.
    pub fn full_name(&self, p: &Params, texts: &Texts) -> String {
        let title = self.full_label.as_ref().unwrap_or(&self.label)(p, texts);
        let title = title.trim();
        let short = title.split(' ').next().unwrap_or("");
        if title.starts_with(&self.name) {
            title.to_string()
        } else if self.name.contains(&format!("({short})")) {
            format!("{}{}", self.name, &title[short.len()..])
        } else {
            format!("{} ({title})", self.name)
        }
    }

    pub fn from_outside(&self) -> bool {
        self.needs != Needs::Bars
    }
}

macro_rules! setters {
    ($($name:ident: $kind:ty),* $(,)?) => {
        impl Def {
            $(pub fn $name(mut self, value: $kind) -> Def {
                self.$name = value;
                self
            })*
        }
    };
}

setters! { overlay: bool, inputs: Vec<Input>, autoscale: bool, profile: Profile, needs: Needs }

impl Def {
    pub fn about(mut self, text: &str) -> Def {
        self.about = Some(text.to_string());
        self
    }

    pub fn label(mut self, label: impl Fn(&Params) -> String + Send + Sync + 'static) -> Def {
        self.label = Arc::new(move |p, _| label(p));
        self
    }

    pub fn lines(mut self, lines: Vec<Line>) -> Def {
        self.lines = Arc::new(move |_| lines.clone());
        self
    }

    pub fn lines_by(mut self, lines: impl Fn(&Params) -> Vec<Line> + Send + Sync + 'static) -> Def {
        self.lines = Arc::new(lines);
        self
    }

    pub fn fills(mut self, fills: Vec<Fill>) -> Def {
        self.fills = Arc::new(move |_| fills.clone());
        self
    }

    pub fn levels(mut self, levels: &[f64]) -> Def {
        self.levels = levels.to_vec();
        self
    }

    pub fn range(mut self, low: f64, high: f64) -> Def {
        self.range = Some((low, high));
        self
    }

    pub fn midline(mut self, value: f64) -> Def {
        self.midline = Some(value);
        self
    }

    pub fn band(mut self, color: Color, gradient: bool) -> Def {
        self.band = Some(Band { color, gradient });
        self
    }

    pub fn priced(mut self, source: usize) -> Def {
        self.price_source = Some(source);
        self
    }

    pub fn smoothed(mut self, average: usize) -> Def {
        self.smoothing = Some(average);
        self
    }

    pub fn create(mut self, create: impl Fn(&Params, &Setup) -> Box<dyn Study> + Send + Sync + 'static) -> Def {
        self.create = Arc::new(move |p, setup, _| create(p, setup));
        self
    }
}
