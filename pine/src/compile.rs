use crate::ast::*;
use crate::broker::{Commission, Config, Quantity};
use crate::builtins::{Builtin, Does, Named};
use crate::color::{PALETTE, with_transparency};
use crate::library::{FUNCTIONS, VALUES, constant, power, sign};
use crate::machine::{Function, Kind, MAX_HISTORY, NOWHERE, Op as Code, Reg, Request, Shape, binary, unary};
use crate::runtime::{BOXES, LABELS, LINES, Runtime, Source};
use crate::shapes::{POINT_FIELDS, POINT_KIND};
use crate::timeframe::{Timeframe, Unit};
use crate::value::Value;
use crate::walk::{Node, any, dotted, each};
use crate::{Pos, Problem};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::LazyLock;
use tickr_base::date::HOUR;
use tickr_base::interval::Zone;
use tickr_base::number::{larger, smaller};
use tickr_study::color::Color;
use tickr_study::def::{Fill, Line, PriceScale, ScriptAlert, Setup, Shape as SeriesShape, Stepped};

type Read<T> = Result<T, Problem>;

const DEFAULT_COLOR: Color = Color::rgb(0x2962ff);
const GRAY: Color = PALETTE[4].1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InputKind {
    Whole,
    Number,
    Bool,
    Source,
    Text,
    Color,
}

#[derive(Clone, Debug)]
pub struct InputSpec {
    pub key: String,
    /// The name older versions of tickr saved it under.
    pub legacy_key: String,
    pub label: String,
    pub kind: InputKind,
    pub default: Value,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub step: Option<f64>,
    pub options: Option<Vec<Value>>,
    /// What the options are shown as, when not as themselves.
    pub labels: Option<Vec<String>>,
    pub group: Option<String>,
    pub inline: Option<String>,
    pub tooltip: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ShapeSpec {
    pub key: String,
    pub label: String,
}

#[derive(Clone, Debug)]
pub struct TypeInfo {
    /// By their places among the program's names.
    pub fields: Vec<usize>,
}

impl TypeInfo {
    pub fn place(&self, name: usize) -> Option<usize> {
        self.fields.iter().position(|f| *f == name)
    }
}

/// What a person chose, for building a script again with it.
#[derive(Clone, Debug, Default)]
pub struct Given {
    pub inputs: Vec<Value>,
    pub hidden: HashSet<String>,
    /// Leaves out everything that no request for other bars needs.
    pub secured_only: bool,
}

pub struct Program {
    pub title: String,
    pub library: bool,
    pub short_title: Option<String>,
    pub overlay: bool,
    pub price_scale: PriceScale,
    pub version: u32,
    pub inputs: Vec<InputSpec>,
    pub shapes: Vec<ShapeSpec>,
    pub series: Vec<Line>,
    pub levels: Vec<f64>,
    pub fills: Vec<Fill>,
    pub bar_colors: Option<usize>,
    pub backgrounds: Vec<usize>,
    pub securities: usize,
    pub intrabars: Vec<String>,
    pub strategy: Option<Config>,
    /// Series whose offset is only known once the script has run, and where it is kept.
    pub offsets: Vec<(usize, Reg)>,
    pub alerts: Vec<ScriptAlert>,
    pub problems: Vec<Problem>,
    pub warnings: Vec<Problem>,
    pub dynamic_colors: bool,
    pub drawing_limits: [usize; 3],
    pub histories: [usize; Source::ALL.len()],
    /// The script itself, and then its functions.
    pub functions: Vec<Function>,
    pub builtins: Vec<Builtin>,
    pub named: Vec<Named>,
    pub requests: Vec<Request>,
    pub marks: Vec<Shape>,
    pub kinds: Vec<Kind>,
    pub types: Vec<TypeInfo>,
    pub names: Vec<String>,
}

#[derive(Clone, Copy, Debug)]
enum Handle {
    Plot { series: usize },
    Level { price: f64, series: Option<usize> },
}

#[derive(Clone, Debug)]
struct Slot {
    slot: Reg,
    layout: usize,
    /// Its value when it is always the same.
    value: Option<Value>,
    whole: bool,
    expr: Option<Rc<Expr>>,
    input: Option<Value>,
}

#[derive(Clone, Debug)]
enum Binding {
    Slot(Slot),
    /// A plot or a level, and the variable it was drawn from.
    Handle(usize),
}

#[derive(Clone)]
struct UserFunction {
    params: Vec<String>,
    defaults: Vec<Option<Expr>>,
    layout: usize,
    /// How many values the tuple it gives has, or 0.
    tuple: usize,
}

struct Scope {
    parent: Option<usize>,
    names: HashMap<String, Binding>,
    /// Functions are named apart from variables, as in Pine: `ma = ma(src, 14)` calls one and declares the other, and a
    /// method called close() leaves `close` the price.
    functions: HashMap<String, Rc<UserFunction>>,
    in_function: bool,
    depth: usize,
}

#[derive(Default)]
struct Layout {
    done: Function,
    numbers: HashMap<u64, Reg>,
    /// The next place for something in passing, and the most there have been.
    next: usize,
    /// Where the last jump leads, as instructions from there on may be reached from elsewhere.
    label: usize,
}

struct Loop {
    /// Where its value goes, when anything wants it.
    out: Option<Reg>,
    breaks: Vec<usize>,
    continues: Vec<usize>,
}

const CONSTANT: Reg = 1 << 30;
const PASSING: Reg = 1 << 31;

struct Args {
    exprs: Vec<Option<Expr>>,
}

struct Compiler<'a> {
    version: u32,
    given: Option<&'a Given>,
    rt: Runtime,
    out: Program,
    layouts: Vec<Layout>,
    current: usize,
    scopes: Vec<Scope>,
    loops: Vec<Loop>,
    handles: Vec<(Handle, Option<String>)>,
    /// What stands behind a value in passing: a plot, or an input's default.
    handle_of: HashMap<Reg, usize>,
    input_of: HashMap<Reg, Value>,
    reassigned: HashSet<String>,
    declaring: Option<(Pos, String)>,
    /// Set for the expression about to be compiled when nothing wants its value.
    unused: bool,
    extras: Vec<(usize, f64)>,
    warned: HashSet<String>,
    types: HashMap<String, usize>,
    type_fields: Vec<Vec<(String, Option<Expr>)>>,
    enums: HashMap<String, Vec<(String, String)>>,
    methods: HashMap<String, Vec<(String, Rc<UserFunction>)>>,
    input_names: HashMap<String, usize>,
    shape_names: HashMap<String, usize>,
    builtin_places: HashMap<String, usize>,
    named_places: HashMap<String, usize>,
    declared: bool,
}

fn refuse<T>(message: impl Into<String>, pos: Pos) -> Read<T> {
    Err(Problem::new(message, pos))
}

const V3_NAMES: &[(&str, &str)] = &[
    ("line", "plot.style_line"),
    ("stepline", "plot.style_stepline"),
    ("histogram", "plot.style_histogram"),
    ("cross", "plot.style_cross"),
    ("area", "plot.style_area"),
    ("columns", "plot.style_columns"),
    ("circles", "plot.style_circles"),
    ("linebr", "plot.style_linebr"),
    ("areabr", "plot.style_areabr"),
    ("bool", "input.bool"),
    ("integer", "input.integer"),
    ("float", "input.float"),
    ("string", "input.string"),
    ("source", "input.source"),
    ("resolution", "input.resolution"),
    ("symbol", "input.symbol"),
    ("session", "input.session"),
    ("tickerid", "syminfo.tickerid"),
    ("ticker", "syminfo.ticker"),
    ("period", "timeframe.period"),
    ("interval", "timeframe.multiplier"),
    ("isintraday", "timeframe.isintraday"),
    ("isdaily", "timeframe.isdaily"),
    ("isweekly", "timeframe.isweekly"),
    ("ismonthly", "timeframe.ismonthly"),
];

/// Before v4 colours, plot styles, input types and chart properties were bare names.
fn v3_name(name: &str) -> Option<String> {
    if PALETTE.iter().any(|(c, _)| *c == name) {
        return Some(format!("color.{name}"));
    }
    V3_NAMES.iter().find(|(old, _)| *old == name).map(|(_, new)| (*new).to_string())
}

const STYLE_SPACES: [&str; 27] = [
    "plot",
    "hline",
    "shape",
    "location",
    "size",
    "display",
    "format",
    "line",
    "label",
    "box",
    "table",
    "text",
    "extend",
    "xloc",
    "yloc",
    "position",
    "font",
    "scale",
    "currency",
    "alert",
    "barmerge",
    "adjustment",
    "dividends",
    "earnings",
    "splits",
    "backadjustment",
    "settlement_as_close",
];
const DRAWINGS: [&str; 7] = ["line", "label", "box", "table", "polyline", "linefill", "chart"];
const METHOD_SPACES: [&str; 8] = ["array", "map", "matrix", "line", "label", "box", "table", "str"];

const LOWER_PARAMS: &[&str] = &[
    "symbol",
    "timeframe",
    "expression",
    "ignore_invalid_symbol",
    "currency",
    "ignore_invalid_timeframe",
    "calc_bars_count",
];
const SECURITY_PARAMS: &[&str] =
    &["symbol", "timeframe", "expression", "gaps", "lookahead", "ignore_invalid_symbol", "currency", "calc_bars_count"];
const BARCOLOR_PARAMS: &[&str] = &["color", "offset", "editable", "show_last", "title", "display"];
const V4_BGCOLOR_PARAMS: &[&str] = &["color", "transp", "offset", "editable", "show_last", "title", "display"];
const BGCOLOR_PARAMS: &[&str] = &["color", "offset", "editable", "show_last", "title", "display", "force_overlay"];
const PLOT_PARAMS: &[&str] = &[
    "series",
    "title",
    "color",
    "linewidth",
    "style",
    "trackprice",
    "histbase",
    "offset",
    "join",
    "editable",
    "show_last",
    "display",
    "format",
    "precision",
    "force_overlay",
    "linestyle",
    "transp",
];
const SHAPE_PARAMS: &[&str] = &[
    "series",
    "title",
    "style",
    "location",
    "color",
    "offset",
    "text",
    "textcolor",
    "editable",
    "size",
    "show_last",
    "display",
    "format",
    "precision",
    "force_overlay",
    "transp",
];
const CHAR_PARAMS: &[&str] = &[
    "series",
    "title",
    "char",
    "location",
    "color",
    "offset",
    "text",
    "textcolor",
    "editable",
    "size",
    "show_last",
    "display",
    "format",
    "precision",
    "force_overlay",
    "transp",
];
const ARROW_PARAMS: &[&str] = &[
    "series",
    "title",
    "colorup",
    "colordown",
    "offset",
    "minheight",
    "maxheight",
    "editable",
    "show_last",
    "display",
    "format",
    "precision",
    "force_overlay",
    "transp",
];
const HLINE_PARAMS: &[&str] = &["price", "title", "color", "linestyle", "linewidth", "editable", "display"];
const FILL_PARAMS: &[&str] = &["hline1", "hline2", "color", "title", "editable", "fillgaps", "display", "transp"];
const GRADIENT_PARAMS: &[&str] = &[
    "plot1",
    "plot2",
    "top_value",
    "bottom_value",
    "top_color",
    "bottom_color",
    "title",
    "display",
    "fillgaps",
    "editable",
];
const INDICATOR_PARAMS: &[&str] = &[
    "title",
    "shorttitle",
    "overlay",
    "format",
    "precision",
    "scale",
    "max_bars_back",
    "timeframe",
    "timeframe_gaps",
    "explicit_plot_zorder",
    "max_lines_count",
    "max_labels_count",
    "max_boxes_count",
    "calc_bars_count",
    "max_polylines_count",
    "dynamic_requests",
    "behind_chart",
];
const STRATEGY_PARAMS: &[&str] = &[
    "title",
    "shorttitle",
    "overlay",
    "format",
    "precision",
    "scale",
    "pyramiding",
    "calc_on_order_fills",
    "calc_on_every_tick",
    "max_bars_back",
    "backtest_fill_limits_assumption",
    "default_qty_type",
    "default_qty_value",
    "initial_capital",
    "currency",
    "slippage",
    "commission_type",
    "commission_value",
    "process_orders_on_close",
    "close_entries_rule",
    "margin_long",
    "margin_short",
    "explicit_plot_zorder",
    "max_lines_count",
    "max_labels_count",
    "max_boxes_count",
    "risk_free_rate",
    "use_bar_magnifier",
    "fill_orders_on_standard_ohlc",
    "max_polylines_count",
    "dynamic_requests",
    "behind_chart",
];
const LIBRARY_PARAMS: &[&str] = &["title", "overlay", "dynamic_requests"];
const STUDY_PARAMS: &[&str] = &[
    "title",
    "shorttitle",
    "overlay",
    "format",
    "precision",
    "scale",
    "max_bars_back",
    "resolution",
    "resolution_gaps",
    "max_lines_count",
    "max_labels_count",
    "max_boxes_count",
];
const OPTIONS_PARAMS: &[&str] =
    &["defval", "title", "options", "tooltip", "inline", "group", "confirm", "display", "active"];
const V4_INPUT_PARAMS: &[&str] =
    &["defval", "title", "type", "minval", "maxval", "confirm", "step", "options", "tooltip", "inline", "group"];
const V5_INPUT_PARAMS: &[&str] = &["defval", "title", "tooltip", "inline", "group", "display", "active"];
const NUMBER_INPUT_PARAMS: &[&str] = &[
    "defval", "title", "minval", "maxval", "step", "tooltip", "inline", "group", "confirm", "display", "active",
    "options",
];
const PLAIN_INPUT_PARAMS: &[&str] = &["defval", "title", "tooltip", "inline", "group", "confirm", "display", "active"];
const SOURCE_INPUT_PARAMS: &[&str] = &["defval", "title", "tooltip", "inline", "group", "display", "active"];

fn input_kind(name: &str) -> Option<InputKind> {
    Some(match name {
        "input.int" | "input.time" => InputKind::Whole,
        "input.float" | "input.price" => InputKind::Number,
        "input.bool" => InputKind::Bool,
        "input.source" => InputKind::Source,
        "input.string" | "input.text_area" | "input.timeframe" | "input.session" | "input.symbol" | "input.enum" => {
            InputKind::Text
        }
        "input.color" => InputKind::Color,
        _ => return None,
    })
}

fn v4_input_kind(name: &str) -> Option<InputKind> {
    match name {
        "input.integer" => Some(InputKind::Whole),
        "input.resolution" => Some(InputKind::Text),
        "input.int" | "input.text_area" | "input.timeframe" | "input.enum" => None,
        name => input_kind(name),
    }
}

fn input_params(kind: InputKind) -> &'static [&'static str] {
    match kind {
        InputKind::Whole | InputKind::Number => NUMBER_INPUT_PARAMS,
        InputKind::Bool | InputKind::Color => PLAIN_INPUT_PARAMS,
        InputKind::Source => SOURCE_INPUT_PARAMS,
        InputKind::Text => OPTIONS_PARAMS,
    }
}

fn input_key(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars() {
        if c.is_ascii_alphanumeric() || c == '_' {
            out.push(c);
        } else if !out.ends_with('\u{0}') {
            out.push('\u{0}');
        }
    }
    out.replace('\u{0}', "_").trim_matches('_').chars().take(24).collect()
}

fn unique_key(taken: &mut HashMap<String, usize>, base: String) -> String {
    let seen = taken.entry(base.clone()).or_default();
    *seen += 1;
    if *seen > 1 { format!("{}_{seen}", base.chars().take(21).collect::<String>()) } else { base }
}

/// Like TradingView, an input without a title is named after the variable it is assigned to.
fn variable_label(name: &str) -> String {
    let words = name.split('_').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    let mut chars = words.chars();
    chars.next().map_or(String::new(), |c| c.to_uppercase().collect::<String>() + chars.as_str())
}

const TIMEFRAMES: [&str; 14] = ["", "1", "3", "5", "15", "30", "45", "60", "120", "180", "240", "D", "W", "M"];

fn timeframe_choices(default: &str) -> Vec<Value> {
    let ms = |t: &str| if t.is_empty() { 0 } else { Timeframe::read(t).map_or(i64::MAX, Timeframe::ms) };
    let mut all: Vec<&str> = TIMEFRAMES.iter().copied().filter(|t| ms(t) != ms(default)).chain([default]).collect();
    all.sort_by_key(|t| ms(t));
    all.into_iter().map(Value::text).collect()
}

fn timeframe_label(text: &str) -> String {
    match Timeframe::read(text) {
        None if text.is_empty() => "Chart".to_string(),
        None => text.to_string(),
        Some(Timeframe { unit: Unit::Minutes, count }) if count % 60 == 0 => format!("{}h", count / 60),
        Some(Timeframe { unit, count }) => {
            let letter = match unit {
                Unit::Seconds => 's',
                Unit::Minutes => 'm',
                Unit::Days => 'D',
                Unit::Weeks => 'W',
                Unit::Months => 'M',
            };
            format!("{count}{letter}")
        }
    }
}

/// Built-ins that give the same for the same, so that constants can be worked out while compiling. An array can't: it has
/// to be made afresh.
fn is_foldable(name: &str) -> bool {
    matches!(name, "nz" | "na" | "int" | "float" | "bool")
        || name.starts_with("color.")
        || (name.starts_with("str.") && name != "str.split" && name != "str.format_time")
        || (name.starts_with("math.")
            && !name.starts_with("math.random")
            && name != "math.sum"
            && !name.contains("mintick"))
}

fn fits(b: &Builtin, call: &Call) -> bool {
    if !b.variadic && call.args.len() > b.params.len() {
        return false;
    }
    let named = call.named.iter().filter_map(|n| b.params.iter().position(|p| *p == n.name));
    let given: HashSet<usize> = (0..call.args.len()).chain(named).collect();
    given.len() >= b.required
}

fn point_form(name: &str) -> Option<&'static str> {
    match name {
        "line.new" => Some("line.new_from_points"),
        "label.new" => Some("label.new_from_point"),
        "box.new" => Some("box.new_from_points"),
        _ => None,
    }
}

fn series_shape(style: &str) -> Option<(SeriesShape, Stepped)> {
    Some(match style {
        "plot.style_line" | "plot.style_linebr" => (SeriesShape::Line, Stepped::No),
        "plot.style_area" | "plot.style_areabr" => (SeriesShape::Area, Stepped::No),
        "plot.style_stepline" | "plot.style_steplinebr" | "plot.style_stepline_diamond" => {
            (SeriesShape::Line, Stepped::Riser)
        }
        "plot.style_histogram" | "plot.style_columns" => (SeriesShape::Histogram, Stepped::No),
        "plot.style_circles" | "plot.style_cross" => (SeriesShape::Dots, Stepped::No),
        _ => return None,
    })
}

/// Names of functions that are neither in the library nor a script's own.
static SPECIAL: LazyLock<HashSet<&str>> = LazyLock::new(|| {
    HashSet::from([
        "indicator",
        "study",
        "strategy",
        "library",
        "security",
        "request.security",
        "request.security_lower_tf",
        "heikinashi",
        "ticker.heikinashi",
        "ticker.standard",
        "plot",
        "plotshape",
        "plotchar",
        "plotarrow",
        "hline",
        "fill",
        "alertcondition",
        "barcolor",
        "bgcolor",
        "plotcandle",
        "plotbar",
        "alert",
        "max_bars_back",
        "iff",
        "input",
    ])
});

fn with_root(e: &Expr, root: &Expr) -> Expr {
    match &e.kind {
        ExprKind::Member(object, name) => {
            Expr { pos: e.pos, kind: ExprKind::Member(Box::new(with_root(object, root)), name.clone()) }
        }
        _ => root.clone(),
    }
}

impl Compiler<'_> {
    fn layout(&mut self) -> &mut Layout {
        &mut self.layouts[self.current]
    }

    fn emit(&mut self, op: Code, pos: Pos) -> usize {
        let f = &mut self.layout().done;
        f.code.push(op);
        f.places.push(pos);
        f.code.len() - 1
    }

    fn put(&mut self, op: Code) -> usize {
        self.emit(op, Pos::default())
    }

    /// Where the next instruction goes, as somewhere to jump to.
    fn here(&mut self) -> usize {
        let layout = self.layout();
        layout.label = layout.done.code.len();
        layout.label
    }

    fn passing(&mut self) -> Reg {
        self.places(1)
    }

    fn places(&mut self, count: usize) -> Reg {
        let layout = self.layout();
        let at = layout.next;
        layout.next += count;
        layout.done.temporaries = layout.done.temporaries.max(layout.next);
        PASSING | at as Reg
    }

    fn constant(&mut self, v: Value) -> Reg {
        let bits = if let Value::Number(x) = v { Some(x.to_bits()) } else { None };
        let layout = self.layout();
        if let Some(at) = bits.and_then(|b| layout.numbers.get(&b)) {
            return *at;
        }
        let at = CONSTANT | layout.done.constants.len() as Reg;
        layout.done.constants.push(v);
        if let Some(bits) = bits {
            layout.numbers.insert(bits, at);
        }
        at
    }

    fn na(&mut self) -> Reg {
        self.constant(Value::Number(f64::NAN))
    }

    fn known(&self, reg: Reg) -> Option<&Value> {
        let is_constant = reg & PASSING == 0 && reg & CONSTANT != 0;
        is_constant.then(|| &self.layouts[self.current].done.constants[(reg & !CONSTANT) as usize])
    }

    fn list(&mut self, regs: Vec<Reg>) -> usize {
        let lists = &mut self.layout().done.lists;
        lists.push(regs);
        lists.len() - 1
    }

    fn site(&mut self) -> usize {
        let f = &mut self.layout().done;
        f.sites += 1;
        f.sites - 1
    }

    fn slot(&mut self, is_var: bool) -> Reg {
        let f = &mut self.layout().done;
        let slot = f.slots;
        f.slots += 1;
        f.depths.push(0);
        if is_var {
            f.vars.push(slot);
        }
        slot as Reg
    }

    /// Points a jump at the next instruction.
    fn land(&mut self, jump: usize) {
        let here = self.here();
        match &mut self.layout().done.code[jump] {
            Code::Jump(to)
            | Code::Unless { to, .. }
            | Code::When { to, .. }
            | Code::UnlessLess { to, .. }
            | Code::UnlessGreater { to, .. }
            | Code::UnlessLessOrEqual { to, .. }
            | Code::UnlessGreaterOrEqual { to, .. }
            | Code::UnlessEqual { to, .. }
            | Code::UnlessKind { to, .. }
            | Code::Receive { to, .. }
            | Code::WhenNa { to, .. }
            | Code::WhenBegun { to, .. }
            | Code::ForBegin { end: to, .. }
            | Code::ForTest { end: to, .. }
            | Code::EachBegin { end: to, .. }
            | Code::EachNext { end: to, .. } => *to = here as u32,
            _ => {}
        }
    }

    /// Jumps when a value isn't true, in one instruction with the comparison that made it where there was one.
    fn unless(&mut self, a: Reg) -> usize {
        let layout = self.layout();
        let fresh = a & PASSING != 0 && layout.done.code.len() > layout.label;
        let joined = layout.done.code.last().filter(|_| fresh).and_then(|op| match *op {
            Code::Less { to, a: x, b } if to == a => Some(Code::UnlessLess { a: x, b, to: 0 }),
            Code::Greater { to, a: x, b } if to == a => Some(Code::UnlessGreater { a: x, b, to: 0 }),
            Code::Equal { to, a: x, b } if to == a => Some(Code::UnlessEqual { a: x, b, to: 0 }),
            Code::Binary { op: Op::LessOrEqual, to, a: x, b } if to == a => {
                Some(Code::UnlessLessOrEqual { a: x, b, to: 0 })
            }
            Code::Binary { op: Op::GreaterOrEqual, to, a: x, b } if to == a => {
                Some(Code::UnlessGreaterOrEqual { a: x, b, to: 0 })
            }
            _ => None,
        });
        let Some(op) = joined else {
            return self.put(Code::Unless { a, to: 0 });
        };
        let last = layout.done.code.len() - 1;
        layout.done.code[last] = op;
        last
    }

    /// Takes back everything emitted since `mark`.
    fn forget(&mut self, mark: usize) {
        let layout = self.layout();
        layout.done.code.truncate(mark);
        layout.done.places.truncate(mark);
        layout.label = layout.label.min(mark);
    }

    fn mark(&mut self) -> usize {
        self.layout().done.code.len()
    }

    /// Puts a value somewhere, straight from the instruction that makes it when nothing else can lead there.
    fn store(&mut self, to: Reg, a: Reg) {
        if to == a {
            return;
        }
        let named = self.handle_of.contains_key(&a) || self.input_of.contains_key(&a);
        let layout = self.layout();
        let last = layout.done.code.len();
        if a & PASSING != 0
            && !named
            && last > layout.label
            && let Some(made) = layout.done.code.last_mut().and_then(goal).filter(|made| **made == a)
        {
            *made = to;
            return;
        }
        self.put(Code::Move { to, a });
    }

    fn warn(&mut self, message: impl Into<String>, pos: Pos) {
        let message = message.into();
        if self.warned.insert(message.clone()) {
            self.out.warnings.push(Problem::new(message, pos));
        }
    }

    fn child(&mut self, parent: usize) -> usize {
        let Scope { in_function, depth, .. } = self.scopes[parent];
        self.scopes.push(Scope {
            parent: Some(parent),
            names: HashMap::new(),
            functions: HashMap::new(),
            in_function,
            depth: depth + 1,
        });
        self.scopes.len() - 1
    }

    fn lookup(&self, name: &str, scope: usize) -> Option<&Binding> {
        let mut at = Some(scope);
        while let Some(k) = at {
            if let Some(found) = self.scopes[k].names.get(name) {
                return Some(found);
            }
            at = self.scopes[k].parent;
        }
        None
    }

    fn variable(&self, name: &str, scope: usize) -> Option<&Slot> {
        if let Some(Binding::Slot(slot)) = self.lookup(name, scope) { Some(slot) } else { None }
    }

    fn function(&self, name: &str, scope: usize) -> Option<Rc<UserFunction>> {
        let mut at = Some(scope);
        while let Some(k) = at {
            if let Some(found) = self.scopes[k].functions.get(name) {
                return Some(found.clone());
            }
            at = self.scopes[k].parent;
        }
        None
    }

    fn bind_name(&mut self, scope: usize, name: &str, slot: Reg, pos: Pos) -> Read<()> {
        let layout = self.current;
        let names = &mut self.scopes[scope].names;
        if names.contains_key(name) && name != "_" {
            return refuse(format!("'{name}' is already defined; use := to assign to it"), pos);
        }
        let binding = Slot { slot, layout, value: None, whole: false, expr: None, input: None };
        names.insert(name.to_string(), Binding::Slot(binding));
        Ok(())
    }

    fn is_global(&self, scope: usize) -> bool {
        !self.scopes[scope].in_function && self.scopes[scope].depth == 0
    }

    fn global_only(&self, name: &str, scope: usize, pos: Pos) -> Read<()> {
        if self.is_global(scope) {
            Ok(())
        } else {
            refuse(format!("{name}() can only be called in the global scope"), pos)
        }
    }

    /// Whether working out an expression may change a variable.
    fn may_change(&self, e: &Expr) -> bool {
        any(e, |e| match &e.kind {
            ExprKind::Call(call) => match dotted(&call.callee) {
                Some(name) => {
                    let method = name.rsplit('.').next().unwrap_or("");
                    self.function(&name, 0).is_some() || self.methods.contains_key(method)
                }
                None => true,
            },
            ExprKind::If(..) | ExprKind::For(_) | ExprKind::ForIn(_) | ExprKind::While(..) | ExprKind::Switch(_) => {
                true
            }
            _ => false,
        })
    }

    /// Copies a variable read before something that may change it.
    fn steady<'e>(&mut self, reg: Reg, mut later: impl Iterator<Item = &'e Expr>) -> Reg {
        let is_variable = reg & (CONSTANT | PASSING) == 0;
        if !is_variable || !later.any(|e| self.may_change(e)) {
            return reg;
        }
        let to = self.passing();
        self.put(Code::Move { to, a: reg });
        to
    }

    fn statement(&mut self, s: &Stmt, scope: usize) -> Read<Option<Reg>> {
        let pos = s.pos;
        match &s.kind {
            StmtKind::Declare { keep, name, value, .. } => {
                self.declare(keep.is_some(), name, value, pos, scope).map(Some)
            }
            StmtKind::DeclareTuple { names, value } => {
                let a = self.expr(value, scope)?;
                let mut into = Vec::new();
                for name in names {
                    if name == "_" {
                        into.push(NOWHERE);
                        continue;
                    }
                    let slot = self.slot(false);
                    self.bind_name(scope, name, slot, pos)?;
                    into.push(slot);
                }
                let into = self.list(into);
                self.emit(Code::Untuple { a, into: into as u32 }, pos);
                Ok(Some(self.na()))
            }
            StmtKind::Assign { name, op, value } => self.assign(name, *op, value, pos, scope).map(Some),
            StmtKind::Run(e) => self.expr(e, scope).map(Some),
            StmtKind::Function(f) => {
                if !self.is_global(scope) {
                    return refuse("Functions can only be declared in the global scope", pos);
                }
                self.declare_function(f, pos, scope).map(|()| None)
            }
            StmtKind::Type { name, fields } => {
                if !self.is_global(scope) {
                    return refuse("Types can only be declared in the global scope", pos);
                }
                self.declare_type(name, fields, pos, scope).map(|()| None)
            }
            StmtKind::Enum { name, members } => {
                let mut all = Vec::new();
                for m in members {
                    let title = match &m.value {
                        Some(e) => {
                            let reg = self.expr(e, scope)?;
                            self.known(reg).and_then(Value::as_text).map(str::to_string)
                        }
                        None => None,
                    };
                    all.push((m.name.clone(), title.unwrap_or_else(|| m.name.clone())));
                }
                self.enums.insert(name.clone(), all);
                Ok(None)
            }
            StmtKind::AssignField { object, field, op, value } => {
                let a = self.expr(object, scope)?;
                let a = self.steady(a, [value].into_iter());
                let value = self.expr(value, scope)?;
                let name = self.name_place(field);
                self.emit(Code::SetField { a, name: name as u32, op: *op, value }, pos);
                Ok(Some(self.na()))
            }
            StmtKind::Import { .. } => refuse("Libraries can only be imported at the top of a script", pos),
            StmtKind::Break | StmtKind::Continue => {
                let leaves = s.kind == StmtKind::Break;
                let Some(out) = self.loops.last().map(|l| l.out) else {
                    let word = if leaves { "break" } else { "continue" };
                    return refuse(format!("{word} can only be used inside a loop"), pos);
                };
                let na = self.na();
                if let Some(to) = out {
                    self.put(Code::Move { to, a: na });
                }
                let jump = self.put(Code::Jump(0));
                if let Some(l) = self.loops.last_mut() {
                    if leaves { &mut l.breaks } else { &mut l.continues }.push(jump);
                }
                Ok(Some(na))
            }
        }
    }

    fn declare(&mut self, is_var: bool, name: &str, value: &Expr, pos: Pos, scope: usize) -> Read<Reg> {
        // Up to v2 a declaration can read its own past, as in `i1 = c1*src + c2*nz(i1[1])`.
        let mentions = |e: &Expr| any(e, |e| matches!(&e.kind, ExprKind::Name(n) if n == name));
        if self.version < 3 && !is_var && !self.scopes[scope].names.contains_key(name) && mentions(value) {
            let slot = self.slot(false);
            self.bind_name(scope, name, slot, pos)?;
            let a = self.expr(value, scope)?;
            self.store(slot, a);
            return Ok(slot);
        }
        self.declaring = Some((value.pos, name.to_string()));
        let slot = self.slot(is_var);
        let begun = is_var.then(|| self.put(Code::WhenBegun { slot, to: 0 }));
        let a = match self.expr_into(value, scope, slot) {
            Ok(a) => a,
            Err(problem) => {
                // Later lines that use it shouldn't be refused as well.
                let _ = self.bind_name(scope, name, slot, pos);
                return Err(problem);
            }
        };
        if let Some(handle) = self.handle_of.get(&a).copied() {
            if self.scopes[scope].names.contains_key(name) {
                return refuse(format!("'{name}' is already defined"), pos);
            }
            self.scopes[scope].names.insert(name.to_string(), Binding::Handle(handle));
            begun.into_iter().for_each(|jump| self.land(jump));
            return Ok(a);
        }
        self.bind_name(scope, name, slot, pos)?;
        let known = self.known(a).cloned();
        let same_always = (!is_var || known.is_some()) && self.is_global(scope) && !self.reassigned.contains(name);
        if same_always {
            let whole = self.is_whole(value, scope);
            let input = self.input_of.get(&a).cloned();
            if let Some(Binding::Slot(b)) = self.scopes[scope].names.get_mut(name) {
                b.value = known;
                b.whole = whole;
                b.expr = Some(Rc::new(value.clone()));
                b.input = input;
            }
        }
        self.store(slot, a);
        if let Some(jump) = begun {
            self.put(Code::Begun { slot });
            self.land(jump);
        }
        Ok(slot)
    }

    fn assign(&mut self, name: &str, op: Option<Op>, value: &Expr, pos: Pos, scope: usize) -> Read<Reg> {
        let (slot, layout) = match self.lookup(name, scope) {
            None => return refuse(format!("Undeclared identifier '{name}'"), pos),
            Some(Binding::Handle(_)) => return refuse(format!("Cannot assign to '{name}'"), pos),
            Some(Binding::Slot(b)) => (b.slot, b.layout),
        };
        let before = op.map(|_| self.read_slot(slot, layout));
        let before = before.map(|a| self.steady(a, [value].into_iter()));
        let is_own = op.is_none() && layout == self.current;
        let mut a = if is_own { self.expr_into(value, scope, slot)? } else { self.expr(value, scope)? };
        if let (Some(op), Some(before)) = (op, before) {
            a = self.combine(op, before, a);
        }
        if layout == self.current {
            self.store(slot, a);
            return Ok(slot);
        }
        self.put(Code::StoreRoot { slot, a });
        Ok(a)
    }

    fn combine(&mut self, op: Op, a: Reg, b: Reg) -> Reg {
        let to = self.passing();
        self.put(match op {
            Op::Add => Code::Add { to, a, b },
            Op::Subtract => Code::Subtract { to, a, b },
            Op::Multiply => Code::Multiply { to, a, b },
            Op::Divide => Code::Divide { to, a, b },
            Op::And => Code::And { to, a, b },
            Op::Or => Code::Or { to, a, b },
            Op::Less => Code::Less { to, a, b },
            Op::Greater => Code::Greater { to, a, b },
            Op::Equal => Code::Equal { to, a, b },
            op => Code::Binary { op, to, a, b },
        });
        to
    }

    fn read_slot(&mut self, slot: Reg, layout: usize) -> Reg {
        if layout == self.current {
            return slot;
        }
        let to = self.passing();
        self.put(Code::LoadRoot { to, slot });
        to
    }

    fn declare_type(&mut self, name: &str, fields: &[Field], pos: Pos, scope: usize) -> Read<()> {
        if self.types.contains_key(name) {
            return refuse(format!("'{name}' is already defined"), pos);
        }
        let mark = self.mark();
        for e in fields.iter().filter_map(|f| f.value.as_ref()) {
            self.expr(e, scope)?;
        }
        self.forget(mark);
        let places = fields.iter().map(|f| self.name_place(&f.name)).collect();
        self.types.insert(name.to_string(), self.out.types.len());
        self.out.types.push(TypeInfo { fields: places });
        self.type_fields.push(fields.iter().map(|f| (f.name.clone(), f.value.clone())).collect());
        Ok(())
    }

    fn name_place(&mut self, name: &str) -> usize {
        if let Some(at) = self.out.names.iter().position(|n| n == name) {
            return at;
        }
        self.out.names.push(name.to_string());
        self.out.names.len() - 1
    }

    fn declare_function(&mut self, f: &crate::ast::Function, pos: Pos, scope: usize) -> Read<()> {
        // Methods may share a name across receiver types; the first can also be called as a plain function.
        let overload = f.method && self.methods.contains_key(&f.name);
        if !overload && self.scopes[scope].functions.contains_key(&f.name) {
            return refuse(format!("'{}' is already defined", f.name), pos);
        }
        let tuple = match f.body.last().map(|s| &s.kind) {
            Some(StmtKind::Run(Expr { kind: ExprKind::Tuple(items), .. })) => items.len(),
            _ => 0,
        };
        let mark = self.mark();
        for e in f.params.iter().filter_map(|p| p.fallback.as_ref()) {
            self.expr(e, scope)?;
        }
        self.forget(mark);
        self.layouts.push(Layout::default());
        let layout = self.layouts.len() - 1;
        let user = Rc::new(UserFunction {
            params: f.params.iter().map(|p| p.name.clone()).collect(),
            defaults: f.params.iter().map(|p| p.fallback.clone()).collect(),
            layout,
            tuple,
        });
        if !overload {
            self.scopes[scope].functions.insert(f.name.clone(), user.clone());
        }
        if f.method {
            let Some(kind) = f.params.first().and_then(|p| p.kind.clone()) else {
                return refuse("A method needs a typed first parameter", pos);
            };
            self.methods.entry(f.name.clone()).or_default().push((kind, user));
        }
        let outer = std::mem::replace(&mut self.current, layout);
        let (handles, inputs) = (std::mem::take(&mut self.handle_of), std::mem::take(&mut self.input_of));
        let loops = std::mem::take(&mut self.loops);
        let inner = self.child(scope);
        (self.scopes[inner].in_function, self.scopes[inner].depth) = (true, 0);
        let done = self.function_body(f, pos, inner);
        self.current = outer;
        (self.handle_of, self.input_of, self.loops) = (handles, inputs, loops);
        done
    }

    fn function_body(&mut self, f: &crate::ast::Function, pos: Pos, scope: usize) -> Read<()> {
        for p in &f.params {
            let slot = self.slot(false);
            self.bind_name(scope, &p.name, slot, pos)?;
        }
        let a = self.sequence(&f.body, scope, true)?;
        self.put(Code::Return { a });
        Ok(())
    }

    /// Runs statements in order and gives the value of the last, when it is wanted.
    fn sequence(&mut self, body: &Block, scope: usize, wanted: bool) -> Read<Reg> {
        let mut last = None;
        for (k, s) in body.iter().enumerate() {
            self.unused = matches!(s.kind, StmtKind::Run(_)) && !(wanted && k + 1 == body.len());
            last = self.statement(s, scope)?.or(last);
        }
        Ok(last.unwrap_or_else(|| self.na()))
    }

    fn is_whole(&self, e: &Expr, scope: usize) -> bool {
        match &e.kind {
            ExprKind::Number { whole, .. } => *whole,
            ExprKind::Unary(sign, e) => *sign != Sign::Not && self.is_whole(e, scope),
            ExprKind::Binary(op, a, b) => {
                matches!(op, Op::Add | Op::Subtract | Op::Multiply | Op::Divide | Op::Remainder)
                    && self.is_whole(a, scope)
                    && self.is_whole(b, scope)
            }
            ExprKind::Name(name) => self.variable(name, scope).is_some_and(|b| b.whole),
            _ => false,
        }
    }

    fn expr(&mut self, e: &Expr, scope: usize) -> Read<Reg> {
        let wanted = !std::mem::take(&mut self.unused);
        Ok(match &e.kind {
            ExprKind::Number { value, .. } => self.constant(Value::Number(*value)),
            ExprKind::Text(t) => self.constant(Value::text(t.as_str())),
            ExprKind::Bool(b) => self.constant(Value::Bool(*b)),
            ExprKind::Color(c) => self.constant(Value::Color(Color(*c))),
            ExprKind::Na => self.na(),
            ExprKind::Held(reg) => *reg,
            ExprKind::Name(name) => return self.name(name, e.pos, scope),
            ExprKind::Member(object, name) => return self.member(e, object, name, scope),
            ExprKind::Call(call) => return self.call(call, e.pos, scope),
            ExprKind::Index(object, back) => return self.history(object, back, e.pos, scope),
            ExprKind::Unary(sign, of) => {
                let a = self.expr(of, scope)?;
                if let Some(v) = self.known(a) {
                    let v = unary(*sign, v);
                    return Ok(self.constant(v));
                }
                let to = self.passing();
                self.put(Code::Unary { sign: *sign, to, a });
                to
            }
            ExprKind::Binary(op, a, b) => return self.binary(*op, a, b, scope),
            ExprKind::Ternary(parts) => return self.ternary(parts, scope, None),
            ExprKind::Tuple(items) => {
                let mut regs = Vec::new();
                for (k, item) in items.iter().enumerate() {
                    let reg = self.expr(item, scope)?;
                    regs.push(self.steady(reg, items[k + 1..].iter()));
                }
                let items = self.list(regs);
                let to = self.passing();
                self.put(Code::Tuple { to, items: items as u32 });
                to
            }
            ExprKind::If(condition, then, otherwise) => {
                let skips = self.unless_holds(condition, scope)?;
                let out = wanted.then(|| self.passing());
                self.branch(then, out, scope)?;
                if otherwise.is_none() && out.is_none() {
                    skips.into_iter().for_each(|jump| self.land(jump));
                    return Ok(self.na());
                }
                let done = self.put(Code::Jump(0));
                skips.into_iter().for_each(|jump| self.land(jump));
                match (otherwise, out) {
                    (Some(body), _) => self.branch(body, out, scope)?,
                    (None, Some(to)) => self.blank(to),
                    (None, None) => {}
                }
                self.land(done);
                out.unwrap_or_else(|| self.na())
            }
            ExprKind::For(l) => return self.for_loop(l, e.pos, scope, wanted),
            ExprKind::ForIn(l) => return self.for_in(l, e.pos, scope, wanted),
            ExprKind::While(condition, body) => {
                let inner = self.child(scope);
                let out = self.begin_loop(wanted);
                let start = self.here();
                let ends = self.unless_holds(condition, inner)?;
                self.turn(body, out, inner)?;
                self.emit(Code::Toil, e.pos);
                self.put(Code::Jump(start as u32));
                ends.into_iter().for_each(|jump| self.land(jump));
                self.end_loop();
                out.unwrap_or_else(|| self.na())
            }
            ExprKind::Switch(s) => return self.switch(s, scope, wanted),
        })
    }

    fn branch(&mut self, body: &Block, out: Option<Reg>, scope: usize) -> Read<()> {
        let inner = self.child(scope);
        self.run_into(body, out, inner)
    }

    fn run_into(&mut self, body: &Block, out: Option<Reg>, scope: usize) -> Read<()> {
        let v = self.sequence(body, scope, out.is_some())?;
        if let Some(out) = out {
            self.store(out, v);
        }
        Ok(())
    }

    /// One turn of a loop, up to where `continue` leads.
    fn turn(&mut self, body: &Block, out: Option<Reg>, scope: usize) -> Read<()> {
        self.run_into(body, out, scope)?;
        let jumps = self.loops.last_mut().map(|l| std::mem::take(&mut l.continues)).unwrap_or_default();
        jumps.into_iter().for_each(|jump| self.land(jump));
        Ok(())
    }

    fn blank(&mut self, to: Reg) {
        let a = self.na();
        self.put(Code::Move { to, a });
    }

    fn begin_loop(&mut self, wanted: bool) -> Option<Reg> {
        let out = wanted.then(|| self.passing());
        out.iter().for_each(|out| self.blank(*out));
        self.loops.push(Loop { out, breaks: Vec::new(), continues: Vec::new() });
        out
    }

    /// Whether the right side of an `and` or `or` may be left out when the left settles it. Before v6 both sides always
    /// run, which can only be told where something in it keeps count of its runs.
    fn may_skip(&self, e: &Expr, scope: usize) -> bool {
        let counts = |e: &Expr| match &e.kind {
            ExprKind::Call(call) => !dotted(&call.callee)
                .and_then(|name| if self.function(&name, scope).is_some() { None } else { resolve(&name) })
                .is_some_and(|name| is_foldable(&name)),
            ExprKind::Index(object, _) => !matches!(object.kind, ExprKind::Name(_)),
            ExprKind::Name(_) | ExprKind::Member(..) => {
                let name = dotted(e).unwrap_or_default();
                let known = VALUES.get(&name).or_else(|| VALUES.get(&format!("ta.{name}")));
                matches!(known, Some(Named::Kept(_)))
            }
            ExprKind::If(..) | ExprKind::For(_) | ExprKind::ForIn(_) | ExprKind::While(..) | ExprKind::Switch(_) => {
                true
            }
            _ => false,
        };
        self.version >= 6 || !any(e, counts)
    }

    /// Jumps to be taken when a condition doesn't hold, straight from the comparisons in it.
    fn unless_holds(&mut self, e: &Expr, scope: usize) -> Read<Vec<usize>> {
        self.leave_if(e, false, scope)
    }

    fn leave_if(&mut self, e: &Expr, when: bool, scope: usize) -> Read<Vec<usize>> {
        match &e.kind {
            ExprKind::Unary(Sign::Not, of) => self.leave_if(of, !when, scope),
            ExprKind::Binary(op @ (Op::And | Op::Or), left, right) if self.may_skip(right, scope) => {
                // `and` is settled by a side that is false, `or` by one that is true.
                let settles = *op == Op::Or;
                let mut out = self.leave_if(left, settles, scope)?;
                if when == settles {
                    out.extend(self.leave_if(right, when, scope)?);
                    return Ok(out);
                }
                let leaves = self.leave_if(right, when, scope)?;
                out.into_iter().for_each(|jump| self.land(jump));
                Ok(leaves)
            }
            _ => {
                let a = self.expr(e, scope)?;
                Ok(vec![if when { self.put(Code::When { a, to: 0 }) } else { self.unless(a) }])
            }
        }
    }

    /// Where `break` leads.
    fn end_loop(&mut self) {
        let jumps = self.loops.pop().map(|l| l.breaks).unwrap_or_default();
        jumps.into_iter().for_each(|jump| self.land(jump));
    }

    /// Finds a value that is to go to `to`. One that comes from branches is put there by each of them, which spares it the
    /// way through a place of its own at every branch it is in. Nothing is read after a branch has put its value.
    fn expr_into(&mut self, e: &Expr, scope: usize, to: Reg) -> Read<Reg> {
        match &e.kind {
            ExprKind::Ternary(parts) => self.ternary(parts, scope, Some(to)),
            _ => self.expr(e, scope),
        }
    }

    fn ternary(&mut self, parts: &[Expr; 3], scope: usize, to: Option<Reg>) -> Read<Reg> {
        let mark = self.mark();
        let a = self.expr(&parts[0], scope)?;
        let known = self.known(a).map(Value::is_true);
        self.forget(mark);
        if let Some(chosen) = known {
            // Both are read, so that what is wrong with either is told.
            let mark = self.mark();
            let then = self.expr(&parts[1], scope)?;
            if !chosen {
                self.forget(mark);
            }
            let mark = self.mark();
            let otherwise = self.expr(&parts[2], scope)?;
            if chosen {
                self.forget(mark);
            }
            return Ok(if chosen { then } else { otherwise });
        }
        let skips = self.unless_holds(&parts[0], scope)?;
        let out = to.unwrap_or_else(|| self.passing());
        let v = self.expr_into(&parts[1], scope, out)?;
        self.store(out, v);
        let done = self.put(Code::Jump(0));
        skips.into_iter().for_each(|jump| self.land(jump));
        let v = self.expr_into(&parts[2], scope, out)?;
        self.store(out, v);
        self.land(done);
        Ok(out)
    }

    fn switch(&mut self, s: &Switch, scope: usize, wanted: bool) -> Read<Reg> {
        let subject = match &s.subject {
            Some(e) => Some(self.expr(e, scope)?),
            None => None,
        };
        let out = wanted.then(|| self.passing());
        let mut done = Vec::new();
        for (case, body) in &s.cases {
            let skips = if let Some(subject) = subject {
                let a = self.expr(case, scope)?;
                let a = self.combine(Op::Equal, subject, a);
                vec![self.unless(a)]
            } else {
                self.unless_holds(case, scope)?
            };
            self.branch(body, out, scope)?;
            done.push(self.put(Code::Jump(0)));
            skips.into_iter().for_each(|jump| self.land(jump));
        }
        match (&s.fallback, out) {
            (Some(body), _) => self.branch(body, out, scope)?,
            (None, Some(to)) => self.blank(to),
            (None, None) => {}
        }
        done.into_iter().for_each(|jump| self.land(jump));
        Ok(out.unwrap_or_else(|| self.na()))
    }

    fn for_loop(&mut self, l: &For, pos: Pos, scope: usize, wanted: bool) -> Read<Reg> {
        let mut bounds = vec![self.expr(&l.from, scope)?, self.expr(&l.to, scope)?];
        if let Some(by) = &l.by {
            bounds.push(self.expr(by, scope)?);
        }
        let inner = self.child(scope);
        let slot = self.slot(false);
        self.bind_name(inner, &l.name, slot, pos)?;
        let at = self.places(3);
        let out = self.begin_loop(wanted);
        let bounds = self.list(bounds);
        let nothing = self.emit(Code::ForBegin { at, bounds: bounds as u32, end: 0 }, pos);
        let start = self.here();
        let done = self.put(Code::ForTest { at, slot, end: 0 });
        self.turn(&l.body, out, inner)?;
        self.emit(Code::ForNext { at, back: start as u32 }, pos);
        self.land(nothing);
        self.land(done);
        self.end_loop();
        Ok(out.unwrap_or_else(|| self.na()))
    }

    fn for_in(&mut self, l: &ForIn, pos: Pos, scope: usize, wanted: bool) -> Read<Reg> {
        let a = self.expr(&l.list, scope)?;
        let inner = self.child(scope);
        let mut index = NOWHERE;
        if let Some(name) = &l.index {
            index = self.slot(false);
            self.bind_name(inner, name, index, pos)?;
        }
        let item = self.slot(false);
        self.bind_name(inner, &l.item, item, pos)?;
        let at = self.places(3);
        let out = self.begin_loop(wanted);
        let nothing = self.emit(Code::EachBegin { at, a, end: 0 }, pos);
        let start = self.here();
        let done = self.emit(Code::EachNext { at, index, item, end: 0 }, pos);
        self.turn(&l.body, out, inner)?;
        self.put(Code::Jump(start as u32));
        self.land(nothing);
        self.land(done);
        self.end_loop();
        Ok(out.unwrap_or_else(|| self.na()))
    }

    fn binary(&mut self, op: Op, left: &Expr, right: &Expr, scope: usize) -> Read<Reg> {
        let whole = op == Op::Divide && self.version < 6 && self.is_whole(left, scope) && self.is_whole(right, scope);
        let a = self.expr(left, scope)?;
        let a = self.steady(a, [right].into_iter());
        let mark = self.mark();
        // v6 made `and` and `or` lazy; before that both sides always run, which matters for calls like ta.* that keep count.
        if matches!(op, Op::And | Op::Or) && self.version >= 6 && self.known(a).is_none() {
            let to = self.passing();
            self.put(Code::Truth { to, a });
            let skip =
                self.put(if op == Op::And { Code::Unless { a: to, to: 0 } } else { Code::When { a: to, to: 0 } });
            let b = self.expr(right, scope)?;
            self.put(Code::Truth { to, a: b });
            self.land(skip);
            return Ok(to);
        }
        let b = self.expr(right, scope)?;
        if let (Some(x), Some(y)) = (self.known(a), self.known(b)) {
            let v = if whole { Value::Number((x.number() / y.number()).trunc()) } else { binary(op, x, y) };
            return Ok(self.constant(v));
        }
        if self.version >= 6 {
            // With a constant on the left it is known by now whether the right side runs.
            let settled = self.known(a).map(Value::is_true).filter(|v| *v == (op == Op::Or));
            if let Some(v) = settled.filter(|_| matches!(op, Op::And | Op::Or)) {
                self.forget(mark);
                return Ok(self.constant(Value::Bool(v)));
            }
        }
        if whole {
            let to = self.passing();
            self.put(Code::DivideWhole { to, a, b });
            return Ok(to);
        }
        Ok(self.combine(op, a, b))
    }

    fn name(&mut self, name: &str, pos: Pos, scope: usize) -> Read<Reg> {
        match self.lookup(name, scope).cloned() {
            Some(Binding::Slot(Slot { value: Some(v), .. })) => return Ok(self.constant(v)),
            Some(Binding::Slot(b)) => {
                let reg = self.read_slot(b.slot, b.layout);
                return Ok(reg);
            }
            Some(Binding::Handle(handle)) => return Ok(self.shown(handle)),
            None => {}
        }
        if let Some(reg) = self.builtin_value(name) {
            return Ok(reg);
        }
        if let Some(now) = v3_name(name).filter(|_| self.version < 4) {
            let (space, field) = now.split_once('.').unwrap_or(("", &now));
            let object = Expr { pos, kind: ExprKind::Name(space.to_string()) };
            let member = Expr { pos, kind: ExprKind::Member(Box::new(object), field.to_string()) };
            return self.expr(&member, scope);
        }
        refuse(format!("Undeclared identifier '{name}'"), pos)
    }

    /// A plot as a value: nothing, but it can be named and filled to.
    fn shown(&mut self, handle: usize) -> Reg {
        let to = self.passing();
        let na = self.na();
        self.put(Code::Move { to, a: na });
        self.handle_of.insert(to, handle);
        to
    }

    fn builtin_value(&mut self, name: &str) -> Option<Reg> {
        if let Some(v) = constant(name) {
            return Some(self.constant(v));
        }
        if let Some(source) = Source::named(name) {
            let to = self.passing();
            self.put(Code::Source { to, source });
            return Some(to);
        }
        let full =
            if name.contains('.') || VALUES.contains_key(name) { name.to_string() } else { format!("ta.{name}") };
        let named = *VALUES.get(&full)?;
        let place = *self.named_places.entry(full).or_insert_with(|| {
            self.out.named.push(named);
            self.out.named.len() - 1
        });
        let site = if matches!(named, Named::Kept(_)) { self.site() } else { 0 };
        let to = self.passing();
        self.put(Code::Named { to, named: place as u32, site: site as u32 });
        Some(to)
    }

    fn field(&mut self, a: Reg, name: &str) -> Reg {
        let (to, name) = (self.passing(), self.name_place(name));
        self.put(Code::Field { to, a, name: name as u32 });
        to
    }

    fn member(&mut self, e: &Expr, object: &Expr, field: &str, scope: usize) -> Read<Reg> {
        let Some(name) = dotted(e) else {
            let a = self.expr(object, scope)?;
            return Ok(self.field(a, field));
        };
        let space = name.split('.').next().unwrap_or("").to_string();
        if self.lookup(&space, scope).is_some() {
            let mut reg = self.name(&space, e.pos, scope)?;
            for field in name.split('.').skip(1) {
                reg = self.field(reg, field);
            }
            return Ok(reg);
        }
        if let Some(members) = self.enums.get(&space) {
            let member = &name[space.len() + 1..];
            let Some(title) = members.iter().find(|m| m.0 == member).map(|m| Value::text(m.1.as_str())) else {
                return refuse(format!("'{name}' isn’t a member of {space}"), e.pos);
            };
            return Ok(self.constant(title));
        }
        if space == "request" {
            return refuse(format!("{name} requests other symbols or timeframes, which isn’t supported"), e.pos);
        }
        if let Some(reg) = self.builtin_value(&name) {
            return Ok(reg);
        }
        let is_drawing = DRAWINGS.contains(&space.as_str());
        if is_drawing && name.ends_with(".all") {
            let list = match space.as_str() {
                "line" => LINES,
                "label" => LABELS,
                "box" => BOXES,
                _ => usize::MAX,
            };
            let to = self.passing();
            self.put(Code::Drawings { to, list: list as u32 });
            return Ok(to);
        }
        if is_drawing || space == "input" || STYLE_SPACES.contains(&space.as_str()) {
            return Ok(self.constant(Value::text(name)));
        }
        if space == "color" {
            return refuse(format!("Unknown colour '{name}'"), e.pos);
        }
        refuse(format!("Unknown built-in '{name}'"), e.pos)
    }

    fn history(&mut self, target: &Expr, index: &Expr, pos: Pos, scope: usize) -> Read<Reg> {
        let back = self.expr(index, scope)?;
        let fixed = self.known(back).map(|v| v.number().trunc());
        if let Some(back) = fixed {
            if back.is_nan() || back < 0.0 {
                return refuse("The history offset in x[n] must be a non-negative integer", index.pos);
            }
            if back > MAX_HISTORY as f64 {
                return refuse(format!("History offsets are limited to {MAX_HISTORY} bars"), index.pos);
            }
        }
        let depth = fixed.map_or(MAX_HISTORY, |back| back as usize);
        if let ExprKind::Name(name) = &target.kind
            && let Some((slot, layout)) = self.variable(name, scope).map(|b| (b.slot, b.layout))
        {
            let held = &mut self.layouts[layout].done.depths[slot as usize];
            *held = depth.max(*held);
            let to = self.passing();
            self.put(if layout == self.current {
                Code::Past { to, slot, back }
            } else {
                Code::PastRoot { to, slot, back }
            });
            return Ok(to);
        }
        // `b.h[1]` is a field of the object the variable held on that bar, whether or not this line ran then.
        let mut root = target;
        while let ExprKind::Member(object, _) = &root.kind {
            root = object;
        }
        if let ExprKind::Name(name) = &root.kind
            && !std::ptr::eq(root, target)
            && self.variable(name, scope).is_some()
        {
            let kind = ExprKind::Index(Box::new(root.clone()), Box::new(index.clone()));
            return self.expr(&with_root(target, &Expr { pos, kind }), scope);
        }
        let is_free = |name: &str| self.lookup(name, scope).is_none();
        let source = match &target.kind {
            ExprKind::Name(name) if is_free(name) => Source::named(name),
            _ => None,
        };
        if let Some(source) = source {
            let held = &mut self.out.histories[source as usize];
            *held = depth.max(*held);
            let to = self.passing();
            self.put(Code::PastSource { to, source, back });
            return Ok(to);
        }
        let a = self.expr(target, scope)?;
        let slot = self.slot(false);
        self.layout().done.depths[slot as usize] = depth;
        self.put(Code::Move { to: slot, a });
        if fixed == Some(0.0) {
            return Ok(a);
        }
        let to = self.passing();
        self.put(Code::Past { to, slot, back });
        Ok(to)
    }

    fn call(&mut self, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        let Some(name) = dotted(&call.callee) else {
            if let ExprKind::Member(object, method) = &call.callee.kind {
                return self.method(object, method, call, pos, scope);
            }
            return refuse("Only named functions can be called", pos);
        };
        if let Some((head, _)) = name.split_once('.') {
            let bound = self.lookup(head, scope).is_some();
            // A built-in namespace wins over a variable of the same name: `timeframe.in_seconds()` inside a function whose
            // parameter is called timeframe still means the built-in.
            if let ExprKind::Member(object, method) = &call.callee.kind
                && bound
                && !FUNCTIONS.contains_key(&name)
            {
                return self.method(object, method, call, pos, scope);
            }
            if let Some(kind) = self.types.get(head).copied().filter(|_| !bound) {
                return match (&name[head.len() + 1..], call.args.first()) {
                    ("new", _) => self.new_object(kind, head, call, pos, scope),
                    ("copy", Some(object)) => {
                        let rest = Call { args: call.args[1..].to_vec(), ..call.clone() };
                        self.method(object, "copy", &rest, pos, scope)
                    }
                    ("copy", None) => refuse(format!("{name}() needs an object"), pos),
                    _ => refuse(format!("Unknown function '{name}'"), pos),
                };
            }
        } else if let Some(user) = self.function(&name, scope) {
            return self.user_call(&user, &name, call, pos, scope);
        }
        if let Some(form) = point_form(&name).filter(|_| call.args.first().is_some_and(|e| self.is_point(e, scope))) {
            return self.builtin_call(form, call, pos, scope);
        }
        if let Some(reg) = self.special(&name, call, pos, scope)? {
            return Ok(reg);
        }
        if let Some(known) = resolve(&name) {
            return self.builtin_call(&known, call, pos, scope);
        }
        if let ExprKind::Member(object, method) = &call.callee.kind
            && dotted(object).is_some_and(|o| o.ends_with(".all"))
        {
            return self.method(object, method, call, pos, scope);
        }
        let declared = self.lookup(&name, scope).is_some();
        refuse(if declared { format!("'{name}' is not a function") } else { format!("Unknown function '{name}'") }, pos)
    }

    fn is_point(&self, e: &Expr, scope: usize) -> bool {
        match &e.kind {
            ExprKind::Call(call) => dotted(&call.callee).is_some_and(|n| n.starts_with("chart.point.")),
            ExprKind::Name(name) => {
                self.variable(name, scope).and_then(|b| b.expr.clone()).is_some_and(|e| self.is_point(&e, scope))
            }
            _ => false,
        }
    }

    fn new_object(&mut self, kind: usize, name: &str, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        let fields = self.type_fields[kind].clone();
        let params: Vec<&str> = fields.iter().map(|f| f.0.as_str()).collect();
        let args = self.arrange(&format!("{name}.new"), &params, call, pos, false)?;
        let mut regs = self.compile_args(&args, scope)?;
        for (reg, (_, default)) in regs.iter_mut().zip(&fields) {
            if reg.is_none() {
                *reg = match default {
                    Some(e) => Some(self.expr(e, 0)?),
                    None => Some(self.na()),
                };
            }
        }
        let fields = self.list(regs.into_iter().flatten().collect());
        let to = self.passing();
        self.emit(Code::New { to, kind: kind as u32, fields: fields as u32 }, pos);
        Ok(to)
    }

    fn kind_named(&self, name: &str) -> Kind {
        match name {
            "array" => Kind::Array,
            "map" => Kind::Map,
            "matrix" => Kind::Matrix,
            "line" => Kind::Line,
            "label" => Kind::Label,
            "box" => Kind::Box,
            "table" => Kind::Table,
            "str" | "string" => Kind::Text,
            "bool" => Kind::Bool,
            "color" => Kind::Color,
            "int" | "float" => Kind::Number,
            name => self.types.get(name).map_or(Kind::Unknown, |k| Kind::Record(*k)),
        }
    }

    fn method(&mut self, object: &Expr, method: &str, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        let spaces: Vec<&str> =
            METHOD_SPACES.into_iter().filter(|s| FUNCTIONS.contains_key(&format!("{s}.{method}"))).collect();
        let own = self.methods.get(method).cloned().unwrap_or_default();
        if spaces.is_empty() && own.is_empty() && method != "copy" {
            return refuse(format!("Unknown method '.{method}()'"), pos);
        }
        let receiver = self.expr(object, scope)?;
        let receiver = self.steady(receiver, call.args.iter().chain(call.named.iter().map(|n| &n.value)));
        let held = Expr { pos, kind: ExprKind::Held(receiver) };
        let call = Call { args: [held].into_iter().chain(call.args.iter().cloned()).collect(), ..call.clone() };
        let out = self.passing();
        let only = own.len() + spaces.len() == 1 && method != "copy";
        let is_told_apart = !only && own.len() + spaces.len() > 0;
        let nothing = (!is_told_apart).then(|| {
            let na = self.na();
            self.put(Code::Move { to: out, a: na });
            self.put(Code::WhenNa { a: receiver, to: 0 })
        });
        let mut receive = None;
        let mut done = Vec::new();
        let mut first = None;
        let mut mismatch = None;
        let mut taken = Vec::new();
        for (kind, user) in own.iter().map(|(k, u)| (k.as_str(), Some(u))).chain(spaces.iter().map(|s| (*s, None))) {
            let wanted = self.kind_named(kind);
            if user.is_none() && taken.contains(&wanted) {
                continue;
            }
            let mark = self.mark();
            let skip = (!only).then(|| {
                self.out.kinds.push(wanted.clone());
                let kind = self.out.kinds.len() as u32 - 1;
                self.put(if receive.is_none() {
                    Code::Receive { a: receiver, kind, to: 0, out, end: 0 }
                } else {
                    Code::UnlessKind { a: receiver, kind, to: 0 }
                })
            });
            let body = self.here();
            let v = match user {
                Some(user) => self.user_call(user, method, &call, pos, scope)?,
                None => match self.builtin_call(&format!("{kind}.{method}"), &call, pos, scope) {
                    Ok(v) => v,
                    Err(problem) => {
                        self.forget(mark);
                        mismatch.get_or_insert(problem);
                        continue;
                    }
                },
            };
            self.store(out, v);
            done.push(self.put(Code::Jump(0)));
            skip.into_iter().for_each(|jump| self.land(jump));
            receive = receive.or(skip);
            first.get_or_insert(body);
            taken.push(wanted);
        }
        if let (None, Some(problem)) = (first, mismatch) {
            return Err(problem);
        }
        if method == "copy" {
            self.put(Code::CopyRecord { to: out, a: receiver });
            let other = self.put(Code::WhenNa { a: out, to: 0 });
            done.push(self.put(Code::Jump(0)));
            self.land(other);
        }
        match first {
            Some(body) if !only => {
                self.put(Code::Jump(body as u32));
            }
            Some(_) => {}
            None => {
                let text = self.constant(Value::text(format!("No method '.{method}()' for this value")));
                self.emit(Code::Fail { text }, pos);
            }
        }
        done.into_iter().chain(nothing).for_each(|jump| self.land(jump));
        let here = self.here() as u32;
        if let Some(Code::Receive { end, .. }) = receive.map(|k| &mut self.layout().done.code[k]) {
            *end = here;
        }
        Ok(out)
    }

    /// Puts the arguments in the order of the parameters.
    fn arrange(&mut self, name: &str, params: &[&str], call: &Call, pos: Pos, variadic: bool) -> Read<Args> {
        if !variadic && call.args.len() > params.len() {
            return refuse(format!("{name}() takes at most {} arguments", params.len()), pos);
        }
        let mut exprs: Vec<Option<Expr>> = call.args.iter().cloned().map(Some).collect();
        exprs.resize(exprs.len().max(params.len()), None);
        for n in &call.named {
            let Some(k) = params.iter().position(|p| *p == n.name) else {
                self.warn(format!("Argument '{}' of {name}() is ignored", n.name), n.pos);
                continue;
            };
            if exprs[k].is_some() {
                return refuse(format!("Argument '{}' of {name}() is given twice", n.name), n.pos);
            }
            exprs[k] = Some(n.value.clone());
        }
        Ok(Args { exprs })
    }

    fn compile_args(&mut self, args: &Args, scope: usize) -> Read<Vec<Option<Reg>>> {
        let mut regs = Vec::new();
        for (k, e) in args.exprs.iter().enumerate() {
            regs.push(match e {
                Some(e) => {
                    let reg = self.expr(e, scope)?;
                    Some(self.steady(reg, args.exprs[k + 1..].iter().flatten()))
                }
                None => None,
            });
        }
        Ok(regs)
    }

    fn bind(
        &mut self,
        name: &str,
        params: &[&str],
        call: &Call,
        pos: Pos,
        scope: usize,
    ) -> Read<(Args, Vec<Option<Reg>>)> {
        let args = self.arrange(name, params, call, pos, false)?;
        let regs = self.compile_args(&args, scope)?;
        Ok((args, regs))
    }

    fn user_call(&mut self, f: &UserFunction, name: &str, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        let params: Vec<&str> = f.params.iter().map(String::as_str).collect();
        let (_, regs) = self.bind(name, &params, call, pos, scope)?;
        let mut args = Vec::new();
        for (k, reg) in regs.into_iter().enumerate() {
            args.push(match (reg, &f.defaults[k]) {
                (Some(reg), _) => reg,
                (None, Some(e)) => self.expr(e, 0)?,
                (None, None) => return refuse(format!("Missing argument '{}' for {name}()", f.params[k]), pos),
            });
        }
        let (args, site, to) = (self.list(args), self.site(), self.passing());
        self.emit(Code::Call { to, function: f.layout as u32, args: args as u32, site: site as u32 }, pos);
        Ok(to)
    }

    fn builtin_call(&mut self, name: &str, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        let Some(b) = FUNCTIONS.get(name).copied() else {
            return refuse(format!("Unknown function '{name}'"), pos);
        };
        let args = self.arrange(name, b.params, call, pos, b.variadic)?;
        let mark = self.mark();
        let regs = self.compile_args(&args, scope)?;
        if !fits(&b, call) {
            let missing = regs.iter().position(Option::is_none).and_then(|k| b.params.get(k)).unwrap_or(&b.params[0]);
            return refuse(format!("Missing argument '{missing}' for {name}()"), pos);
        }
        let given = regs.iter().flatten().count();
        let folds = is_foldable(name) || (name == "timestamp" && given == 1);
        let known: Option<Vec<Value>> = regs
            .iter()
            .enumerate()
            .map(|(k, reg)| reg.map_or(Some(b.default(k)), |reg| self.known(reg).cloned()))
            .collect();
        if let (true, Some(known), Does::Plain(does)) = (folds, known, b.does) {
            self.forget(mark);
            return match does(&known, &mut self.rt) {
                Ok(v) => Ok(self.constant(v)),
                Err(e) => refuse(e.message, pos),
            };
        }
        let regs = regs.into_iter().enumerate();
        let other = |k: usize| if name == "nz" { Value::Number(0.0) } else { b.default(k) };
        let regs: Vec<Reg> = regs.map(|(k, reg)| reg.unwrap_or_else(|| self.constant(other(k)))).collect();
        if given == regs.len() || name == "nz" {
            let to = self.passing();
            if let Some(op) = shortcut(name, to, &regs) {
                self.emit(op, pos);
                return Ok(to);
            }
        }
        let builtin = *self.builtin_places.entry(name.to_string()).or_insert_with(|| {
            self.out.builtins.push(b);
            self.out.builtins.len() - 1
        });
        let site = if matches!(b.does, Does::Kept(_)) { self.site() } else { 0 };
        let (args, to) = (self.list(regs), self.passing());
        self.emit(Code::Builtin { to, builtin: builtin as u32, args: args as u32, site: site as u32 }, pos);
        Ok(to)
    }

    fn known_arg(&self, regs: &[Option<Reg>], k: usize) -> Option<&Value> {
        regs.get(k).copied().flatten().and_then(|reg| self.known(reg))
    }

    fn known_text(&self, regs: &[Option<Reg>], k: usize) -> Option<String> {
        self.known_arg(regs, k).and_then(Value::as_text).map(str::to_string)
    }

    fn known_number(&self, regs: &[Option<Reg>], k: usize) -> Option<f64> {
        if let Some(Value::Number(v)) = self.known_arg(regs, k) { Some(*v).filter(|v| !v.is_nan()) } else { None }
    }

    fn is_hidden(&self, regs: &[Option<Reg>], k: usize) -> bool {
        let known = self.known_arg(regs, k).and_then(Value::as_text);
        matches!(known, Some("display.none" | "display.data_window" | "display.status_line" | "display.price_scale"))
    }

    /// The colour an expression most likely gives, for the legend before anything has run.
    fn color_hint(&mut self, e: Option<&Expr>, scope: usize) -> Option<Color> {
        let e = e?;
        match &e.kind {
            ExprKind::Color(c) => Some(Color(*c)),
            ExprKind::Member(..) => constant(&dotted(e)?).and_then(|v| v.as_color()),
            ExprKind::Ternary(parts) => {
                self.color_hint(Some(&parts[1]), scope).or_else(|| self.color_hint(Some(&parts[2]), scope))
            }
            ExprKind::Call(call) => {
                if dotted(&call.callee).is_some_and(|n| n.starts_with("color.")) {
                    let mark = self.mark();
                    let reg = self.expr(e, scope).ok()?;
                    let known = self.known(reg).and_then(Value::as_color);
                    self.forget(mark);
                    if known.is_some() {
                        return known;
                    }
                }
                call.args.iter().find_map(|a| self.color_hint(Some(a), scope))
            }
            ExprKind::Name(name) => {
                let b = self.variable(name, scope)?.clone();
                b.value.and_then(|v| v.as_color()).or_else(|| self.color_hint(b.expr.as_deref(), scope))
            }
            _ => None,
        }
    }

    fn nothing(&mut self) -> Read<Option<Reg>> {
        Ok(Some(self.na()))
    }

    fn special(&mut self, name: &str, call: &Call, pos: Pos, scope: usize) -> Read<Option<Reg>> {
        let space = name.split_once('.').map_or("", |(space, _)| space);
        if !SPECIAL.contains(name) {
            match space {
                "input" => return self.input(name, call, pos, scope).map(Some),
                "request" | "ticker" => {
                    let message = "isn’t supported; request.security() and request.security_lower_tf() are";
                    return refuse(format!("{name}() {message}"), pos);
                }
                "polyline" | "linefill" | "chart" if !FUNCTIONS.contains_key(name) => {
                    self.warn(format!("{space}.* isn’t drawn yet; those calls are ignored"), pos);
                    return self.nothing();
                }
                "log" => return self.nothing(),
                _ => return Ok(None),
            }
        }
        match name {
            "indicator" | "study" | "strategy" | "library" => self.declaration(name, call, pos, scope),
            "security" | "request.security" => self.security(call, pos, scope).map(Some),
            "request.security_lower_tf" => self.lower_security(call, pos, scope).map(Some),
            "heikinashi" | "ticker.heikinashi" => {
                let (_, regs) = self.bind(name, &["symbol"], call, pos, scope)?;
                let Some(symbol) = regs[0] else {
                    return refuse(format!("Missing argument 'symbol' for {name}()"), pos);
                };
                let prefix = self.constant(Value::text(crate::machine::HEIKIN_ASHI));
                Ok(Some(self.combine(Op::Add, prefix, symbol)))
            }
            "ticker.standard" => {
                let (args, _) = self.bind(name, &["symbol"], call, pos, scope)?;
                let Some(symbol) = &args.exprs[0] else {
                    return Ok(Some(self.constant(Value::text(""))));
                };
                let at = |kind| Expr { pos, kind };
                let texts = [crate::machine::HEIKIN_ASHI, ""].map(|t| at(ExprKind::Text(t.to_string())));
                let args = [symbol.clone()].into_iter().chain(texts).collect();
                let callee = at(ExprKind::Name(String::new()));
                let call = Call { callee, args, named: Vec::new(), type_args: Vec::new() };
                self.builtin_call("str.replace", &call, pos, scope).map(Some)
            }
            "plot" => self.plot(call, pos, scope).map(Some),
            "plotshape" | "plotchar" => self.plot_shape(name, call, pos, scope).map(Some),
            "plotarrow" => self.plot_arrow(call, pos, scope).map(Some),
            "hline" => self.level(call, pos, scope).map(Some),
            "fill" => self.fill(call, pos, scope).map(Some),
            "alertcondition" => self.alert_condition(call, pos, scope).map(Some),
            "barcolor" | "bgcolor" => self.paint(name, call, pos, scope).map(Some),
            "plotcandle" | "plotbar" => {
                self.warn(format!("{name}() isn’t drawn yet; it is ignored"), pos);
                self.nothing()
            }
            "alert" => {
                self.warn("alert() is ignored; use alertcondition() to define alerts", pos);
                self.nothing()
            }
            "iff" => match call.args.as_slice() {
                [a, b, c] => self.ternary(&[a.clone(), b.clone(), c.clone()], scope, None).map(Some),
                _ => refuse("iff() takes 3 arguments", pos),
            },
            "input" => self.input(name, call, pos, scope).map(Some),
            _ => self.nothing(),
        }
    }

    fn declaration(&mut self, name: &str, call: &Call, pos: Pos, scope: usize) -> Read<Option<Reg>> {
        self.global_only(name, scope, pos)?;
        if self.declared {
            return refuse("The script declares itself more than once", pos);
        }
        self.declared = true;
        let params = match name {
            "library" => LIBRARY_PARAMS,
            "study" => STUDY_PARAMS,
            "strategy" => STRATEGY_PARAMS,
            _ => INDICATOR_PARAMS,
        };
        let (_, regs) = self.bind(name, params, call, pos, scope)?;
        let Some(title) = self.known_text(&regs, 0) else {
            return refuse(format!("{name}() needs a constant title"), pos);
        };
        self.out.title = title;
        if name == "library" {
            self.out.library = true;
            return self.nothing();
        }
        let at = |key: &str| params.iter().position(|p| *p == key).unwrap_or(usize::MAX);
        self.out.short_title = self.known_text(&regs, 1).filter(|t| !t.is_empty());
        self.out.overlay = matches!(self.known_arg(&regs, 2), Some(Value::Bool(true)));
        if self.out.overlay {
            self.out.price_scale = match self.known_text(&regs, at("scale")).as_deref() {
                Some("scale.left") => PriceScale::Left,
                Some("scale.none") => PriceScale::None,
                _ => PriceScale::Right,
            };
        }
        let timeframe = at(if name == "study" { "resolution" } else { "timeframe" });
        if self.known_text(&regs, timeframe).is_some_and(|t| !t.is_empty()) {
            return refuse("Running on another timeframe isn’t supported", pos);
        }
        for (k, key) in ["max_lines_count", "max_labels_count", "max_boxes_count"].into_iter().enumerate() {
            if let Some(limit) = self.known_number(&regs, at(key)) {
                self.out.drawing_limits[k] = limit.trunc().clamp(1.0, 500.0) as usize;
            }
        }
        if name == "strategy" {
            self.out.strategy = Some(self.strategy(&regs, &at));
        }
        self.nothing()
    }

    fn strategy(&self, regs: &[Option<Reg>], at: &dyn Fn(&str) -> usize) -> Config {
        let base = Config::default();
        let number =
            |key: &str, other: f64| self.known_number(regs, at(key)).filter(|v| v.is_finite()).unwrap_or(other);
        let is_on = |key: &str| matches!(self.known_arg(regs, at(key)), Some(Value::Bool(true)));
        Config {
            initial_capital: number("initial_capital", base.initial_capital),
            quantity: match self.known_text(regs, at("default_qty_type")).as_deref() {
                Some("percent_of_equity") => Quantity::PercentOfEquity,
                Some("cash") => Quantity::Cash,
                _ => Quantity::Fixed,
            },
            quantity_value: number("default_qty_value", base.quantity_value),
            pyramiding: number("pyramiding", base.pyramiding),
            commission: match self.known_text(regs, at("commission_type")).as_deref() {
                Some("cash_per_contract") => Commission::PerContract,
                Some("cash_per_order") => Commission::PerOrder,
                _ => Commission::Percent,
            },
            commission_value: number("commission_value", base.commission_value),
            slippage: number("slippage", base.slippage),
            process_on_close: is_on("process_orders_on_close"),
            magnify: is_on("use_bar_magnifier"),
            risk_free_rate: number("risk_free_rate", base.risk_free_rate),
        }
    }

    fn next_title(&self, base: &str) -> String {
        let used = |title: &str| self.out.series.iter().any(|s| s.label == title);
        if !used(base) {
            return base.to_string();
        }
        (2..).map(|k| format!("{base} {k}")).find(|title| !used(title)).unwrap_or_default()
    }

    /// Adds a line that is never drawn itself.
    fn hidden_series(&mut self, title: &str, color: Color) -> usize {
        let line = Line::new(self.next_title(title), color).hidden(true);
        self.out.series.push(line);
        self.out.series.len() - 1
    }

    fn transparency(&mut self, value: Option<f64>) -> Reg {
        self.constant(value.map_or(Value::Na, Value::Number))
    }

    fn plot(&mut self, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        self.global_only("plot", scope, pos)?;
        let (args, regs) = self.bind("plot", PLOT_PARAMS, call, pos, scope)?;
        let Some(a) = regs[0] else {
            return refuse("Missing argument 'series' for plot()", pos);
        };
        let index = self.out.series.len();
        let title = self.known_text(&regs, 1).filter(|t| !t.is_empty()).unwrap_or_else(|| "Plot".to_string());
        let mut line = Line::new(self.next_title(&title), DEFAULT_COLOR);
        if let Some(style) = self.known_text(&regs, 4) {
            match series_shape(&style) {
                Some((shape, stepped)) => (line.shape, line.stepped) = (shape, stepped),
                None => self.warn(format!("{style} is drawn as a line"), pos),
            }
        }
        line.base = self.known_number(&regs, 6).filter(|b| *b != 0.0);
        match (self.known_number(&regs, 7), regs[7]) {
            (Some(offset), _) => line.offset = offset.trunc() as i32,
            (None, Some(offset)) if self.known(offset).is_none() => {
                // Kept where nothing else writes, to be read after a run.
                let slot = self.slot(false);
                self.put(Code::Move { to: slot, a: offset });
                self.out.offsets.push((index, slot));
            }
            _ => {}
        }
        line.hidden = self.is_hidden(&regs, 11);
        // A zero-width plot draws nothing but still anchors fills, a common way to shade against a hidden level.
        match self.known_number(&regs, 3) {
            Some(0.0) => line.hidden = true,
            Some(width) if width > 1.0 => line.width = Some(width),
            _ => {}
        }
        let transp = self.known_number(&regs, 16);
        let tint = |c: Color| transp.map_or(c, |t| with_transparency(c, t));
        let known = regs[2].map_or(Some(Some(DEFAULT_COLOR)), |reg| self.known(reg).map(Value::as_color));
        if let Some(known) = known {
            match known {
                Some(c) => line.color = tint(c),
                None => line.hidden = true,
            }
            self.out.series.push(line);
            self.put(Code::Show { series: index as u32, a });
        } else {
            line.color = tint(self.color_hint(args.exprs[2].as_ref(), scope).unwrap_or(DEFAULT_COLOR));
            self.out.series.push(line);
            self.out.dynamic_colors = true;
            let (color, transparency) = (regs[2].unwrap_or(a), self.transparency(transp));
            self.put(Code::ShowColored { series: index as u32, a, color, transparency });
        }
        let source = args.exprs[0].as_ref().and_then(|e| match &e.kind {
            ExprKind::Name(name) => Some(name.clone()),
            _ => None,
        });
        self.handles.push((Handle::Plot { series: index }, source));
        Ok(self.shown(self.handles.len() - 1))
    }

    /// Lists a shape as something a person can hide. False when they have.
    fn shape(&mut self, title: Option<String>, other: &str) -> bool {
        let label = title.filter(|t| !t.is_empty()).unwrap_or_else(|| other.to_string());
        let key = Some(input_key(&label)).filter(|k| !k.is_empty()).unwrap_or_else(|| "shape".to_string());
        let key = unique_key(&mut self.shape_names, format!("_s_{}", key.chars().take(18).collect::<String>()));
        let shown = !self.given.is_some_and(|g| g.hidden.contains(&key));
        self.out.shapes.push(ShapeSpec { key, label });
        shown
    }

    fn plot_shape(&mut self, name: &str, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        self.global_only(name, scope, pos)?;
        let is_shape = name == "plotshape";
        let mark = self.mark();
        let params = if is_shape { SHAPE_PARAMS } else { CHAR_PARAMS };
        let args = self.arrange(name, params, call, pos, false)?;
        let mut regs = self.compile_args(&args, scope)?;
        if regs[0].is_none() {
            return refuse(format!("Missing argument 'series' for {name}()"), pos);
        }
        let title = self.known_text(&regs, 1);
        if self.is_hidden(&regs, 11) || !self.shape(title, if is_shape { "Shapes" } else { "Chars" }) {
            self.forget(mark);
            return Ok(self.na());
        }
        let style = self.known_text(&regs, 2);
        let shape = if is_shape { style.clone().unwrap_or_else(|| "shape.xcross".into()) } else { String::new() };
        let location = self.known_text(&regs, 3).unwrap_or_else(|| "location.abovebar".to_string());
        let transp = self.known_number(&regs, 15);
        let absolute = location == "location.absolute";
        let below = matches!(location.as_str(), "location.belowbar" | "location.bottom");
        let mark_shape = Shape {
            absolute,
            below,
            up: matches!(shape.as_str(), "shape.triangleup" | "shape.arrowup" | "shape.labelup"),
            dot: absolute && shape == "shape.circle",
            away: !absolute && shape == if below { "shape.triangledown" } else { "shape.triangleup" },
        };
        // What it looks like is worked out only on the bars it marks.
        self.forget(mark);
        let series = match &args.exprs[0] {
            Some(e) => self.expr(e, scope)?,
            None => self.na(),
        };
        let skip =
            self.put(if absolute { Code::WhenNa { a: series, to: 0 } } else { Code::Unless { a: series, to: 0 } });
        for k in [4, 5, 6] {
            regs[k] = match &args.exprs[k] {
                Some(e) => Some(self.expr(e, scope)?),
                None => None,
            };
        }
        let color = regs[4].unwrap_or_else(|| self.constant(Value::Color(DEFAULT_COLOR)));
        let text = regs[6].unwrap_or_else(|| {
            let char = if is_shape { Value::Na } else { Value::text(style.unwrap_or_else(|| "★".to_string())) };
            self.constant(char)
        });
        let offset = regs[5].unwrap_or_else(|| self.na());
        let transparency = self.transparency(transp.filter(|_| regs[4].is_some()));
        let look = self.list(vec![color, text, offset, transparency]);
        self.out.marks.push(mark_shape);
        self.put(Code::Mark { shape: (self.out.marks.len() - 1) as u32, a: series, look: look as u32 });
        self.land(skip);
        Ok(self.na())
    }

    fn plot_arrow(&mut self, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        self.global_only("plotarrow", scope, pos)?;
        let mark = self.mark();
        let (_, regs) = self.bind("plotarrow", ARROW_PARAMS, call, pos, scope)?;
        let Some(a) = regs[0] else {
            return refuse("Missing argument 'series' for plotarrow()", pos);
        };
        let title = self.known_text(&regs, 1);
        if self.is_hidden(&regs, 9) || !self.shape(title, "Arrows") {
            self.forget(mark);
            return Ok(self.na());
        }
        let known = |name: &str| constant(name).unwrap_or_default();
        let up = regs[2].unwrap_or_else(|| self.constant(known("color.green")));
        let down = regs[3].unwrap_or_else(|| self.constant(known("color.red")));
        let offset = regs[4].unwrap_or_else(|| self.na());
        let transp = self.known_number(&regs, 13);
        let transparency = self.transparency(transp);
        let look = self.list(vec![up, down, offset, transparency]);
        self.put(Code::Arrow { a, look: look as u32 });
        Ok(self.na())
    }

    fn level(&mut self, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        self.global_only("hline", scope, pos)?;
        let (_, regs) = self.bind("hline", HLINE_PARAMS, call, pos, scope)?;
        let Some(a) = regs[0] else {
            return refuse("Missing argument 'price' for hline()", pos);
        };
        let hidden = self.is_hidden(&regs, 6);
        if let Some(price) = self.known(a).map(Value::number) {
            if !hidden && !price.is_nan() {
                self.out.levels.push(price);
            }
            self.handles.push((Handle::Level { price, series: None }, None));
            return Ok(self.shown(self.handles.len() - 1));
        }
        let title = self.known_text(&regs, 1).unwrap_or_else(|| "Level".to_string());
        let color = self.known_arg(&regs, 2).and_then(Value::as_color).unwrap_or(GRAY);
        let index = self.hidden_series(&title, color);
        self.out.series[index].hidden = hidden;
        self.put(Code::Show { series: index as u32, a });
        self.handles.push((Handle::Level { price: f64::NAN, series: Some(index) }, None));
        Ok(self.shown(self.handles.len() - 1))
    }

    fn series_of(&mut self, handle: usize) -> usize {
        match self.handles[handle].0 {
            Handle::Plot { series } | Handle::Level { series: Some(series), .. } => series,
            Handle::Level { price, series: None } => {
                let index = self.hidden_series("Level", GRAY);
                self.extras.push((index, price));
                self.handles[handle].0 = Handle::Level { price, series: Some(index) };
                index
            }
        }
    }

    fn fill(&mut self, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        self.global_only("fill", scope, pos)?;
        let fades =
            call.args.len() >= 6 || call.named.iter().any(|n| matches!(n.name.as_str(), "top_value" | "top_color"));
        let params = if fades { GRADIENT_PARAMS } else { FILL_PARAMS };
        let (args, regs) = self.bind("fill", params, call, pos, scope)?;
        let handle = |k: usize| regs[k].and_then(|reg| self.handle_of.get(&reg).copied());
        let (Some(ha), Some(hb)) = (handle(0), handle(1)) else {
            return refuse("fill() needs two plots or two hlines", pos);
        };
        let (a, b) = (self.series_of(ha), self.series_of(hb));
        if fades {
            return Ok(self.gradient(a, b, &regs));
        }
        let hidden = self.is_hidden(&regs, 6);
        let mut color = Some(with_transparency(DEFAULT_COLOR, 80.0));
        let mut below = None;
        let mut by_bar = None;
        if let Some(reg) = regs[2] {
            if let Some(known) = self.known(reg) {
                color = known.as_color();
            } else if let Some((above, under)) = self.split_fill(args.exprs[2].as_ref(), ha, hb, scope) {
                (color, below) = (Some(above), Some(under));
            } else {
                color = Some(self.color_hint(args.exprs[2].as_ref(), scope).unwrap_or(DEFAULT_COLOR));
                by_bar = Some(reg);
            }
        }
        // v4 fills were 90% transparent unless told otherwise; v5 dropped `transp` and uses the colour as given.
        let usual = (self.version < 5 && regs[2].is_some()).then_some(90.0);
        let transp = self.known_number(&regs, 7).or(usual);
        let tint = |c: Color| transp.map_or(c, |t| with_transparency(c, t));
        if let Some(color) = color.filter(|_| !hidden).map(tint) {
            let mut fill = Fill { color_below: below.map(tint), ..Fill::new(a, b, color) };
            if let Some(reg) = by_bar {
                let series = self.hidden_series("Fill colour", color);
                fill.colors = Some(series);
                self.paint_series(series, reg, transp);
            }
            self.out.fills.push(fill);
        }
        Ok(self.na())
    }

    fn paint_series(&mut self, series: usize, color: Reg, transp: Option<f64>) {
        self.out.dynamic_colors = true;
        let transparency = self.transparency(transp);
        self.put(Code::Paint { series: series as u32, color, transparency });
    }

    fn gradient(&mut self, a: usize, b: usize, regs: &[Option<Reg>]) -> Reg {
        let ends: Vec<Reg> = regs[2..6].iter().flatten().copied().collect();
        if ends.len() == 4 && !self.is_hidden(regs, 7) {
            let top = self.hidden_series("Fill top", DEFAULT_COLOR);
            let bottom = self.hidden_series("Fill bottom", DEFAULT_COLOR);
            self.out.dynamic_colors = true;
            self.out.fills.push(Fill { gradient: Some((top, bottom)), ..Fill::new(a, b, DEFAULT_COLOR) });
            let ends = self.list(ends);
            self.put(Code::Gradient { series: top as u32, ends: ends as u32 });
        }
        self.na()
    }

    /// The colours of a fill that goes by which of its two plots is higher.
    fn split_fill(&mut self, e: Option<&Expr>, a: usize, b: usize, scope: usize) -> Option<(Color, Color)> {
        let ExprKind::Ternary(parts) = &e?.kind else {
            return None;
        };
        let ExprKind::Binary(op, left, right) = &parts[0].kind else {
            return None;
        };
        let greater = match op {
            Op::Greater | Op::GreaterOrEqual => true,
            Op::Less | Op::LessOrEqual => false,
            _ => return None,
        };
        let is_plot = |k: usize| matches!(self.handles[k].0, Handle::Plot { .. });
        let (ExprKind::Name(left), ExprKind::Name(right)) = (&left.kind, &right.kind) else {
            return None;
        };
        if !is_plot(a) || !is_plot(b) {
            return None;
        }
        let mark = self.mark();
        let colors = [1, 2].map(|k| {
            let reg = self.expr(&parts[k], scope).ok()?;
            self.known(reg).and_then(Value::as_color)
        });
        self.forget(mark);
        let (above, below) = (colors[0]?, colors[1]?);
        let (sa, sb) = (self.handles[a].1.as_ref(), self.handles[b].1.as_ref());
        let turned = if Some(left) == sa && Some(right) == sb {
            !greater
        } else if Some(left) == sb && Some(right) == sa {
            greater
        } else {
            return None;
        };
        Some(if turned { (below, above) } else { (above, below) })
    }

    fn paint(&mut self, name: &str, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        self.global_only(name, scope, pos)?;
        let params = match (name, self.version) {
            ("barcolor", _) => BARCOLOR_PARAMS,
            (_, ..5) => V4_BGCOLOR_PARAMS,
            _ => BGCOLOR_PARAMS,
        };
        let (_, regs) = self.bind(name, params, call, pos, scope)?;
        let Some(color) = regs[0] else {
            return refuse(format!("Missing argument 'color' for {name}()"), pos);
        };
        let at = |key: &str| params.iter().position(|p| *p == key);
        if self.is_hidden(&regs, at("display").unwrap_or(usize::MAX)) {
            return Ok(self.na());
        }
        // v4 backgrounds were 90% transparent unless told otherwise.
        let transp = at("transp").and_then(|k| self.known_number(&regs, k).or(Some(90.0)));
        let bars = name == "barcolor";
        let index = self.hidden_series(if bars { "Bar colour" } else { "Background" }, DEFAULT_COLOR);
        if bars {
            self.out.bar_colors = Some(index);
        } else {
            self.out.backgrounds.push(index);
        }
        self.paint_series(index, color, transp);
        Ok(self.na())
    }

    fn security(&mut self, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        let args = self.arrange("security", SECURITY_PARAMS, call, pos, false)?;
        let [Some(symbol), Some(timeframe), Some(expression)] = [&args.exprs[0], &args.exprs[1], &args.exprs[2]] else {
            return refuse("security() needs a symbol, a timeframe and an expression", pos);
        };
        let symbol = self.expr(symbol, scope)?;
        let timeframe = self.expr(timeframe, scope)?;
        let mark = self.mark();
        let is = |c: &mut Self, k: usize, wanted: &str| -> Read<bool> {
            let Some(e) = &args.exprs[k] else {
                return Ok(false);
            };
            let reg = c.expr(e, scope)?;
            Ok(c.known(reg).and_then(Value::as_text) == Some(wanted))
        };
        let gaps = is(self, 3, "barmerge.gaps_on")?;
        let lookahead = is(self, 4, "barmerge.lookahead_on")?;
        self.forget(mark);
        let call = self.out.securities;
        self.out.securities += 1;
        let request = self.out.requests.len();
        self.out.requests.push(Request { call, lookahead, gaps, own: 0, heikin_ashi: 0, tuple: 0 });
        let out = self.passing();
        self.emit(Code::Request { to: out, request: request as u32, symbol, timeframe }, pos);
        let made = self.put(Code::Jump(0));
        self.out.requests[request].own = self.here();
        let v = self.expr(expression, scope)?;
        self.store(out, v);
        let own = self.put(Code::Jump(0));
        self.out.requests[request].heikin_ashi = self.here();
        let price = match &expression.kind {
            ExprKind::Name(name) => {
                Source::named(name).filter(|s| (*s as usize) < Source::PRICES && *s != Source::Hlcc4)
            }
            _ => None,
        };
        if let Some(price) = price {
            let site = self.site();
            self.put(Code::HeikinAshi { to: out, price, site: site as u32 });
        } else {
            let na = self.na();
            self.put(Code::Move { to: out, a: na });
        }
        self.land(own);
        self.put(Code::Secure { call: call as u32, a: out });
        self.land(made);
        Ok(out)
    }

    fn lower_security(&mut self, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        let args = self.arrange("security_lower_tf", LOWER_PARAMS, call, pos, false)?;
        let [Some(symbol), Some(timeframe), Some(expression)] = [&args.exprs[0], &args.exprs[1], &args.exprs[2]] else {
            return refuse("request.security_lower_tf() needs a symbol, a timeframe and an expression", pos);
        };
        let named = self.expr(symbol, scope)?;
        let frame = self.expr(timeframe, scope)?;
        let held = match &timeframe.kind {
            ExprKind::Name(name) => self.variable(name, scope).and_then(|b| b.input.clone()),
            _ => None,
        };
        let fixed = self.known(frame).or_else(|| self.input_of.get(&frame)).cloned().or(held);
        let fixed = fixed.and_then(|v| v.as_text().map(str::to_string)).filter(|t| Timeframe::read(t).is_some());
        let elsewhere = self.known(named).and_then(Value::as_text).is_some_and(|t| !t.is_empty());
        if let Some(fixed) = fixed.filter(|t| !elsewhere && !self.out.intrabars.contains(t)) {
            self.out.intrabars.push(fixed);
        }
        let tuple = match &expression.kind {
            ExprKind::Tuple(items) => items.len(),
            ExprKind::Call(call) => dotted(&call.callee).and_then(|n| self.function(&n, scope)).map_or(0, |f| f.tuple),
            _ => 0,
        };
        let call = self.out.securities;
        self.out.securities += 1;
        let request = self.out.requests.len();
        self.out.requests.push(Request { call, lookahead: false, gaps: false, own: 0, heikin_ashi: 0, tuple });
        let out = self.passing();
        self.emit(Code::RequestAll { to: out, request: request as u32, symbol: named, timeframe: frame }, pos);
        let made = self.put(Code::Jump(0));
        self.out.requests[request].own = self.here();
        let a = self.expr(expression, scope)?;
        self.put(Code::Secure { call: call as u32, a });
        self.put(Code::Wrap { to: out, a, tuple: tuple as u32 });
        self.land(made);
        Ok(out)
    }

    fn alert_condition(&mut self, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        self.global_only("alertcondition", scope, pos)?;
        let (_, regs) = self.bind("alertcondition", &["condition", "title", "message"], call, pos, scope)?;
        let Some(a) = regs[0] else {
            return refuse("Missing argument 'condition' for alertcondition()", pos);
        };
        let title = self.known_text(&regs, 1).unwrap_or_else(|| format!("Alert {}", self.out.alerts.len() + 1));
        let message = self.known_text(&regs, 2).unwrap_or_default();
        let series = self.hidden_series(&title, GRAY);
        self.out.alerts.push(ScriptAlert { title, message, series });
        self.put(Code::ShowTruth { series: series as u32, a });
        Ok(self.na())
    }

    fn input(&mut self, name: &str, call: &Call, pos: Pos, scope: usize) -> Read<Reg> {
        let stated = input_kind(name);
        let params = match stated {
            None if name != "input" => return refuse(format!("Unknown function '{name}'"), pos),
            None if self.version < 5 => V4_INPUT_PARAMS,
            None => V5_INPUT_PARAMS,
            Some(InputKind::Whole | InputKind::Number)
                if matches!(call.args.get(2).map(|e| &e.kind), Some(ExprKind::Tuple(_))) =>
            {
                OPTIONS_PARAMS
            }
            Some(kind) => input_params(kind),
        };
        let mark = self.mark();
        let (args, regs) = self.bind(name, params, call, pos, scope)?;
        self.forget(mark);
        let at = |key: &str| params.iter().position(|p| *p == key).unwrap_or(usize::MAX);
        let Some(default) = args.exprs[0].clone() else {
            return refuse(format!("Missing argument 'defval' for {name}()"), pos);
        };
        let source = match &default.kind {
            ExprKind::Name(n) => Source::named(n).filter(|s| (*s as usize) < Source::PRICES).map(|_| n.clone()),
            _ => None,
        };
        let declared = if stated.is_none() { self.known_text(&regs, at("type")) } else { None };
        let kind = stated.or_else(|| declared.as_deref().and_then(v4_input_kind));
        let kind = kind.unwrap_or_else(|| self.infer_input(&default, &regs, source.is_some(), scope));
        let fallback = if kind == InputKind::Source {
            let Some(source) = source else {
                let names: Vec<&str> = Source::ALL[..Source::PRICES].iter().map(|s| s.1).collect();
                return refuse(format!("The default source must be one of {}", names.join(", ")), default.pos);
            };
            Value::text(source)
        } else {
            match self.known_arg(&regs, 0) {
                None => return refuse(format!("{name}() needs a constant default value"), default.pos),
                Some(v) if kind == InputKind::Bool => Value::Bool(matches!(v, Value::Bool(true))),
                Some(v) => v.clone(),
            }
        };
        let is_timeframe = name == "input.timeframe" || declared.as_deref() == Some("input.resolution");
        let options = self.input_options(name, &args, at("options"), &default, is_timeframe, &fallback, scope)?;
        let labels = options.as_ref().filter(|_| is_timeframe);
        let labels = labels.map(|all| all.iter().map(|o| timeframe_label(&o.written(None))).collect());

        let k = self.out.inputs.len();
        let variable = self.declaring.as_ref().filter(|d| d.0 == pos).map(|d| d.1.clone()).unwrap_or_default();
        let title = self.known_text(&regs, at("title")).unwrap_or_default();
        let said = |key: &str| self.known_text(&regs, at(key)).filter(|t| !t.is_empty());
        let (inline, group, tooltip) = (said("inline"), said("group"), said("tooltip"));
        // An input given an empty title on an inline row has no label there.
        let unlabelled = inline.is_some() && title.is_empty() && regs.get(at("title")).copied().flatten().is_some();
        let label = match (title.is_empty(), variable.is_empty()) {
            _ if unlabelled => String::new(),
            (false, _) => title.clone(),
            (true, false) => variable_label(&variable),
            (true, true) => format!("Input {}", k + 1),
        };
        let key = [input_key(&title), input_key(&variable)].into_iter().find(|k| !k.is_empty());
        let key = unique_key(&mut self.input_names, key.unwrap_or_else(|| "input".to_string()));
        let has_options = options.is_some();
        self.out.inputs.push(InputSpec {
            key,
            legacy_key: format!("i{k}"),
            label,
            kind,
            default: fallback.clone(),
            min: self.known_number(&regs, at("minval")),
            max: self.known_number(&regs, at("maxval")),
            step: self.known_number(&regs, at("step")),
            options,
            labels,
            group,
            inline,
            tooltip,
        });
        if kind == InputKind::Color && !has_options {
            let picked = self.given.and_then(|g| g.inputs.get(k).cloned());
            return Ok(self.constant(picked.unwrap_or(fallback)));
        }
        let to = self.passing();
        if kind == InputKind::Source {
            let line = self.out.inputs.iter().filter(|i| i.kind == InputKind::Source).count() - 1;
            self.put(Code::InputSource { to, input: k as u32, line: line as u32 });
        } else {
            self.put(Code::Input { to, input: k as u32 });
            self.input_of.insert(to, fallback);
        }
        Ok(to)
    }

    #[allow(clippy::too_many_arguments)]
    fn input_options(
        &mut self,
        name: &str,
        args: &Args,
        at: usize,
        default: &Expr,
        is_timeframe: bool,
        fallback: &Value,
        scope: usize,
    ) -> Read<Option<Vec<Value>>> {
        let Some(e) = args.exprs.get(at).and_then(Option::as_ref) else {
            if name == "input.enum" {
                let members = match &default.kind {
                    ExprKind::Member(object, _) => dotted(object).and_then(|o| self.enums.get(&o)),
                    _ => None,
                };
                let Some(members) = members else {
                    return refuse("input.enum() needs an enum member as its default", default.pos);
                };
                return Ok(Some(members.iter().map(|m| Value::text(m.1.as_str())).collect()));
            }
            let text = fallback.as_text().filter(|t| is_timeframe && (t.is_empty() || Timeframe::read(t).is_some()));
            return Ok(text.map(timeframe_choices));
        };
        let ExprKind::Tuple(items) = &e.kind else {
            return refuse("Input options must be a list like [1, 2, 3]", e.pos);
        };
        let mark = self.mark();
        let mut out = Vec::new();
        for item in items {
            let reg = self.expr(item, scope)?;
            match self.known(reg) {
                Some(v @ (Value::Text(_) | Value::Number(_) | Value::Color(_))) => out.push(v.clone()),
                _ => return refuse("Input options must be constants", item.pos),
            }
        }
        self.forget(mark);
        Ok(Some(out))
    }

    fn infer_input(&self, default: &Expr, regs: &[Option<Reg>], is_source: bool, scope: usize) -> InputKind {
        if is_source {
            return InputKind::Source;
        }
        let held = match &default.kind {
            ExprKind::Name(name) => self.variable(name, scope).and_then(|b| b.expr.clone()),
            _ => None,
        };
        let shown = held.as_deref().unwrap_or(default);
        match self.known_arg(regs, 0) {
            Some(Value::Bool(_)) => InputKind::Bool,
            Some(Value::Number(_)) if matches!(shown.kind, ExprKind::Number { whole: true, .. }) => InputKind::Whole,
            Some(Value::Text(_)) => InputKind::Text,
            Some(Value::Color(_)) => InputKind::Color,
            _ => InputKind::Number,
        }
    }
}

/// The instruction of its own that a built-in has, for the ones scripts call most.
fn shortcut(name: &str, to: Reg, args: &[Reg]) -> Option<Code> {
    match *args {
        [a] => {
            let f: fn(f64) -> f64 = match name {
                "na" => return Some(Code::IsNa { to, a }),
                "array.size" => return Some(Code::ArraySize { to, a }),
                "math.abs" => f64::abs,
                "math.sqrt" => f64::sqrt,
                "math.floor" => f64::floor,
                "math.ceil" => f64::ceil,
                "math.log" => f64::ln,
                "math.exp" => f64::exp,
                "math.sign" => sign,
                "int" => f64::trunc,
                "float" => |v| v,
                _ => return None,
            };
            Some(Code::Apply { to, a, f })
        }
        [a, b] => {
            let f: fn(f64, f64) -> f64 = match name {
                "nz" => return Some(Code::Nz { to, a, b }),
                "array.get" => return Some(Code::ArrayGet { to, a, index: b }),
                "math.max" => larger,
                "math.min" => smaller,
                "math.pow" => power,
                _ => return None,
            };
            Some(Code::Apply2 { to, a, b, f })
        }
        [a, index, value] if name == "array.set" => Some(Code::ArraySet { to, a, index, value }),
        _ => None,
    }
}

fn resolve(name: &str) -> Option<String> {
    if FUNCTIONS.contains_key(name) {
        return Some(name.to_string());
    }
    if name.contains('.') {
        return None;
    }
    if name == "tostring" {
        return Some("str.tostring".to_string());
    }
    ["math", "ta"].iter().map(|space| format!("{space}.{name}")).find(|full| FUNCTIONS.contains_key(full))
}

/// Where an instruction puts what it makes.
fn goal(op: &mut Code) -> Option<&mut Reg> {
    match op {
        Code::Move { to, .. }
        | Code::LoadRoot { to, .. }
        | Code::Binary { to, .. }
        | Code::Add { to, .. }
        | Code::Divide { to, .. }
        | Code::And { to, .. }
        | Code::Or { to, .. }
        | Code::Subtract { to, .. }
        | Code::Multiply { to, .. }
        | Code::Less { to, .. }
        | Code::Greater { to, .. }
        | Code::Equal { to, .. }
        | Code::Nz { to, .. }
        | Code::IsNa { to, .. }
        | Code::Apply { to, .. }
        | Code::Apply2 { to, .. }
        | Code::ArrayGet { to, .. }
        | Code::ArraySet { to, .. }
        | Code::ArraySize { to, .. }
        | Code::DivideWhole { to, .. }
        | Code::Unary { to, .. }
        | Code::Source { to, .. }
        | Code::Past { to, .. }
        | Code::PastRoot { to, .. }
        | Code::PastSource { to, .. }
        | Code::Call { to, .. }
        | Code::Builtin { to, .. }
        | Code::Named { to, .. }
        | Code::Tuple { to, .. }
        | Code::New { to, .. }
        | Code::Field { to, .. }
        | Code::Input { to, .. }
        | Code::InputSource { to, .. } => Some(to),
        _ => None,
    }
}

/// Every place an instruction names.
fn each_reg(op: &mut Code, f: &mut dyn FnMut(&mut Reg)) {
    match op {
        Code::Move { to, a }
        | Code::Unary { to, a, .. }
        | Code::Truth { to, a }
        | Code::Field { to, a, .. }
        | Code::CopyRecord { to, a }
        | Code::IsNa { to, a }
        | Code::Apply { to, a, .. }
        | Code::ArraySize { to, a }
        | Code::Wrap { to, a, .. } => [to, a].into_iter().for_each(f),
        Code::UnlessLess { a, b, .. }
        | Code::UnlessGreater { a, b, .. }
        | Code::UnlessLessOrEqual { a, b, .. }
        | Code::UnlessGreaterOrEqual { a, b, .. }
        | Code::UnlessEqual { a, b, .. } => [a, b].into_iter().for_each(f),
        Code::Receive { a, out, .. } => [a, out].into_iter().for_each(f),
        Code::ArraySet { to, a, index, value } => [to, a, index, value].into_iter().for_each(f),
        Code::LoadRoot { to, slot } => [to, slot].into_iter().for_each(f),
        Code::StoreRoot { slot, a } => [slot, a].into_iter().for_each(f),
        Code::Binary { to, a, b, .. }
        | Code::Add { to, a, b }
        | Code::Divide { to, a, b }
        | Code::And { to, a, b }
        | Code::Or { to, a, b }
        | Code::Subtract { to, a, b }
        | Code::Multiply { to, a, b }
        | Code::Less { to, a, b }
        | Code::Greater { to, a, b }
        | Code::Equal { to, a, b }
        | Code::Nz { to, a, b }
        | Code::Apply2 { to, a, b, .. }
        | Code::ArrayGet { to, a, index: b }
        | Code::DivideWhole { to, a, b } => [to, a, b].into_iter().for_each(f),
        Code::Unless { a, .. }
        | Code::When { a, .. }
        | Code::WhenNa { a, .. }
        | Code::UnlessKind { a, .. }
        | Code::Untuple { a, .. }
        | Code::Secure { a, .. }
        | Code::Show { a, .. }
        | Code::ShowTruth { a, .. }
        | Code::Mark { a, .. }
        | Code::Arrow { a, .. }
        | Code::Return { a } => f(a),
        Code::WhenBegun { slot, .. } | Code::Begun { slot } => f(slot),
        Code::Source { to, .. }
        | Code::Call { to, .. }
        | Code::Builtin { to, .. }
        | Code::Named { to, .. }
        | Code::Tuple { to, .. }
        | Code::New { to, .. }
        | Code::Drawings { to, .. }
        | Code::Input { to, .. }
        | Code::InputSource { to, .. }
        | Code::HeikinAshi { to, .. } => f(to),
        Code::Past { to, slot, back } | Code::PastRoot { to, slot, back } => [to, slot, back].into_iter().for_each(f),
        Code::PastSource { to, back, .. } => [to, back].into_iter().for_each(f),
        Code::ForBegin { at, .. } | Code::ForNext { at, .. } => f(at),
        Code::ForTest { at, slot, .. } => [at, slot].into_iter().for_each(f),
        Code::EachBegin { at, a, .. } => [at, a].into_iter().for_each(f),
        Code::EachNext { at, index, item, .. } => [at, index, item].into_iter().for_each(f),
        Code::SetField { a, value, .. } => [a, value].into_iter().for_each(f),
        Code::Request { to, symbol, timeframe, .. } | Code::RequestAll { to, symbol, timeframe, .. } => {
            [to, symbol, timeframe].into_iter().for_each(f);
        }
        Code::ShowColored { a, color, transparency, .. } => [a, color, transparency].into_iter().for_each(f),
        Code::Paint { color, transparency, .. } => [color, transparency].into_iter().for_each(f),
        Code::Fail { text } => f(text),
        Code::Jump(_) | Code::Toil | Code::Gradient { .. } => {}
    }
}

impl Layout {
    /// Puts variables, constants and what is in passing after one another, now that it is known how many there are.
    fn finish(self) -> Function {
        let mut f = self.done;
        let (slots, constants) = (f.slots as Reg, f.constants.len() as Reg);
        let mut settle = |reg: &mut Reg| {
            if *reg != NOWHERE {
                *reg = match *reg {
                    r if r & PASSING != 0 => slots + constants + (r & !PASSING),
                    r if r & CONSTANT != 0 => slots + (r & !CONSTANT),
                    r => r,
                };
            }
        };
        f.code.iter_mut().for_each(|op| each_reg(op, &mut settle));
        f.lists.iter_mut().flatten().for_each(settle);
        f.kept = (0..f.slots).filter(|slot| f.depths[*slot] > 0).collect();
        f
    }
}

/// Every name a script assigns to again after declaring it.
fn reassigned(body: &Block) -> HashSet<String> {
    let mut out = HashSet::new();
    for s in body {
        each(Node::Stmt(s), &mut |node| {
            if let Node::Stmt(Stmt { kind: StmtKind::Assign { name, .. }, .. }) = node {
                out.insert(name.clone());
            }
        });
    }
    out
}

/// Compiles a script. What is wrong with it is listed in `problems`, a line for each statement at most.
pub fn build(script: &Script, given: Option<&Given>) -> Program {
    let point = TypeInfo { fields: vec![0, 1, 2] };
    debug_assert_eq!(POINT_KIND, 0);
    let out = Program {
        title: "Script".to_string(),
        library: false,
        short_title: None,
        overlay: false,
        price_scale: PriceScale::Right,
        version: script.version,
        inputs: Vec::new(),
        shapes: Vec::new(),
        series: Vec::new(),
        levels: Vec::new(),
        fills: Vec::new(),
        bar_colors: None,
        backgrounds: Vec::new(),
        securities: 0,
        intrabars: Vec::new(),
        strategy: None,
        offsets: Vec::new(),
        alerts: Vec::new(),
        problems: Vec::new(),
        warnings: Vec::new(),
        dynamic_colors: false,
        drawing_limits: [50; 3],
        histories: [0; Source::ALL.len()],
        functions: Vec::new(),
        builtins: Vec::new(),
        named: Vec::new(),
        requests: Vec::new(),
        marks: Vec::new(),
        kinds: Vec::new(),
        types: vec![point],
        names: POINT_FIELDS.map(str::to_string).to_vec(),
    };
    let root = Scope { parent: None, names: HashMap::new(), functions: HashMap::new(), in_function: false, depth: 0 };
    let mut c = Compiler {
        version: script.version,
        given,
        rt: Runtime::new(Setup::new(HOUR, Zone::Utc)),
        out,
        layouts: vec![Layout::default()],
        current: 0,
        scopes: vec![root],
        loops: Vec::new(),
        handles: Vec::new(),
        handle_of: HashMap::new(),
        input_of: HashMap::new(),
        reassigned: reassigned(&script.body),
        declaring: None,
        unused: false,
        extras: Vec::new(),
        warned: HashSet::new(),
        types: HashMap::new(),
        type_fields: vec![Vec::new()],
        enums: HashMap::new(),
        methods: HashMap::new(),
        input_names: HashMap::new(),
        shape_names: HashMap::new(),
        builtin_places: HashMap::new(),
        named_places: HashMap::new(),
        declared: false,
    };
    let needed = given.filter(|g| g.secured_only).and_then(|_| crate::slice::secured_statements(script));
    for (k, s) in script.body.iter().enumerate() {
        let mark = c.mark();
        if let Err(problem) = c.statement(s, 0) {
            c.out.problems.push(problem);
            c.loops.clear();
            c.forget(mark);
        } else if needed.as_ref().is_some_and(|n| !n[k]) {
            c.forget(mark);
        }
        c.layout().next = 0;
        c.handle_of.clear();
        c.input_of.clear();
    }
    if !c.declared && c.out.problems.is_empty() {
        c.warn("The script has no indicator() declaration", Pos { line: 1, column: 1 });
    }
    for (series, price) in std::mem::take(&mut c.extras) {
        let a = c.constant(Value::Number(price));
        c.put(Code::Show { series: series as u32, a });
    }
    let a = c.na();
    c.put(Code::Return { a });
    let mut out = c.out;
    // A function whose body was refused has no end to run to.
    if out.problems.is_empty() {
        out.functions = c.layouts.into_iter().map(Layout::finish).collect();
    }
    out
}
