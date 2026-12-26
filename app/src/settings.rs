//! How a person has the app: what each chart shows, the watchlists, and every choice.

use crate::layouts::Layout;
use crate::store::{self, Store};
use tickr_base::interval::Interval;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_chart::drawing::{Drawing, Kind, Pointer, Style as DrawnStyle, Tool, new_id};
use tickr_chart::look::Look;
use tickr_chart::options::Overlay;
use tickr_chart::price_bars::Style;
use tickr_chart::saved::{read_study, study_json};
use tickr_chart::scales::Mode;
use tickr_feed::failover;
use tickr_market::symbol::{Market, market_of, qualify, ticker_of};
use tickr_study::def::Params;
use tickr_study::instance::Instance;

#[derive(Clone, Debug, PartialEq)]
pub struct Compared {
    pub symbol: String,
    pub hidden: bool,
}

/// What one chart shows.
#[derive(Clone, Debug, PartialEq)]
pub struct PaneSettings {
    pub symbol: String,
    pub interval: Interval,
    pub style: Style,
    pub studies: Vec<Instance>,
    pub mode: Mode,
    pub is_flipped: bool,
    pub compared: Vec<Compared>,
    pub extended_hours: bool,
    pub dividends: bool,
    pub legend_folded: bool,
    pub box_size: Option<f64>,
    pub options: Option<Overlay>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Watchlist {
    pub id: String,
    pub name: String,
    pub symbols: Vec<String>,
    pub is_folded: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ZoneChoice {
    Exchange,
    Local,
    Utc,
}

/// The drawing tools that share a button, each with the last one used.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToolGroup {
    Cursor,
    Line,
    Shape,
    Fib,
    Pattern,
    Measure,
    Note,
}

impl ToolGroup {
    pub const ALL: [(ToolGroup, &'static str, Tool); 7] = [
        (ToolGroup::Cursor, "cursor", Tool::Pointer(Pointer::Cross)),
        (ToolGroup::Line, "line", Tool::Draw(Kind::Trend)),
        (ToolGroup::Shape, "shape", Tool::Draw(Kind::Rect)),
        (ToolGroup::Fib, "fib", Tool::Draw(Kind::Fib)),
        (ToolGroup::Pattern, "pattern", Tool::Draw(Kind::Xabcd)),
        (ToolGroup::Measure, "measure", Tool::Draw(Kind::Measure)),
        (ToolGroup::Note, "note", Tool::Draw(Kind::Text)),
    ];
}

pub fn tool_name(tool: Tool) -> &'static str {
    match tool {
        Tool::Pointer(Pointer::Cross) => "cursor",
        Tool::Pointer(Pointer::Dot) => "dot",
        Tool::Pointer(Pointer::Arrow) => "arrowcursor",
        Tool::Pointer(Pointer::Demo) => "demo",
        Tool::Eraser => "eraser",
        Tool::Zoom => "zoom",
        Tool::Draw(kind) => kind.name(),
    }
}

/// How charts move together.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Links {
    pub symbol: bool,
    pub crosshair: bool,
    pub interval: bool,
    pub time: bool,
}

/// Which charts there are and how they stand.
#[derive(Clone, Debug, PartialEq)]
pub struct Desk {
    pub layout: Layout,
    /// Where the lines between charts are, once one was moved.
    pub splits: Option<Vec<f64>>,
    pub panes: Vec<PaneSettings>,
    pub active: usize,
    pub links: Links,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    pub desk: Desk,
    pub current_layout: Option<String>,
    pub has_sidebar: bool,
    pub sidebar_width: f64,
    pub active_list: String,
    pub drawings_hidden: bool,

    pub volume: bool,
    pub is_dark: bool,
    pub look: Look,
    pub has_system_font: bool,
    pub watchlists: Vec<Watchlist>,
    pub tools: [Tool; 7],
    pub magnet: bool,
    pub countdown: bool,
    pub lifts_drawing: bool,
    pub events: bool,
    pub holding_line: bool,
    pub trade_marks: bool,
    pub columns: Vec<String>,
    pub liquidations: bool,
    pub order_book: bool,
    pub crypto_source: failover::Mode,
    pub drawing_styles: Vec<(Kind, DrawnStyle)>,
    pub favorites: Vec<Interval>,
    pub zone: ZoneChoice,
    /// What was read, so that what a later version added isn't lost.
    base: Json,
}

pub const SIDEBAR_WIDTH: f64 = 340.0;
const FAVORITES: [&str; 10] = ["1m", "5m", "15m", "30m", "1h", "2h", "4h", "1d", "1w", "1M"];
const STOCKS: [&str; 9] = [
    "NASDAQ:AAPL",
    "NASDAQ:MSFT",
    "NASDAQ:NVDA",
    "NASDAQ:AMZN",
    "NASDAQ:GOOGL",
    "NASDAQ:META",
    "NASDAQ:TSLA",
    "ARCA:SPY",
    "NASDAQ:QQQ",
];

/// Scripts that were bundled under other names once.
const RENAMED: [(&str, &str); 10] = [
    ("kivancsupertrend", "supertrend"),
    ("kivancpmax", "pmax"),
    ("kivancott", "ott"),
    ("kivancalphatrend", "alphatrend"),
    ("evergethalftrend", "halftrend"),
    ("evergetchandelier", "chandelier"),
    ("rangefilterdw", "rangefilter"),
    ("squeezelazybear", "squeeze"),
    ("wavetrendlazybear", "wavetrend"),
    ("vixfixcm", "vixfix"),
];

pub fn current_id(id: &str) -> String {
    let script = id.strip_prefix("script:");
    let renamed = script.and_then(|own| RENAMED.iter().find(|(was, _)| *was == own));
    renamed.map_or_else(|| id.to_string(), |(_, now)| format!("script:{now}"))
}

pub fn read_studies(list: &Json) -> Vec<Instance> {
    let read = |v: &Json| {
        // One of a template may have no name of its own yet.
        let mut v = v.clone();
        if v.get("uid").text().is_none() {
            v.set("uid", new_id());
        }
        read_study(&v).map(|own| Instance { id: current_id(&own.id), ..own })
    };
    list.list().iter().filter_map(read).collect()
}

fn named_interval(v: &Json) -> Option<Interval> {
    v.text().and_then(Interval::exact)
}

fn mode_name(mode: Mode) -> &'static str {
    match mode {
        Mode::Linear => "linear",
        Mode::Log => "log",
        Mode::Percent => "percent",
        Mode::Indexed => "indexed",
    }
}

impl PaneSettings {
    pub fn read(v: &Json) -> PaneSettings {
        let average = || {
            let mut params = Params::default();
            params.set("length", 50.0);
            Instance { uid: new_id(), id: "ema".to_string(), params, ..Instance::default() }
        };
        let studies = v.get("indicators");
        let on = |key: &str| v.get(key).bool() == Some(true);
        let compared = |c: &Json| {
            Some(Compared { symbol: c.get("id").text()?.to_string(), hidden: c.get("hidden").bool() == Some(true) })
        };
        PaneSettings {
            symbol: qualify(v.get("symbol").text().unwrap_or(STOCKS[0])).into_owned(),
            interval: named_interval(v.get("interval")).unwrap_or_else(|| read_interval("1h")),
            style: v.get("chartType").text().and_then(Style::named).unwrap_or_default(),
            studies: if matches!(studies, Json::List(_)) { read_studies(studies) } else { vec![average()] },
            mode: match v.get("scaleMode").text() {
                Some("log") => Mode::Log,
                Some("percent") => Mode::Percent,
                Some("indexed") => Mode::Indexed,
                _ => Mode::Linear,
            },
            is_flipped: on("scaleFlipped"),
            compared: v.get("comparisons").list().iter().filter_map(compared).collect(),
            extended_hours: on("showExtendedHours"),
            dividends: on("adjustDividends"),
            legend_folded: on("legendCollapsed"),
            box_size: v.get("renkoBox").number().filter(|b| *b > 0.0),
            options: Some(v.get("options")).filter(|o| matches!(o, Json::Object(_))).map(Overlay::read),
        }
    }

    pub fn json(&self) -> Json {
        let compared = |c: &Compared| {
            let mut out = object! { "id" => c.symbol.as_str() };
            if c.hidden {
                out.set("hidden", true);
            }
            out
        };
        let mut out = object! {
            "symbol" => self.symbol.as_str(), "interval" => self.interval.to_string(), "chartType" => self.style.name(),
            "indicators" => self.studies.iter().map(study_json).collect::<Vec<Json>>(),
            "scaleMode" => mode_name(self.mode), "scaleFlipped" => self.is_flipped,
            "comparisons" => self.compared.iter().map(compared).collect::<Vec<Json>>(),
            "showExtendedHours" => self.extended_hours, "adjustDividends" => self.dividends,
            "legendCollapsed" => self.legend_folded, "renkoBox" => self.box_size,
        };
        if let Some(options) = &self.options {
            out.set("options", options.json());
        }
        out
    }
}

fn read_interval(text: &str) -> Interval {
    Interval::exact(text).unwrap_or_else(|| unreachable!("{text} is an interval"))
}

impl Desk {
    /// Reads what charts there are, with as many as the layout has.
    pub fn read(v: &Json) -> Desk {
        let layout = v.get("layout").text().and_then(Layout::named).unwrap_or(Layout::SINGLE);
        let stored: Vec<&Json> = v.get("panes").list().iter().filter(|p| matches!(p, Json::Object(_))).collect();
        let mut panes: Vec<PaneSettings> = stored.into_iter().map(PaneSettings::read).collect();
        if panes.is_empty() {
            // Settings from before there were several charts name the one there was.
            panes.push(PaneSettings::read(v));
        }
        while panes.len() < layout.count() {
            panes.push(panes[0].clone());
        }
        panes.truncate(layout.count());
        let on = |key: &str, usual: bool| v.get(key).bool().unwrap_or(usual);
        let links = Links {
            symbol: on("syncSymbol", false),
            crosshair: on("syncCrosshair", true),
            interval: on("syncInterval", false),
            time: on("syncTime", false),
        };
        let active = v.get("activePane").number().unwrap_or(0.0).max(0.0) as usize;
        let splits: Option<Vec<f64>> = match v.get("splits") {
            Json::List(all) => all.iter().map(Json::number).collect(),
            _ => None,
        };
        let splits = splits.filter(|s| crate::layouts::are_splits(layout, s));
        Desk { layout, splits, active: active.min(panes.len() - 1), panes, links }
    }

    pub fn write(&self, out: &mut Json) {
        out.set("layout", self.layout.def().name.as_str());
        out.set(
            "splits",
            self.splits
                .as_ref()
                .map_or(Json::Null, |s| s.iter().copied().map(Json::from).collect::<Vec<Json>>().into()),
        );
        out.set("activePane", self.active as f64);
        out.set("syncSymbol", self.links.symbol);
        out.set("syncCrosshair", self.links.crosshair);
        out.set("syncInterval", self.links.interval);
        out.set("syncTime", self.links.time);
        out.set("panes", self.panes.iter().map(PaneSettings::json).collect::<Vec<Json>>());
    }
}

const CHART_FIELDS: [&str; 13] = [
    "panes",
    "layout",
    "splits",
    "activePane",
    "currentLayout",
    "syncSymbol",
    "syncCrosshair",
    "syncInterval",
    "syncTime",
    "sidebar",
    "sidebarWidth",
    "activeWatchlist",
    "drawingsHidden",
];

/// Turns settings of the very first version into later ones.
fn from_legacy(mut old: Json) -> Json {
    let studies = |id: &str| {
        let (id, length) = match id {
            "sma20" => ("sma", Some(20.0)),
            "ema50" => ("ema", Some(50.0)),
            "ema200" => ("ema", Some(200.0)),
            "rsi14" => ("rsi", None),
            "adx" => ("dmi", None),
            other => (other, None),
        };
        let params = length.map_or(object! {}, |length: f64| object! { "length" => length });
        object! { "uid" => new_id(), "id" => id, "params" => params }
    };
    if !old.get("indicators").is_null() {
        let list: Vec<Json> = old.get("indicators").list().iter().filter_map(Json::text).map(studies).collect();
        old.set("indicators", list);
    }
    let list = old.take("watchlist");
    if !list.is_null() {
        let id = new_id();
        old.set("watchlists", vec![object! { "id" => id.as_str(), "name" => "Crypto", "symbols" => list }]);
        old.set("activeWatchlist", id);
    }
    old
}

impl Watchlist {
    fn read(v: &Json) -> Option<Watchlist> {
        let symbols = v.get("symbols");
        Some(Watchlist {
            id: v.get("id").text()?.to_string(),
            name: v.get("name").text().unwrap_or("").to_string(),
            symbols: matches!(symbols, Json::List(_))
                .then(|| symbols.list().iter().filter_map(|s| Some(qualify(s.text()?).into_owned())).collect())?,
            is_folded: v.get("collapsed").bool() == Some(true),
        })
    }

    pub fn json(&self) -> Json {
        let mut out =
            object! { "id" => self.id.as_str(), "name" => self.name.as_str(), "symbols" => self.symbols.clone() };
        if self.is_folded {
            out.set("collapsed", true);
        }
        out
    }
}

impl Settings {
    pub fn load(store: &Store, is_dark: bool) -> Settings {
        let current = store.read(store::SETTINGS);
        let mut all = if matches!(current, Json::Object(_)) {
            current
        } else {
            let legacy = store.read(store::LEGACY_SETTINGS);
            if matches!(legacy, Json::Object(_)) {
                from_legacy(legacy)
            } else {
                object! {}
            }
        };
        if let Json::Object(chart) = store.read(store::CHART) {
            chart.into_iter().for_each(|(key, v)| all.set(&key, v));
        }
        Settings::read(all, is_dark)
    }

    pub fn read(all: Json, is_dark: bool) -> Settings {
        let on = |key: &str, usual: bool| all.get(key).bool().unwrap_or(usual);
        let word = |key: &str| all.get(key).text();
        let mut watchlists: Vec<Watchlist> = all.get("watchlists").list().iter().filter_map(Watchlist::read).collect();
        if watchlists.is_empty() {
            let symbols = STOCKS.map(str::to_string).to_vec();
            watchlists.push(Watchlist { id: new_id(), name: "US stocks".to_string(), symbols, is_folded: false });
        }
        let active = word("activeWatchlist").filter(|id| watchlists.iter().any(|w| w.id == *id));
        let active_list = active.unwrap_or(&watchlists[0].id).to_string();
        let groups = all.get("groupTools");
        let tool = |(group, name, usual): (ToolGroup, &str, Tool)| {
            let old = all.get("lineTool").text().filter(|_| group == ToolGroup::Line);
            groups.get(name).text().or(old).and_then(Tool::named).unwrap_or(usual)
        };
        let favorites = all.get("favoriteIntervals");
        let favorites: Vec<Interval> = if matches!(favorites, Json::List(_)) {
            let mut out = Vec::new();
            favorites.list().iter().filter_map(named_interval).for_each(|i| {
                if !out.contains(&i) {
                    out.push(i);
                }
            });
            out
        } else {
            FAVORITES.map(read_interval).to_vec()
        };
        let columns = all.get("watchlistColumns");
        let columns: Vec<String> = if matches!(columns, Json::List(_)) {
            columns.list().iter().filter_map(|c| c.text().map(str::to_string)).collect()
        } else {
            let more: &[&str] = if on("watchlistFundamentals", false) { &["cap", "pe", "yield"] } else { &[] };
            ["change", "changePct"].iter().chain(more).map(|c| c.to_string()).collect()
        };
        let styles = all.get("drawingStyles");
        let styles = if let Json::Object(styles) = styles { styles.as_slice() } else { &[] };
        Settings {
            desk: Desk::read(&all),
            current_layout: word("currentLayout").map(str::to_string),
            has_sidebar: on("sidebar", true),
            sidebar_width: all.get("sidebarWidth").number().unwrap_or(SIDEBAR_WIDTH),
            active_list,
            drawings_hidden: on("drawingsHidden", false),
            volume: on("volume", true),
            is_dark: word("theme").map_or(is_dark, |t| t != "light"),
            look: Look::read(all.get("look")),
            has_system_font: word("typeface") == Some("system"),
            watchlists,
            tools: ToolGroup::ALL.map(tool),
            magnet: on("magnet", false),
            countdown: on("countdown", true),
            lifts_drawing: on("touchOffset", false),
            events: on("events", true),
            holding_line: on("holdingLine", true),
            trade_marks: on("tradeMarks", true),
            columns,
            liquidations: on("liquidations", true),
            order_book: on("orderBook", false),
            crypto_source: match word("cryptoSource") {
                Some("binance") => failover::Mode::Primary,
                Some("okx") => failover::Mode::Backup,
                _ => failover::Mode::Auto,
            },
            drawing_styles: styles.iter().filter_map(|(k, v)| Some((Kind::named(k)?, DrawnStyle::read(v)))).collect(),
            favorites,
            zone: match word("timeZone") {
                Some("local") => ZoneChoice::Local,
                Some("utc") => ZoneChoice::Utc,
                _ => ZoneChoice::Exchange,
            },
            base: all,
        }
    }

    /// Preferences, which go to every device, and how the charts stand, which stays on this one.
    pub fn json(&self) -> (Json, Json) {
        let mut all = self.base.clone();
        for gone in ["symbol", "interval", "chartType", "indicators", "scaleMode", "comparisons", "font", "lineTool"] {
            all.take(gone);
        }
        self.desk.write(&mut all);
        all.set("currentLayout", self.current_layout.clone());
        all.set("sidebar", self.has_sidebar);
        all.set("sidebarWidth", self.sidebar_width);
        all.set("activeWatchlist", self.active_list.as_str());
        all.set("drawingsHidden", self.drawings_hidden);
        all.set("volume", self.volume);
        all.set("theme", if self.is_dark { "dark" } else { "light" });
        all.set("look", self.look.json());
        all.set("typeface", if self.has_system_font { "system" } else { "inter" });
        all.set("watchlists", self.watchlists.iter().map(Watchlist::json).collect::<Vec<Json>>());
        let tools = ToolGroup::ALL.iter().zip(self.tools);
        let tools = tools.map(|((_, name, _), tool)| (name.to_string(), tool_name(tool).into())).collect();
        all.set("groupTools", Json::Object(tools));
        all.set("magnet", self.magnet);
        all.set("countdown", self.countdown);
        all.set("touchOffset", self.lifts_drawing);
        all.set("events", self.events);
        all.set("holdingLine", self.holding_line);
        all.set("tradeMarks", self.trade_marks);
        all.set("watchlistColumns", self.columns.clone());
        all.set("liquidations", self.liquidations);
        all.set("orderBook", self.order_book);
        let source = match self.crypto_source {
            failover::Mode::Auto => "auto",
            failover::Mode::Primary => "binance",
            failover::Mode::Backup => "okx",
        };
        all.set("cryptoSource", source);
        let styles = self.drawing_styles.iter().map(|(kind, style)| (kind.name().to_string(), style.json())).collect();
        all.set("drawingStyles", Json::Object(styles));
        all.set("favoriteIntervals", self.favorites.iter().map(Interval::to_string).collect::<Vec<String>>());
        let zone = match self.zone {
            ZoneChoice::Exchange => "exchange",
            ZoneChoice::Local => "local",
            ZoneChoice::Utc => "utc",
        };
        all.set("timeZone", zone);
        let Json::Object(all) = all else {
            return (Json::Null, Json::Null);
        };
        let (chart, own) = all.into_iter().partition(|(key, _)| CHART_FIELDS.contains(&key.as_str()));
        (Json::Object(own), Json::Object(chart))
    }

    pub fn save(&self, store: &Store) {
        let (own, chart) = self.json();
        store.write(store::SETTINGS, &own);
        store.write(store::CHART, &chart);
    }
}

/// Charts saved under a name.
#[derive(Clone, Debug, PartialEq)]
pub struct SavedLayout {
    pub id: String,
    pub name: String,
    pub updated: f64,
    pub desk: Desk,
}

pub fn load_layouts(store: &Store) -> Vec<SavedLayout> {
    let read = |v: &Json| {
        let has_panes = !v.get("panes").list().is_empty();
        Some(SavedLayout {
            id: v.get("id").text()?.to_string(),
            name: v.get("name").text().filter(|_| has_panes)?.to_string(),
            updated: v.get("updated").number().unwrap_or(0.0),
            desk: Desk::read(v),
        })
    };
    store.read(store::LAYOUTS).list().iter().filter_map(read).collect()
}

pub fn save_layouts(store: &Store, all: &[SavedLayout]) {
    let json = |l: &SavedLayout| {
        let mut out = object! { "id" => l.id.as_str(), "name" => l.name.as_str(), "updated" => l.updated };
        l.desk.write(&mut out);
        out
    };
    store.write(store::LAYOUTS, &all.iter().map(json).collect::<Vec<Json>>().into());
}

/// Indicators saved together under a name.
#[derive(Clone, Debug, PartialEq)]
pub struct Template {
    pub id: String,
    pub name: String,
    pub studies: Vec<Instance>,
}

pub fn load_templates(store: &Store) -> Vec<Template> {
    let read = |v: &Json| {
        let studies = v.get("indicators");
        let has_list = matches!(studies, Json::List(_));
        Some(Template {
            id: v.get("id").text().filter(|_| has_list)?.to_string(),
            name: v.get("name").text()?.to_string(),
            studies: read_studies(studies),
        })
    };
    store.read(store::TEMPLATES).list().iter().filter_map(read).collect()
}

pub fn save_templates(store: &Store, all: &[Template]) {
    let json = |t: &Template| {
        let studies: Vec<Json> = t.studies.iter().map(study_json).collect();
        object! { "id" => t.id.as_str(), "name" => t.name.as_str(), "indicators" => studies }
    };
    store.write(store::TEMPLATES, &all.iter().map(json).collect::<Vec<Json>>().into());
}

pub fn load_drawings(store: &Store, symbol: &str) -> Vec<Drawing> {
    let mut stored = store.read(&store::drawings_key(symbol));
    if stored.is_null() && market_of(symbol) == Market::Crypto {
        // Coins had no exchange in their names once.
        stored = store.read(&store::drawings_key(&ticker_of(symbol)));
    }
    stored.list().iter().filter_map(Drawing::read).collect()
}

pub fn save_drawings(store: &Store, symbol: &str, all: &[Drawing]) {
    store.write(&store::drawings_key(symbol), &all.iter().map(Drawing::json).collect::<Vec<Json>>().into());
}
