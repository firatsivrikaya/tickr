//! What people draw on a chart. Everything is placed by time and price, so it stays where it was put whatever the zoom or
//! interval.

use crate::look::{Dash, Theme, hex_text, legible, read_hex};
use std::sync::atomic::{AtomicU64, Ordering};
use tickr_base::interval::Interval;
use tickr_base::json::Json;
use tickr_base::number::{fixed, number_text};
use tickr_base::object;
use tickr_study::color::Color;
use tickr_study::instance::Frames;

/// How a kind of drawing is made up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Family {
    /// A level across the whole chart.
    Level,
    /// A level from a moment on.
    LevelFrom,
    Moment,
    /// An average price since a moment.
    Vwap,
    Two,
    Three,
    /// Drawn by hand.
    Brush,
    /// Of so many points, or of any number where it says none.
    Shape(usize),
    Note,
    /// A note with a pointer.
    Callout,
    Position,
}

macro_rules! kinds {
    ($($kind:ident $name:literal $title:literal $family:expr),* $(,)?) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub enum Kind { $($kind),* }

        impl Kind {
            /// Each with the name it is saved under, the one it is shown by, and how it is made up.
            pub const ALL: &'static [(Kind, &'static str, &'static str, Family)] =
                &[$((Kind::$kind, $name, $title, $family)),*];
        }
    };
}

use Family::{Brush, Callout, Level, LevelFrom, Moment, Note, Position, Shape, Three, Two, Vwap};
#[rustfmt::skip]
kinds! {
    HLine "hline" "Horizontal line" Level, HRay "hray" "Horizontal ray" LevelFrom, VLine "vline" "Vertical line" Moment,
    AnchoredVwap "avwap" "Anchored VWAP" Vwap,
    Trend "trend" "Trend line" Two, Ray "ray" "Ray" Two, Extended "extended" "Extended line" Two,
    Arrow "arrow" "Arrow" Two, Rect "rect" "Rectangle" Two, Ellipse "ellipse" "Ellipse" Two,
    Fib "fib" "Fib retracement" Two, Measure "measure" "Measure" Two, PriceRange "pricerange" "Price range" Two,
    DateRange "daterange" "Date range" Two, VolumeProfile "vprofile" "Fixed range volume profile" Two,
    Channel "channel" "Parallel channel" Two,
    Triangle "triangle" "Triangle" Three, FibExtension "fibext" "Fib extension" Three,
    Pitchfork "pitchfork" "Pitchfork" Three,
    Brush "brush" "Brush" Family::Brush, Highlighter "highlighter" "Highlighter" Family::Brush,
    InfoLine "infoline" "Info line" Shape(2), TrendAngle "trendangle" "Trend angle" Shape(2),
    CrossLine "crossline" "Cross line" Shape(1), FlatTop "flattop" "Flat top/bottom" Shape(3),
    Disjoint "disjoint" "Disjoint channel" Shape(3), Schiff "schiff" "Schiff pitchfork" Shape(3),
    ModifiedSchiff "modschiff" "Modified Schiff pitchfork" Shape(3), Circle "circle" "Circle" Shape(2),
    RotatedRect "rotrect" "Rotated rectangle" Shape(3), Arc "arc" "Arc" Shape(3), Curve "curve" "Curve" Shape(3),
    DoubleCurve "doublecurve" "Double curve" Shape(4), Path "path" "Path" Shape(0),
    Polyline "polyline" "Polyline" Shape(0), ArrowMarker "arrowmarker" "Arrow marker" Shape(2),
    ArrowUp "arrowup" "Arrow mark up" Shape(1), ArrowDown "arrowdown" "Arrow mark down" Shape(1),
    DatePriceRange "datepricerange" "Date and price range" Shape(2), PriceLabel "pricelabel" "Price label" Shape(1),
    Flag "flag" "Flag mark" Shape(1), FibChannel "fibchannel" "Fib channel" Shape(3),
    FibTimeZone "fibtimezone" "Fib time zone" Shape(2), FibFan "fibfan" "Fib speed resistance fan" Shape(2),
    FibTime "fibtime" "Trend-based fib time" Shape(3), FibCircles "fibcircles" "Fib circles" Shape(2),
    FibSpiral "fibspiral" "Fib spiral" Shape(2), FibArcs "fibarcs" "Fib speed resistance arcs" Shape(2),
    FibWedge "fibwedge" "Fib wedge" Shape(3), PitchFan "pitchfan" "Pitchfan" Shape(3),
    GannBox "gannbox" "Gann box" Shape(2), GannSquare "gannsquare" "Gann square" Shape(2),
    GannFan "gannfan" "Gann fan" Shape(2), Regression "regression" "Regression trend" Shape(2),
    AnchoredProfile "anchoredvp" "Anchored volume profile" Shape(1), Forecast "forecast" "Forecast" Shape(2),
    Sector "sector" "Sector" Shape(3), PriceNote "pricenote" "Price note" Shape(2),
    Xabcd "xabcd" "XABCD pattern" Shape(5), Cypher "cypher" "Cypher pattern" Shape(5),
    Abcd "abcd" "ABCD pattern" Shape(4), HeadShoulders "headshoulders" "Head and shoulders" Shape(7),
    TrianglePattern "trianglepattern" "Triangle pattern" Shape(4), ThreeDrives "threedrives" "Three drives" Shape(7),
    ElliottImpulse "elliottimpulse" "Elliott impulse wave" Shape(6),
    ElliottCorrection "elliottcorrection" "Elliott correction wave" Shape(4),
    ElliottTriangle "elliotttriangle" "Elliott triangle wave" Shape(6),
    ElliottDouble "elliottdouble" "Elliott double combo" Shape(4),
    ElliottTriple "elliotttriple" "Elliott triple combo" Shape(6), Cyclic "cyclic" "Cyclic lines" Shape(2),
    TimeCycles "timecycles" "Time cycles" Shape(2), SineLine "sineline" "Sine line" Shape(2),
    GannFixed "gannfixed" "Gann square fixed" Shape(2), GhostFeed "ghostfeed" "Ghost feed" Shape(0),
    BarsPattern "barspattern" "Bars pattern" Shape(2), Image "image" "Image" Shape(2),
    Text "text" "Text" Note, Pin "pin" "Pin" Note, Signpost "signpost" "Signpost" Note,
    Comment "comment" "Comment" Note, Table "table" "Table" Note, Icon "icon" "Icon" Note,
    Callout "callout" "Callout" Family::Callout, Long "long" "Long position" Position,
    Short "short" "Short position" Position,
}

impl Kind {
    fn row(self) -> &'static (Kind, &'static str, &'static str, Family) {
        &Kind::ALL[self as usize]
    }

    pub fn named(name: &str) -> Option<Kind> {
        Kind::ALL.iter().find(|k| k.1 == name).map(|k| k.0)
    }

    pub fn name(self) -> &'static str {
        self.row().1
    }

    pub fn title(self) -> &'static str {
        self.row().2
    }

    pub fn family(self) -> Family {
        self.row().3
    }

    pub fn is_shape(self) -> bool {
        matches!(self.family(), Shape(_))
    }

    /// Whether it holds words a person typed.
    pub fn is_note(self) -> bool {
        matches!(self.family(), Note | Callout)
    }

    /// Whether it can have a label along it.
    pub fn is_labelled(self) -> bool {
        self.ends().is_some() || matches!(self, Kind::HLine | Kind::HRay | Kind::VLine)
    }

    pub fn is_styled(self) -> bool {
        !matches!(self, Kind::Measure | Kind::VolumeProfile | Kind::Long | Kind::Short)
    }

    /// How a line of this kind ends. None for what isn't one.
    pub fn ends(self) -> Option<[LineEnd; 2]> {
        use LineEnd::{Arrow, Extend, Plain};
        match self {
            Kind::Trend => Some([Plain, Plain]),
            Kind::Ray => Some([Plain, Extend]),
            Kind::Extended => Some([Extend, Extend]),
            Kind::Arrow => Some([Plain, Arrow]),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineEnd {
    Plain,
    Arrow,
    Extend,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stat {
    Price,
    Percent,
    Bars,
    Angle,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Across {
    Left,
    #[default]
    Center,
    Right,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Down {
    #[default]
    Top,
    Middle,
    Bottom,
}

/// A few choices, each with the name it is saved under.
pub trait Choice: Copy + PartialEq + 'static {
    const NAMES: &'static [(Self, &'static str)];

    fn read(v: &Json) -> Option<Self> {
        let name = v.text()?;
        Self::NAMES.iter().find(|(_, own)| *own == name).map(|(own, _)| *own)
    }

    fn name(self) -> &'static str {
        Self::NAMES.iter().find(|(own, _)| *own == self).map_or("", |(_, name)| name)
    }
}

impl Choice for LineEnd {
    const NAMES: &'static [(LineEnd, &'static str)] =
        &[(LineEnd::Plain, "plain"), (LineEnd::Arrow, "arrow"), (LineEnd::Extend, "extend")];
}

impl Choice for Stat {
    const NAMES: &'static [(Stat, &'static str)] =
        &[(Stat::Price, "price"), (Stat::Percent, "percent"), (Stat::Bars, "bars"), (Stat::Angle, "angle")];
}

impl Choice for Across {
    const NAMES: &'static [(Across, &'static str)] =
        &[(Across::Left, "left"), (Across::Center, "center"), (Across::Right, "right")];
}

impl Choice for Down {
    const NAMES: &'static [(Down, &'static str)] =
        &[(Down::Top, "top"), (Down::Middle, "middle"), (Down::Bottom, "bottom")];
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum FibText {
    #[default]
    Value,
    Percent,
    None,
}

impl Choice for FibText {
    const NAMES: &'static [(FibText, &'static str)] =
        &[(FibText::Value, "value"), (FibText::Percent, "percent"), (FibText::None, "none")];
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FibLevel {
    pub value: f64,
    pub color: Color,
    pub on: bool,
}

/// One colour for every level.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OneColor {
    /// That of the theme's text.
    Theme,
    Own(Color),
}

/// How a person has a Fibonacci tool drawn. What isn't there is as the tool usually is.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FibStyle {
    pub levels: Option<Vec<FibLevel>>,
    pub trend: Option<bool>,
    pub left: Option<bool>,
    pub right: Option<bool>,
    pub fill: Option<f64>,
    pub one_color: Option<OneColor>,
    pub reverse: Option<bool>,
    pub prices: Option<bool>,
    pub text: Option<FibText>,
    pub align: Option<Across>,
    pub rise: Option<Down>,
    pub size: Option<f64>,
    pub log: Option<bool>,
}

pub const FIB_SIZES: [f64; 7] = [10.0, 11.0, 12.0, 14.0, 16.0, 20.0, 24.0];
pub const FIB_SLOTS: usize = 24;
pub const FIB_COLORS: [Color; 7] = [
    Color::rgb(0x8a93a3),
    Color::rgb(0xe0524f),
    Color::rgb(0xe5953a),
    Color::rgb(0x3fae6a),
    Color::rgb(0x2fa3a8),
    Color::rgb(0x4a7fd8),
    Color::rgb(0x8a93a3),
];
const FIB_LEVELS: &[f64] = &[0.0, 0.236, 0.382, 0.5, 0.618, 0.786, 1.0];
#[rustfmt::skip]
const FIB_SPARE: &[f64] = &[
    1.272, 1.414, 1.618, 2.0, 2.272, 2.414, 2.618, 3.0, 3.272, 3.414, 3.618, 4.0, 4.236, 4.618, 4.764, -0.272, -0.618,
];
const FIB_SPEED: &[f64] = &[0.0, 0.25, 0.382, 0.5, 0.618, 0.75, 1.0];
const FIB_RADII: &[f64] = &[0.236, 0.382, 0.5, 0.618, 0.786, 1.0];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FibOption {
    Trend,
    Extend,
    Fill,
    Reverse,
    Prices,
    Place,
    Log,
    Color,
}

/// What a Fibonacci tool usually shows, and what of it can be changed.
#[derive(Clone, Copy, Debug)]
pub struct FibTool {
    pub levels: &'static [f64],
    /// A level that is there but not shown.
    off: Option<f64>,
    /// How many colours to skip.
    tint: usize,
    has_spare: bool,
    fill: f64,
    rise: Down,
    pub options: &'static [FibOption],
}

pub fn fib_tool(kind: Kind) -> Option<FibTool> {
    use FibOption as O;
    const FULL: &[O] = &[O::Trend, O::Extend, O::Fill, O::Reverse, O::Prices, O::Place, O::Log];
    let plain = FibTool {
        levels: FIB_LEVELS,
        off: None,
        tint: 0,
        has_spare: true,
        fill: 0.0,
        rise: Down::Middle,
        options: &[O::Color],
    };
    Some(match kind {
        Kind::Fib => FibTool { fill: 0.08, options: FULL, ..plain },
        Kind::FibExtension => {
            FibTool { levels: &[0.0, 0.618, 1.0, 1.618, 2.618, 3.618, 4.236], rise: Down::Top, options: FULL, ..plain }
        }
        Kind::FibChannel => FibTool { fill: 0.06, options: &[O::Fill, O::Color], ..plain },
        Kind::FibFan => FibTool { levels: FIB_SPEED, off: Some(0.0), ..plain },
        Kind::FibTime => FibTool {
            levels: &[0.0, 0.382, 0.5, 0.618, 1.0, 1.382, 1.618, 2.0, 2.382, 2.618, 3.0, 3.618, 4.236],
            options: &[O::Trend],
            ..plain
        },
        Kind::FibTimeZone => FibTool {
            levels: &[0.0, 1.0, 2.0, 3.0, 5.0, 8.0, 13.0, 21.0, 34.0, 55.0, 89.0],
            has_spare: false,
            options: &[],
            ..plain
        },
        Kind::FibCircles => FibTool {
            levels: &[0.236, 0.382, 0.5, 0.618, 0.786, 1.0, 1.618, 2.618],
            tint: 1,
            options: &[O::Trend, O::Color],
            ..plain
        },
        Kind::FibArcs => FibTool { levels: FIB_RADII, tint: 1, options: &[O::Trend, O::Color], ..plain },
        Kind::FibWedge => FibTool { levels: FIB_RADII, tint: 1, ..plain },
        Kind::PitchFan => FibTool { levels: FIB_SPEED, ..plain },
        _ => return None,
    })
}

impl FibTool {
    /// Its levels, and spare ones that can be turned on.
    pub fn usual_levels(&self) -> Vec<FibLevel> {
        let pool = [FIB_LEVELS, FIB_SPARE].concat();
        let spare = pool.iter().filter(|l| self.has_spare && !self.levels.contains(l));
        let level = |(k, value): (usize, &f64)| FibLevel {
            value: *value,
            color: FIB_COLORS[(k + self.tint) % FIB_COLORS.len()],
            on: k < self.levels.len() && self.off != Some(*value),
        };
        self.levels.iter().chain(spare).take(FIB_SLOTS).enumerate().map(level).collect()
    }
}

/// How a Fibonacci tool is drawn, everything decided.
#[derive(Clone, Debug, PartialEq)]
pub struct Fib {
    pub levels: Vec<FibLevel>,
    /// Those that are on, from the lowest up.
    pub shown: Vec<FibLevel>,
    pub trend: bool,
    pub left: bool,
    pub right: bool,
    pub fill: f64,
    pub one_color: Option<OneColor>,
    pub reverse: bool,
    pub prices: bool,
    pub text: FibText,
    pub align: Across,
    pub rise: Down,
    pub size: f64,
    pub log: bool,
}

impl Fib {
    pub fn color(&self, theme: &Theme) -> Option<Color> {
        self.one_color.map(|one| match one {
            OneColor::Theme => theme.text,
            OneColor::Own(color) => legible(color, theme),
        })
    }

    pub fn text(&self, value: f64) -> String {
        match self.text {
            FibText::Value => fib_name(value),
            FibText::Percent => fixed(value * 100.0, 2) + "%",
            FibText::None => String::new(),
        }
    }
}

pub fn fib_name(value: f64) -> String {
    number_text(fixed(value, 3).parse().unwrap_or(value))
}

impl FibStyle {
    fn read(v: &Json) -> FibStyle {
        let on = |key: &str| v.get(key).bool();
        let level = |l: &Json| {
            let value = l.get("value").number().filter(|n| n.is_finite())?;
            let color = l.get("color").text().and_then(read_hex)?;
            Some(FibLevel { value, color, on: l.get("on").bool() == Some(true) })
        };
        let levels = v.get("levels");
        let is_listed = matches!(levels, Json::List(_));
        let one = v.get("oneColor").text();
        FibStyle {
            levels: is_listed.then(|| levels.list().iter().filter_map(level).take(FIB_SLOTS).collect()),
            trend: on("trend"),
            left: on("left"),
            right: on("right"),
            fill: v.get("fill").number().filter(|n| n.is_finite()),
            one_color: one
                .and_then(|c| if c == "theme" { Some(OneColor::Theme) } else { read_hex(c).map(OneColor::Own) }),
            reverse: on("reverse"),
            prices: on("prices"),
            text: FibText::read(v.get("text")),
            align: Across::read(v.get("align")),
            rise: Down::read(v.get("rise")),
            size: v.get("size").number(),
            log: on("log"),
        }
    }

    fn json(&self) -> Json {
        let level = |l: &FibLevel| object! { "value" => l.value, "color" => hex_text(l.color), "on" => l.on };
        let one = |c: OneColor| match c {
            OneColor::Theme => "theme".to_string(),
            OneColor::Own(color) => hex_text(color),
        };
        some(vec![
            ("levels", self.levels.as_ref().map(|all| all.iter().map(level).collect::<Vec<Json>>()).into()),
            ("trend", self.trend.into()),
            ("left", self.left.into()),
            ("right", self.right.into()),
            ("fill", self.fill.into()),
            ("oneColor", self.one_color.map(one).into()),
            ("reverse", self.reverse.into()),
            ("prices", self.prices.into()),
            ("text", self.text.map(Choice::name).into()),
            ("align", self.align.map(Choice::name).into()),
            ("rise", self.rise.map(Choice::name).into()),
            ("size", self.size.into()),
            ("log", self.log.into()),
        ])
    }

    /// Decides everything, as the tool usually is where nothing was chosen.
    fn decided(&self, tool: &FibTool) -> Fib {
        let levels = self.levels.clone().unwrap_or_else(|| tool.usual_levels());
        let mut shown: Vec<FibLevel> = levels.iter().filter(|l| l.on).copied().collect();
        shown.sort_by(|a, b| a.value.total_cmp(&b.value));
        Fib {
            levels,
            shown,
            trend: self.trend != Some(false),
            left: self.left == Some(true),
            right: self.right == Some(true),
            fill: self.fill.unwrap_or(tool.fill).clamp(0.0, 1.0),
            one_color: self.one_color,
            reverse: self.reverse == Some(true),
            prices: self.prices != Some(false),
            text: self.text.unwrap_or_default(),
            align: self.align.unwrap_or(Across::Left),
            rise: self.rise.unwrap_or(tool.rise),
            size: self.size.filter(|s| FIB_SIZES.contains(s)).unwrap_or(11.0),
            log: self.log == Some(true),
        }
    }
}

/// Puts in only what there is.
pub(crate) fn some(pairs: Vec<(&str, Json)>) -> Json {
    Json::Object(pairs.into_iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k.to_string(), v)).collect())
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Style {
    pub color: Option<Color>,
    pub width: Option<f64>,
    pub dash: Option<Dash>,
    pub ends: Option<[LineEnd; 2]>,
    pub stats: Vec<Stat>,
    pub fib: Option<FibStyle>,
}

impl Style {
    pub fn read(v: &Json) -> Style {
        let ends = v.get("ends");
        let fib = v.get("fib");
        Style {
            color: v.get("color").text().and_then(read_hex),
            width: v.get("width").number().filter(|w| w.is_finite()),
            dash: Dash::read(v.get("dash")),
            ends: LineEnd::read(ends.at(0)).zip(LineEnd::read(ends.at(1))).map(|(a, b)| [a, b]),
            stats: v.get("stats").list().iter().filter_map(Stat::read).collect(),
            fib: matches!(fib, Json::Object(_)).then(|| FibStyle::read(fib)),
        }
    }

    pub fn json(&self) -> Json {
        let names = |all: Vec<&str>| Json::from(all);
        some(vec![
            ("color", self.color.map(hex_text).into()),
            ("width", self.width.into()),
            ("dash", self.dash.map(Dash::name).into()),
            ("ends", self.ends.map(|e| names(e.map(Choice::name).to_vec())).into()),
            (
                "stats",
                Some(&self.stats).filter(|s| !s.is_empty()).map(|s| names(s.iter().map(|s| s.name()).collect())).into(),
            ),
            ("fib", self.fib.as_ref().map(FibStyle::json).into()),
        ])
    }

    pub fn is_plain(&self) -> bool {
        *self == Style::default()
    }
}

/// A place on the chart: a time and a price.
pub type Point = (f64, f64);

#[derive(Clone, Debug, PartialEq)]
pub struct Drawing {
    pub id: String,
    pub kind: Kind,
    /// Where it is. A level has only a price and a moment only a time. A callout has the point it is about and then
    /// itself. A position has where it is entered, then its end and target, then its stop.
    pub points: Vec<Point>,
    pub style: Style,
    pub locked: bool,
    pub hidden: bool,
    pub frames: Frames,
    pub label: String,
    pub label_across: Across,
    pub label_down: Down,
    /// How far a channel's other side is.
    pub offset: f64,
    pub text: String,
    /// What a position's account holds, and what part of it may be lost, in percent.
    pub account: Option<f64>,
    pub risk: Option<f64>,
    /// Bars copied from elsewhere: open, high, low and close of each, from the first point's price.
    pub bars: Vec<[f64; 4]>,
    pub picture: Option<String>,
}

static NEXT_ID: AtomicU64 = AtomicU64::new(0);

/// An id no other drawing has.
pub fn new_id() -> String {
    use std::hash::{BuildHasher, Hasher, RandomState};
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u64(NEXT_ID.fetch_add(1, Ordering::Relaxed));
    let mut left = hasher.finish();
    let letter = |_| {
        let digit = (left % 36) as u32;
        left /= 36;
        char::from_digit(digit, 36).unwrap_or('0')
    };
    (0..8).map(letter).collect()
}

pub(crate) fn frames_json(f: &Frames) -> Json {
    some(vec![("from", f.from.map(|i| i.to_string()).into()), ("to", f.to.map(|i| i.to_string()).into())])
}

pub(crate) fn read_frames(v: &Json) -> Frames {
    let at = |key: &str| v.get(key).text().and_then(Interval::exact);
    Frames { from: at("from"), to: at("to") }
}

impl Drawing {
    pub fn new(kind: Kind, points: Vec<Point>) -> Drawing {
        Drawing {
            id: new_id(),
            kind,
            points,
            style: Style::default(),
            locked: false,
            hidden: false,
            frames: Frames::default(),
            label: String::new(),
            label_across: Across::Center,
            label_down: Down::Top,
            offset: 0.0,
            text: String::new(),
            account: None,
            risk: None,
            bars: Vec::new(),
            picture: None,
        }
    }

    pub fn read(v: &Json) -> Option<Drawing> {
        let kind = Kind::named(v.get("kind").text()?)?;
        let n = |key: &str| v.get(key).number().filter(|n| n.is_finite());
        let pair = |t: &str, p: &str| Some((n(t)?, n(p)?));
        let points = match kind.family() {
            Level => vec![(0.0, n("price")?)],
            LevelFrom => vec![pair("time", "price")?],
            Moment | Vwap => vec![(n("time")?, 0.0)],
            Two => vec![pair("t1", "p1")?, pair("t2", "p2")?],
            Three => vec![pair("t1", "p1")?, pair("t2", "p2")?, pair("t3", "p3")?],
            Note => vec![pair("t", "p")?],
            Callout => vec![pair("t", "p")?, pair("bt", "bp")?],
            Position => vec![pair("start", "entry")?, pair("end", "target")?, pair("start", "stop")?],
            Brush | Shape(_) => {
                let flat: Option<Vec<f64>> =
                    v.get("points").list().iter().map(|p| p.number().filter(|n| n.is_finite())).collect();
                flat?.as_chunks().0.iter().map(|[t, p]| (*t, *p)).collect()
            }
        };
        let least = if let Shape(n) = kind.family() { n.max(1) } else { 1 };
        if points.len() < least {
            return None;
        }
        let words = |key: &str| v.get(key).text().unwrap_or("").to_string();
        let bars: Vec<f64> = v.get("bars").list().iter().filter_map(Json::number).collect();
        Some(Drawing {
            id: v.get("id").text().filter(|id| !id.is_empty())?.to_string(),
            style: Style::read(v.get("style")),
            locked: v.get("locked").bool() == Some(true),
            hidden: v.get("hidden").bool() == Some(true),
            frames: read_frames(v.get("frames")),
            label: words("label"),
            label_across: Across::read(v.get("labelH")).unwrap_or_default(),
            label_down: Down::read(v.get("labelV")).unwrap_or_default(),
            offset: n("offset").unwrap_or(0.0),
            text: words("text"),
            account: n("account"),
            risk: n("risk"),
            bars: bars.as_chunks().0.to_vec(),
            picture: v.get("src").text().map(str::to_string),
            ..Drawing::new(kind, points)
        })
    }

    pub fn json(&self) -> Json {
        let mut out = object! { "id" => self.id.as_str(), "kind" => self.kind.name() };
        let mut put = |key: &str, value: Json| {
            if !value.is_null() {
                out.set(key, value);
            }
        };
        let names: &[(&str, &str)] = match self.kind.family() {
            Level => &[("", "price")],
            LevelFrom => &[("time", "price")],
            Moment | Vwap => &[("time", "")],
            Two => &[("t1", "p1"), ("t2", "p2")],
            Three => &[("t1", "p1"), ("t2", "p2"), ("t3", "p3")],
            Note => &[("t", "p")],
            Callout => &[("t", "p"), ("bt", "bp")],
            Position => &[("start", "entry"), ("end", "target"), ("", "stop")],
            Brush | Shape(_) => &[],
        };
        for ((time, price), (t, p)) in names.iter().zip(&self.points) {
            for (name, value) in [(time, t), (price, p)].into_iter().filter(|(name, _)| !name.is_empty()) {
                put(name, (*value).into());
            }
        }
        if names.is_empty() {
            put("points", self.points.iter().flat_map(|(t, p)| [*t, *p]).collect::<Vec<f64>>().into());
        }
        let on = |is_on: bool| Json::from(is_on.then_some(true));
        let words = |text: &str| Json::from(Some(text).filter(|t| !t.is_empty()));
        if self.kind == Kind::Channel {
            put("offset", self.offset.into());
        }
        if self.kind.is_note() {
            put("text", self.text.as_str().into());
        }
        put("account", self.account.into());
        put("risk", self.risk.into());
        if !self.bars.is_empty() {
            put("bars", self.bars.concat().into());
        }
        put("src", self.picture.clone().into());
        if !self.style.is_plain() {
            put("style", self.style.json());
        }
        put("locked", on(self.locked));
        put("hidden", on(self.hidden));
        if self.frames != Frames::default() {
            put("frames", frames_json(&self.frames));
        }
        put("label", words(&self.label));
        if self.label_across != Across::default() {
            put("labelH", self.label_across.name().into());
        }
        if self.label_down != Down::default() {
            put("labelV", self.label_down.name().into());
        }
        out
    }

    pub fn color(&self, theme: &Theme) -> Color {
        let usual = if matches!(self.kind, Kind::Text | Kind::Table) { theme.text } else { theme.drawing };
        self.style.color.map_or(usual, |color| legible(color, theme))
    }

    pub fn fib(&self) -> Fib {
        let tool = fib_tool(self.kind).or_else(|| fib_tool(Kind::Fib));
        let own = self.style.fib.clone().unwrap_or_default();
        tool.map(|tool| own.decided(&tool)).unwrap_or_else(|| unreachable!("the retracement is a Fibonacci tool"))
    }

    pub fn ends(&self) -> Option<[LineEnd; 2]> {
        self.kind.ends().map(|usual| self.style.ends.unwrap_or(usual))
    }

    /// The price at one of a retracement's or an extension's levels.
    pub fn fib_price(&self, fib: &Fib, level: f64) -> f64 {
        let p = |k: usize| self.points[k].1;
        if self.kind == Kind::FibExtension {
            let reach = if fib.reverse { -level } else { level };
            return if fib.log && p(0) > 0.0 && p(1) > 0.0 && p(2) > 0.0 {
                p(2) * (p(1) / p(0)).powf(reach)
            } else {
                p(2) + (p(1) - p(0)) * reach
            };
        }
        let (one, zero) = if fib.reverse { (p(1), p(0)) } else { (p(0), p(1)) };
        if fib.log && one > 0.0 && zero > 0.0 { zero * (one / zero).powf(level) } else { zero + (one - zero) * level }
    }

    pub fn is_long(&self) -> bool {
        self.kind == Kind::Long
    }

    pub fn position(&self) -> PositionPlan {
        let price = |k: usize| self.points[k].1;
        let plan = |entry: f64, target: f64, stop: f64| {
            let (reward, risk) = ((target - entry).abs(), (entry - stop).abs());
            let amount =
                self.account.zip(self.risk).filter(|(a, r)| *a != 0.0 && *r != 0.0).map(|(a, r)| a * r / 100.0);
            let percent = |of: f64| if entry == 0.0 { 0.0 } else { of / entry * 100.0 };
            PositionPlan {
                reward_percent: percent(reward),
                risk_percent: percent(risk),
                ratio: (risk > 0.0).then(|| reward / risk),
                risk_amount: amount,
                quantity: amount.filter(|_| risk > 0.0).map(|a| a / risk),
            }
        };
        plan(price(0), price(1), price(2))
    }

    /// Keeps a position's target and stop on their own sides.
    fn keep_sides(&mut self) {
        let sign = if self.is_long() { 1.0 } else { -1.0 };
        let entry = self.points[0].1;
        if (self.points[1].1 - entry) * sign < 0.0 {
            self.points[1].1 = entry;
        }
        if (entry - self.points[2].1) * sign < 0.0 {
            self.points[2].1 = entry;
        }
        self.points[2].0 = self.points[0].0;
    }

    /// The other way round, at the same distances.
    pub fn flipped(&self) -> Drawing {
        let mut out = self.clone();
        out.kind = if self.is_long() { Kind::Short } else { Kind::Long };
        let entry = self.points[0].1;
        for p in &mut out.points[1..] {
            p.1 = 2.0 * entry - p.1;
        }
        out
    }

    /// Moves it from where `from` is: the whole of it by a time and a price, or one handle to a place.
    pub fn drag(&mut self, from: &Drawing, handle: Handle, to: Point, shift: impl Fn(f64) -> f64, by: f64) {
        let moved = |p: &Point| (shift(p.0), p.1 + by);
        let Handle::Point(k) = handle else {
            self.points = from.points.iter().map(moved).collect();
            if self.kind.family() == Level {
                self.points[0].0 = 0.0;
            }
            if self.kind.family() == Position {
                self.keep_sides();
            }
            return;
        };
        match self.kind.family() {
            Vwap => self.points[0].0 = to.0,
            // Its second handle is the note itself, which moves by as much as the pointer.
            Callout if k == 1 => self.points[1] = moved(&from.points[1]),
            Position => {
                match k {
                    0 => self.points[0] = to,
                    1 => self.points[1].1 = to.1,
                    2 => self.points[2].1 = to.1,
                    _ => self.points[1].0 = to.0,
                }
                self.keep_sides();
            }
            Two if k >= 2 => {
                if self.kind == Kind::Channel {
                    self.offset = to.1 - (from.points[0].1 + from.points[1].1) / 2.0;
                } else {
                    // The other two corners of a box.
                    self.points[k - 2].0 = to.0;
                    self.points[3 - k].1 = to.1;
                }
            }
            _ => {
                if let Some(p) = self.points.get_mut(k) {
                    *p = to;
                }
            }
        }
    }

    /// A copy a little way off.
    pub fn copied(&self, shift: impl Fn(f64) -> f64, by: f64) -> Drawing {
        let mut out = Drawing { id: new_id(), locked: false, hidden: false, ..self.clone() };
        out.drag(self, Handle::Body, (0.0, 0.0), shift, by);
        out
    }

    /// The prices that can be typed, with what each is called.
    pub fn prices(&self) -> Vec<(String, f64)> {
        let names: Vec<String> = match self.kind.family() {
            Moment | Vwap | Brush => Vec::new(),
            _ if self.kind == Kind::VolumeProfile => Vec::new(),
            Level | LevelFrom | Note => vec!["Price".to_string()],
            Callout => ["Point", "Label"].map(str::to_string).into(),
            Position => ["Entry", "Target", "Stop"].map(str::to_string).into(),
            Two | Three | Shape(_) => (1..=self.points.len()).map(|k| format!("#{k} price")).collect(),
        };
        names.into_iter().zip(&self.points).map(|(name, p)| (name, p.1)).collect()
    }

    /// Sets those prices. None leaves one as it is.
    pub fn set_prices(&mut self, prices: &[Option<f64>]) {
        for (p, price) in self.points.iter_mut().zip(prices) {
            p.1 = price.filter(|v| v.is_finite()).unwrap_or(p.1);
        }
        if self.kind.family() == Position {
            self.keep_sides();
        }
    }
}

/// What a position stands to win and lose.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PositionPlan {
    pub reward_percent: f64,
    pub risk_percent: f64,
    pub ratio: Option<f64>,
    pub risk_amount: Option<f64>,
    pub quantity: Option<f64>,
}

/// What of a drawing the pointer is on: one of its points, or the rest of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Handle {
    Body,
    Point(usize),
}

/// What the pointer does on the chart when it isn't drawing.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Pointer {
    #[default]
    Cross,
    Dot,
    Arrow,
    Demo,
}

impl Default for Tool {
    fn default() -> Tool {
        Tool::Pointer(Pointer::Cross)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tool {
    Pointer(Pointer),
    Eraser,
    Zoom,
    Draw(Kind),
}

impl Tool {
    pub fn named(name: &str) -> Option<Tool> {
        Some(match name {
            "cursor" => Tool::Pointer(Pointer::Cross),
            "dot" => Tool::Pointer(Pointer::Dot),
            "arrowcursor" => Tool::Pointer(Pointer::Arrow),
            "demo" => Tool::Pointer(Pointer::Demo),
            "eraser" => Tool::Eraser,
            "zoom" => Tool::Zoom,
            _ => Tool::Draw(Kind::named(name)?),
        })
    }

    pub fn is_pointer(self) -> bool {
        matches!(self, Tool::Pointer(_))
    }
}
