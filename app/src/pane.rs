//! One chart: what it shows, the bars it loads and follows, and what else is fetched for it.

use crate::act::Mail;
use crate::app::App;
use crate::replay::Replay;
use crate::settings::{PaneSettings, ZoneChoice};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::color::Color;
use tickr_base::date::{DAY, Time};
use tickr_base::interval::{Interval, Unit, Zone as MarketZone};
use tickr_base::session::Session;
use tickr_base::zone::Zone;
use tickr_chart::chart::{BarClose, Chart, CompanyEvent, Comparison, ExtendedPrice, Funding, SourceChange};
use tickr_chart::drawing::Drawing;
use tickr_chart::layers::{Footprint, Liquidation, Liquidations, OrderBook, add_liquidation};
use tickr_chart::price_bars::Style;
use tickr_client::charts::{ChartOf, Charts, Limits, load_range};
use tickr_client::markets::Markets;
use tickr_feed::depth::{DepthNews, follow_depth};
use tickr_feed::futures::derivatives;
use tickr_feed::prints::{follow_funding, follow_liquidations, follow_prints};
use tickr_feed::time::now;
use tickr_feed::{Ask, Feed, FeedError, Following, Link, Live, PAGE, Start, Trouble, Unwanted, lock};
use tickr_market::bars::is_intraday;
use tickr_market::indices::{index_info, market_day, market_zone};
use tickr_market::phase::{Extended, Ticker, extended_quote, market_state};
use tickr_market::pine_symbol::pine_symbol;
use tickr_market::symbol::{Market, Symbol, market_of, ticker_of};
use tickr_marks::Canvas;
use tickr_paint::Fonts;
use tickr_study::def::{Derivative, Fundamentals, Needs, Outside, Point, Setup};
use tickr_study::instance::{Defs, Instance, keep_sourced};

const RETRY: Duration = Duration::from_secs(2);
const LONGEST_RETRY: Duration = Duration::from_secs(60);
const GAP_RETRY: Duration = Duration::from_secs(15);
const WAIT_NOTICE: Duration = Duration::from_secs(3);
const SLOW_NOTICE: Duration = Duration::from_secs(15);
const DERIVATIVES_REFRESH: Duration = Duration::from_secs(60);
/// How many bars of a longer interval an indicator on it warms up on.
const HIGHER_BARS: usize = 500;
const MOST_LIQUIDATIONS: usize = 50_000;
/// How many bars are loaded at most to reach a date.
const MOST_TO_DATE: usize = 50_000;
/// How many bars are loaded at most to stay at a time when the interval changes.
const MOST_TO_PLACE: Time = 20_000;
const MOST_INSIDE: usize = 200_000;
const INSIDE_PAGES: usize = 20;
pub(crate) const MAGNIFIER: &str = "magnifier";
const COMPARE_COLORS: [u32; 7] = [0xf0883e, 0xa78bfa, 0x2fa4a9, 0xe05fa0, 0xf0b429, 0x5b8def, 0x33c48d];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Connecting,
    Open,
    Closed,
    Unavailable,
}

/// What can be done about a chart that can't be shown.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Remedy {
    ConnectStocks,
    Search(String),
    Retry,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub title: String,
    pub detail: String,
    pub remedy: Remedy,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Waiting {
    No,
    Yet,
    Slow,
}

/// What came of going to a date.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reached {
    Shown,
    /// There is nothing before.
    Short,
    Far,
    Failed,
}

type Series = HashMap<String, Arc<Vec<Bar>>>;

/// What indicators read beyond the chart's own bars.
#[derive(Default)]
struct Beside {
    derivatives: Mutex<HashMap<Derivative, Arc<Vec<Point>>>>,
    fundamentals: Mutex<Option<Arc<Vec<Fundamentals>>>>,
    higher: Mutex<HashMap<Interval, Arc<Vec<Bar>>>>,
    series: Mutex<Series>,
}

impl Outside for Beside {
    fn derivatives(&self, kind: Derivative) -> Arc<Vec<Point>> {
        lock(&self.derivatives).get(&kind).cloned().unwrap_or_default()
    }

    fn fundamentals(&self) -> Arc<Vec<Fundamentals>> {
        lock(&self.fundamentals).clone().unwrap_or_default()
    }

    fn history(&self, interval: Interval) -> Option<Arc<Vec<Bar>>> {
        lock(&self.higher).get(&interval).cloned()
    }

    fn series(&self, key: &str) -> Option<Arc<Vec<Bar>>> {
        lock(&self.series).get(key).cloned()
    }
}

fn merge(list: &mut Vec<Bar>, bar: Bar) {
    match list.last_mut() {
        Some(last) if last.time == bar.time => *last = bar,
        Some(last) if last.time > bar.time => {}
        _ => list.push(bar),
    }
}

/// Bars a script asks for beside those of the chart.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Asked {
    pub(crate) of: ChartOf,
    /// How much further back than the chart it has to begin.
    pub(crate) warm_up: Time,
    pub(crate) most: usize,
}

struct Gathered {
    asked: Asked,
    from: Time,
    _following: Following,
}

/// What is fetched and followed for the symbol that is on the chart. It all ends when that changes.
#[derive(Default)]
struct Followed {
    live: Following,
    extended: Following,
    footprint: Following,
    liquidations: Following,
    funding: Following,
    book: Following,
    comparisons: Vec<Following>,
}

pub struct Pane {
    pub id: u64,
    pub settings: PaneSettings,
    pub chart: Chart,
    /// The chart's marks: its bars, and what follows the pointer over them.
    pub base: Canvas,
    pub top: Canvas,
    pub status: Status,
    pub sessions: Option<Vec<Session>>,
    pub failure: Option<Failure>,
    pub waiting: Waiting,
    pub replay: Option<Replay>,
    /// Which strategy is told of under the chart, by its study.
    pub strategy: Option<String>,
    /// Goes up with each load, so that answers to an earlier one are told apart.
    pub(crate) turn: u64,
    unwanted: Unwanted,
    followed: Followed,
    beside: Arc<Beside>,
    /// What the bars on the chart are of, once they are there.
    shown: Option<ChartOf>,
    loading: HashSet<Loading>,
    history_ended: bool,
    /// Bars that came while the ones missed before them are fetched.
    held_back: Option<Option<Bar>>,
    /// The interval picked before a symbol without it put another in its place.
    picked: Option<Interval>,
    priced_day: i64,
    bar_ms: Time,
    retry: Duration,
    is_retrying: bool,
    going_to: Option<Time>,
    /// The time to come back to once an interval picked while scrolled back has loaded.
    place: Option<Time>,
    inside: HashMap<String, Gathered>,
    inside_key: String,
    /// Those told of since the symbol came on the chart.
    liquidations: Vec<Liquidation>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Loading {
    History,
    Derivative(Derivative),
    Fundamentals,
    Higher(Interval),
}

impl Pane {
    pub fn new(id: u64, settings: PaneSettings, fonts: &Arc<Fonts>, defs: Arc<dyn Defs>, mail: &Mail) -> Pane {
        let waker = mail.clone();
        let wake = move || {
            waker.post(move |app| {
                if let Some(pane) = app.pane_mut(id) {
                    pane.chart.poll();
                }
            });
        };
        let mut chart = Chart::new(fonts.clone(), defs, Arc::new(wake));
        chart.set_box_size(settings.box_size);
        chart.set_style(settings.style);
        chart.set_mode(settings.mode);
        chart.flip(settings.is_flipped);
        chart.set_interval(settings.interval);
        chart.set_studies(settings.studies.clone());
        Pane {
            id,
            settings,
            chart,
            base: Canvas::new(fonts.clone()),
            top: Canvas::new(fonts.clone()),
            status: Status::Connecting,
            sessions: None,
            failure: None,
            waiting: Waiting::No,
            replay: None,
            strategy: None,
            turn: 0,
            unwanted: Unwanted::default(),
            followed: Followed::default(),
            beside: Arc::default(),
            shown: None,
            loading: HashSet::new(),
            history_ended: false,
            held_back: None,
            picked: None,
            priced_day: 0,
            bar_ms: 1000,
            retry: RETRY,
            is_retrying: false,
            going_to: None,
            place: None,
            inside: HashMap::new(),
            inside_key: String::new(),
            liquidations: Vec::new(),
        }
    }

    pub fn symbol(&self) -> &str {
        &self.settings.symbol
    }

    pub fn has_older(&self) -> bool {
        !self.is_replaying() && !self.history_ended
    }

    pub fn is_replaying(&self) -> bool {
        self.replay.is_some()
    }

    pub fn takes_dividends(&self) -> bool {
        self.settings.dividends && market_of(self.symbol()) == Market::Us
    }

    pub fn has_extended_hours(&self) -> bool {
        self.sessions.is_some() && is_intraday(self.settings.interval)
    }

    /// The bars this chart is of, or those of another symbol or interval seen the same way.
    pub fn chart_of(&self, symbol: &str, interval: Interval) -> ChartOf {
        ChartOf {
            symbol: symbol.to_string(),
            interval,
            regular_hours: !self.settings.extended_hours,
            dividends: self.takes_dividends(),
        }
    }

    pub fn of(&self) -> ChartOf {
        self.chart_of(self.symbol(), self.settings.interval)
    }

    pub fn setup(&self) -> Setup {
        let symbol = self.settings.symbol.clone();
        let own = symbol.clone();
        let interval = self.settings.interval;
        Setup {
            interval_ms: if interval.is_ticks() { self.bar_ms } else { interval.ms() },
            zone: market_zone(&symbol),
            symbol,
            regular_hours: !self.settings.extended_hours,
            day_of: Some(Arc::new(move |t| market_day(&own, t))),
            outside: self.beside.clone(),
        }
    }

    pub fn last_price(&self) -> Option<f64> {
        self.chart.bars().last().map(|c| c.close)
    }

    /// What its bars and what they are of come to, to keep for the next time.
    pub fn open_chart(&self) -> Option<(&ChartOf, &[Bar])> {
        self.shown.as_ref().filter(|_| !self.is_replaying()).map(|of| (of, self.chart.bars()))
    }

    pub fn zone(&self, choice: ZoneChoice) -> Zone {
        match choice {
            ZoneChoice::Local => Zone::local(),
            ZoneChoice::Utc => Zone::named("UTC"),
            ZoneChoice::Exchange if market_zone(self.symbol()) == MarketZone::NewYork => {
                Zone::named("America/New_York")
            }
            ZoneChoice::Exchange => Zone::named("UTC"),
        }
    }

    /// When the bar that began at a time closes, told by a chart that counts down.
    fn bar_close(&self) -> BarClose {
        let (interval, extended) = (self.settings.interval, self.settings.extended_hours);
        let zone = market_zone(self.symbol());
        let sessions = self.sessions.clone();
        Box::new(move |time| {
            if interval.is_ticks() {
                return None;
            }
            let ms = interval.ms();
            let Some(sessions) = &sessions else {
                // Some months are longer than their usual length and some shorter, so aim for the middle of the next.
                let is_long = ms >= 7 * DAY;
                return Some(if is_long { interval.start(time + ms + 3 * DAY, zone) } else { time + ms });
            };
            let session = sessions.iter().find(|s| s.post_close > time)?;
            let opens = if extended { session.night_open } else { session.pre_open };
            if opens > time + ms || ms > DAY {
                return None;
            }
            if ms == DAY {
                return Some(session.close);
            }
            Some((time + ms).min(if extended { session.post_close } else { session.close }))
        })
    }

    pub fn count_down(&mut self, is_on: bool) {
        let close = (is_on && !self.is_replaying()).then(|| self.bar_close());
        self.chart.set_bar_close(close);
    }

    pub fn note_market(&mut self) {
        let is_holiday = self.sessions.as_ref().is_some_and(|s| market_state(s, now()).holiday);
        self.chart.set_market_note(is_holiday.then(|| "Holiday".to_string()));
    }

    fn title(&self) -> (String, String) {
        let symbol = Symbol::read(self.symbol());
        let label = self.settings.interval.label();
        if let Some(index) = index_info(self.symbol()) {
            return (format!("{} · {} · {label}", index.alias, index.note()), index.alias.to_string());
        }
        let ticker = symbol.ticker.to_string();
        let title = if symbol.market == Market::Us {
            let paid = if self.takes_dividends() { " · Dividend-adjusted" } else { "" };
            format!("{ticker} · {} · {label}{paid}", symbol.exchange)
        } else {
            format!("{ticker} · {label}")
        };
        (title, ticker)
    }

    fn today(&self) -> i64 {
        market_day(self.symbol(), now())
    }

    /// The strategy that is told of, among those on the chart.
    pub fn shown_strategy(&self) -> Option<&tickr_chart::running::Active> {
        let has_report = |a: &&tickr_chart::running::Active| a.runner.showing.report.is_some();
        let mut all = self.chart.running().all.iter().filter(has_report);
        let own = self.strategy.as_ref().and_then(|uid| all.clone().find(|a| a.own.uid == *uid));
        own.or_else(|| all.next())
    }

    /// Puts what was found about a kind of figure between what was known before and after it.
    fn put_points(&self, kind: Derivative, (from, to): (Time, Time), points: Vec<Point>) {
        let mut all = lock(&self.beside.derivatives);
        let held = all.get(&kind).cloned().unwrap_or_default();
        let before = held.iter().filter(|p| p.time < from).copied();
        let after = held.iter().filter(|p| p.time > to).copied();
        let joined = before.chain(points).chain(after).collect();
        all.insert(kind, Arc::new(joined));
    }
}

/// The pairs of chart and smaller bars a strategy's orders are filled along. A chart between two takes the smaller.
const MAGNIFIED: [(&str, &str); 12] = [
    ("1s", "1s"),
    ("30s", "5s"),
    ("1m", "10s"),
    ("5m", "30s"),
    ("10m", "1m"),
    ("15m", "2m"),
    ("30m", "5m"),
    ("1h", "10m"),
    ("4h", "30m"),
    ("1d", "1h"),
    ("3d", "4h"),
    ("1w", "1d"),
];

/// Which bars a script means by a key: a shorter interval of the chart, or another symbol.
pub(crate) fn asked_for(markets: &Markets, charts: &Charts, key: &str, chart: &ChartOf) -> Option<Asked> {
    let supports = |symbol: &str, interval: Interval| markets.supports(symbol, interval);
    let ms = chart.interval.ms();
    if key == MAGNIFIER {
        let pairs = MAGNIFIED.map(|(bar, inside)| (Interval::exact(bar), Interval::exact(inside)));
        let at = pairs.iter().filter(|(bar, _)| bar.is_some_and(|b| b.ms() <= ms)).count().saturating_sub(1);
        let fits = |i: &Interval| i.ms() < ms && supports(&chart.symbol, *i);
        let interval = pairs[at..].iter().filter_map(|(_, inside)| *inside).find(fits)?;
        let regular_hours = chart.regular_hours || !is_intraday(chart.interval);
        let of = ChartOf { interval, regular_hours, ..chart.clone() };
        return Some(Asked { of, warm_up: 0, most: MOST_INSIDE });
    }
    let (symbol, frame) = key.rsplit_once('|').map_or((None, key), |(symbol, frame)| (Some(symbol), frame));
    let asked = if frame.is_empty() { chart.interval } else { Interval::pine(frame)? };
    let most = INSIDE_PAGES * PAGE;
    let Some(symbol) = symbol else {
        let fits = asked.ms() < ms && supports(&chart.symbol, asked);
        let of = ChartOf { interval: asked, ..chart.clone() };
        return fits.then_some(Asked { of, warm_up: 0, most });
    };
    let symbol = pine_symbol(symbol)?;
    let interval = charts.served(&symbol, asked);
    supports(&symbol, interval).then_some(())?;
    let warm_up = PAGE as Time * interval.ms();
    Some(Asked { of: ChartOf { symbol, interval, ..chart.clone() }, warm_up, most })
}

/// The newest bars of what is asked for, back to a time as far as there may be so many.
fn load_inside(feed: &dyn Feed, asked: &Asked, from: Time, unwanted: &Unwanted) -> Vec<Bar> {
    let of = &asked.of;
    let span = ((now() - from) / of.interval.ms()) as usize + 2;
    let limit = span.clamp(PAGE, INSIDE_PAGES * PAGE).min(asked.most);
    let (regular_hours, dividends, unwanted) = (of.regular_hours, of.dividends, unwanted.clone());
    let ask = Ask { limit: Some(limit), regular_hours, dividends, unwanted, ..Ask::default() };
    let bars = feed.bars(&of.symbol, of.interval, &ask).unwrap_or_default();
    let count = bars.len();
    let kept: Vec<Bar> = bars.into_iter().filter(|c| c.time >= from).collect();
    let Some(first) = kept.first().filter(|first| kept.len() == count && first.time > from) else {
        return kept;
    };
    let mut older = older_inside(feed, asked, (from, first.time - 1), kept.len(), &ask.unwanted);
    older.extend(kept);
    older
}

fn older_inside(feed: &dyn Feed, asked: &Asked, range: (Time, Time), held: usize, unwanted: &Unwanted) -> Vec<Bar> {
    let most = asked.most.saturating_sub(held);
    let from = range.0.max(range.1 - most as Time * asked.of.interval.ms());
    if most == 0 {
        return Vec::new();
    }
    load_range(feed, &asked.of, (from, range.1), &Limits { most: None, unwanted: unwanted.clone() }, &|_| {})
        .unwrap_or_default()
}

impl App {
    pub fn pane_mut(&mut self, id: u64) -> Option<&mut Pane> {
        self.panes.iter_mut().find(|p| p.id == id)
    }

    pub fn pane(&self, id: u64) -> Option<&Pane> {
        self.panes.iter().find(|p| p.id == id)
    }

    /// Does something with a pane if it still shows what it did at that turn.
    pub(crate) fn at_turn(&mut self, id: u64, turn: u64) -> Option<&mut Pane> {
        self.pane_mut(id).filter(|p| p.turn == turn)
    }

    /// Keeps the bars of a chart that shows something else next.
    pub fn keep_bars(&self, id: u64) {
        if let Some((of, bars)) = self.pane(id).and_then(Pane::open_chart) {
            self.charts.keep(of, bars);
        }
    }

    pub fn set_symbol(&mut self, id: u64, symbol: &str) {
        self.keep_bars(id);
        let Some(pane) = self.pane_mut(id) else { return };
        if pane.settings.symbol != symbol {
            pane.settings.box_size = None;
            pane.liquidations.clear();
            pane.chart.set_box_size(None);
            pane.chart.cancel();
        }
        (pane.shown, pane.place) = (None, None);
        pane.settings.symbol = symbol.to_string();
        if let Some(picked) = pane.picked.take() {
            pane.settings.interval = picked;
        }
        self.persist();
        self.load(id, false);
    }

    pub fn set_interval(&mut self, id: u64, interval: Interval) {
        self.keep_bars(id);
        let Some(pane) = self.pane_mut(id) else { return };
        if pane.shown.is_some() {
            pane.place = pane.chart.held_time().filter(|_| !pane.is_replaying()).map(|t| t as Time);
        }
        pane.shown = None;
        pane.picked = None;
        pane.settings.interval = interval;
        self.persist();
        self.load(id, false);
    }

    pub fn set_style(&mut self, id: u64, style: Style) {
        let Some(pane) = self.pane_mut(id) else { return };
        pane.settings.style = style;
        pane.chart.set_style(style);
        self.persist();
        self.follow_footprint(id);
    }

    pub fn set_box_size(&mut self, id: u64, size: Option<f64>) {
        let Some(pane) = self.pane_mut(id) else { return };
        pane.settings.box_size = size;
        pane.chart.set_box_size(size);
        self.persist();
    }

    pub fn set_studies(&mut self, id: u64, mut all: Vec<Instance>) {
        keep_sourced(&mut all);
        let Some(pane) = self.pane_mut(id) else { return };
        pane.settings.studies.clone_from(&all);
        pane.chart.set_studies(all);
        self.persist();
        self.load_for_studies(id);
    }

    pub fn set_extended_hours(&mut self, id: u64, on: bool) {
        self.keep_bars(id);
        let Some(pane) = self.pane_mut(id) else { return };
        pane.settings.extended_hours = on;
        pane.shown = None;
        self.persist();
        self.load(id, false);
    }

    pub fn set_dividends(&mut self, id: u64, on: bool) {
        self.keep_bars(id);
        let Some(pane) = self.pane_mut(id) else { return };
        pane.settings.dividends = on;
        pane.shown = None;
        self.persist();
        self.load(id, false);
    }

    /// Tries again at once whatever waits to be tried again.
    pub fn retry(&mut self, id: u64) {
        if let Some(pane) = self.pane_mut(id) {
            pane.retry = RETRY;
            self.load(id, true);
        }
    }

    pub fn retry_all(&mut self) {
        let waiting: Vec<u64> = self.panes.iter().filter(|p| p.is_retrying).map(|p| p.id).collect();
        waiting.into_iter().for_each(|id| self.retry(id));
    }

    pub fn load(&mut self, id: u64, is_again: bool) {
        self.keep_bars(id);
        let Some(k) = self.panes.iter().position(|p| p.id == id) else { return };
        let served = {
            let own = &self.panes[k].settings;
            self.charts.served(&own.symbol, own.interval)
        };
        let settings = &self.settings;
        let pane = &mut self.panes[k];
        pane.turn += 1;
        pane.unwanted.give_up();
        pane.unwanted = Unwanted::default();
        pane.shown = None;
        pane.is_retrying = false;
        if !is_again {
            pane.retry = RETRY;
        }
        let has_changed = served != pane.settings.interval;
        if has_changed {
            pane.picked.get_or_insert(pane.settings.interval);
            pane.settings.interval = served;
        }
        pane.replay = None;
        let before = std::mem::take(&mut pane.followed);
        pane.inside.clear();
        pane.inside_key.clear();
        pane.beside = Arc::default();
        pane.loading.clear();
        (pane.history_ended, pane.held_back, pane.going_to) = (false, None, None);
        (pane.failure, pane.sessions) = (None, None);
        let zone = pane.zone(settings.zone);
        let chart = &mut pane.chart;
        chart.set_footprint(None, "");
        chart.set_extended(None);
        chart.set_zone(zone);
        chart.set_market_note(None);
        chart.set_sessions(Vec::new());
        chart.set_liquidations(None);
        chart.set_funding(None);
        chart.set_book_heat(None);
        chart.set_events(Vec::new());
        chart.set_source_change(None);
        chart.set_options(None, false);
        let (title, label) = pane.title();
        pane.chart.set_title(&title, &label);
        pane.chart.set_interval(pane.settings.interval);
        pane.count_down(settings.countdown);
        pane.status = Status::Connecting;
        pane.waiting = Waiting::No;
        let (of, turn, unwanted) = (pane.of(), pane.turn, pane.unwanted.clone());
        // Stopping may wait for a lock another thread holds while it calls here.
        drop(before);

        let early = self.charts.early(&of);
        if early.is_none() {
            let pane = &mut self.panes[k];
            let setup = pane.setup();
            pane.chart.set_bars(Vec::new(), setup);
        }
        let drawings = crate::settings::load_drawings(&self.store, &of.symbol);
        self.panes[k].chart.set_drawings(drawings);
        self.show_alerts_on(id);
        self.show_trades_on(id);
        if has_changed {
            self.persist();
        }
        if let Some(bars) = &early {
            self.show_bars(id, bars);
        }
        for (wait, waiting) in [(WAIT_NOTICE, Waiting::Yet), (SLOW_NOTICE, Waiting::Slow)] {
            self.later(wait, move |app| {
                if let Some(pane) = app.at_turn(id, turn).filter(|p| p.shown.is_none() && p.failure.is_none()) {
                    pane.waiting = waiting;
                }
            });
        }
        let charts = self.charts.clone();
        let is_early = early.is_some();
        self.mail.ask(move || charts.latest(&of, &unwanted), move |app, found| app.loaded(id, turn, is_early, found));
        self.symbol_shown(id);
    }

    fn loaded(&mut self, id: u64, turn: u64, is_early: bool, found: Result<Arc<Vec<Bar>>, FeedError>) {
        let Some(pane) = self.at_turn(id, turn) else { return };
        pane.waiting = Waiting::No;
        let found = found.and_then(|bars| {
            let none = || FeedError::new(Trouble::NotFound, "No data returned for this symbol.");
            if bars.is_empty() { Err(none()) } else { Ok(bars) }
        });
        match found {
            Ok(bars) => {
                if is_early {
                    self.catch_up(id, &bars);
                } else {
                    self.show_bars(id, &bars);
                }
                if let Some(pane) = self.pane_mut(id) {
                    pane.place = None;
                }
                self.follow_live(id);
            }
            // What was shown at first is better than nothing.
            Err(_) if is_early => self.follow_live(id),
            Err(e) => {
                let symbol = pane.settings.symbol.clone();
                let index_needs_stocks = index_info(&symbol).is_some_and(|i| i.etf.is_some());
                let stocks = self.markets.stocks.clone();
                let needs_stocks = market_of(&symbol) == Market::Us || index_needs_stocks;
                self.mail.ask(
                    move || needs_stocks.then(|| stocks.problem()).flatten(),
                    move |app, problem| {
                        let needs_keys = problem.filter(|p| p.needs_keys).map(|p| p.message);
                        app.load_failed(id, turn, &e, needs_keys);
                    },
                );
            }
        }
    }

    fn load_failed(&mut self, id: u64, turn: u64, e: &FeedError, needs_keys: Option<String>) {
        let Some(pane) = self.at_turn(id, turn) else { return };
        let ticker = ticker_of(pane.symbol()).to_string();
        let interval = pane.settings.interval;
        let is_offline = e.kind == Trouble::Network;
        pane.status = if is_offline { Status::Closed } else { Status::Unavailable };
        if let Some(message) = needs_keys {
            let title = format!("{ticker} needs US stock data");
            pane.failure = Some(Failure { title, detail: message, remedy: Remedy::ConnectStocks });
            return;
        }
        if e.kind == Trouble::NotFound {
            pane.failure = Some(Failure {
                title: format!("{ticker} isn't available"),
                detail: format!("There's no {interval} data for this symbol. Check the spelling or pick another one."),
                remedy: Remedy::Search(ticker),
            });
            return;
        }
        let (title, detail) = if is_offline {
            ("Can't reach the market data".to_string(), "Check your connection.".to_string())
        } else {
            (format!("Couldn't load {ticker}"), e.message.clone())
        };
        let detail = format!("{detail} Retrying automatically…");
        pane.failure = Some(Failure { title, detail, remedy: Remedy::Retry });
        pane.is_retrying = true;
        let wait = pane.retry;
        pane.retry = (pane.retry * 2).min(LONGEST_RETRY);
        self.later(wait, move |app| {
            if app.at_turn(id, turn).is_some() {
                app.load(id, true);
            }
        });
    }

    /// Puts bars on a chart and fetches all that goes with them.
    fn show_bars(&mut self, id: u64, bars: &Arc<Vec<Bar>>) {
        let shows = (self.settings.liquidations, self.settings.order_book, self.settings.events);
        let Some(pane) = self.pane_mut(id) else { return };
        let (Some(first), Some(last)) = (bars.first(), bars.last()) else { return };
        (pane.waiting, pane.failure, pane.history_ended) = (Waiting::No, None, false);
        pane.bar_ms = ((last.time - first.time) / bars.len() as Time).max(1000);
        let setup = pane.setup();
        pane.chart.set_bars(bars.to_vec(), setup);
        pane.shown = Some(pane.of());
        pane.priced_day = pane.today();
        let turn = pane.turn;
        self.follow_footprint(id);
        self.follow_liquidations(id, shows.0);
        self.follow_funding(id);
        self.follow_book(id, shows.1);
        self.load_comparisons(id);
        self.load_sessions(id);
        self.load_events(id, shows.2);
        self.load_source_change(id);
        self.load_for_studies(id);
        self.sync_options(id);
        self.refresh_derivatives(id, turn);
        self.keep_place(id);
        self.symbol_shown(id);
    }

    /// Comes back to the time that was in sight before the interval changed.
    fn keep_place(&mut self, id: u64) {
        let Some(pane) = self.pane_mut(id) else { return };
        let Some(time) = pane.place else { return };
        if (now() - time) / pane.bar_ms > MOST_TO_PLACE {
            pane.place = None;
            let day = tickr_base::zone::format_time(time, "MMM d, yyyy", &Zone::local());
            let words =
                format!("{day} is too far back for {}. Go to date can load it.", pane.settings.interval.label());
            self.toast("Showing the newest bars", &words);
            return;
        }
        self.go_to(id, time);
    }

    fn catch_up(&mut self, id: u64, recent: &Arc<Vec<Bar>>) {
        let Some(pane) = self.pane_mut(id) else { return };
        let held = pane.chart.bars();
        let is_apart = held.last().zip(recent.first()).is_none_or(|(last, first)| first.time > last.time);
        if is_apart || pane.settings.interval.is_ticks() || tickr_client::charts::is_rescaled(held, recent) {
            self.show_bars(id, recent);
            return;
        }
        let from = held.last().map_or(0, |last| last.time);
        recent.iter().filter(|c| c.time >= from).for_each(|c| pane.chart.update(*c));
    }

    fn follow_live(&mut self, id: u64) {
        let Some(pane) = self.pane(id) else { return };
        let (of, turn) = (pane.of(), pane.turn);
        let seed = pane.chart.bars().last().copied();
        let start = Start { seed, regular_hours: of.regular_hours, dividends: of.dividends };
        let heard = self.mail.gather(move |app, all: Vec<Live>| {
            all.into_iter().for_each(|live| app.heard(id, turn, live));
        });
        let following = self.markets.follow(&of.symbol, of.interval, start, Arc::new(heard));
        if let Some(pane) = self.pane_mut(id) {
            pane.followed.live = following;
        }
    }

    fn heard(&mut self, id: u64, turn: u64, live: Live) {
        let Some(pane) = self.at_turn(id, turn) else { return };
        match live {
            Live::State(link) => {
                pane.status = match link {
                    Link::Connecting => Status::Connecting,
                    Link::Open => Status::Open,
                    Link::Closed => Status::Closed,
                };
            }
            Live::Gap => {
                if !pane.is_replaying() {
                    self.load(id, false);
                }
            }
            Live::Bar(bar) => self.live_bar(id, bar),
        }
    }

    fn live_bar(&mut self, id: u64, bar: Bar) {
        let Some(pane) = self.pane_mut(id).filter(|p| !p.is_replaying()) else { return };
        if let Some(held) = &mut pane.held_back {
            *held = Some(bar);
            return;
        }
        let interval = pane.settings.interval;
        let last = pane.chart.bars().last().map_or(bar.time, |c| c.time);
        let missing = (bar.time - last) as f64 / interval.ms() as f64;
        if !matches!(interval.unit, Unit::Month | Unit::Tick) && missing > 1.5 {
            if market_of(pane.symbol()) == Market::Crypto && missing > (PAGE - 10) as f64 {
                self.load(id, false);
            } else {
                self.fill_gap(id, bar);
            }
            return;
        }
        if pane.takes_dividends() && pane.priced_day != pane.today() {
            pane.priced_day = pane.today();
            self.fill_gap(id, bar);
            return;
        }
        pane.chart.update(bar);
    }

    /// Fetches the bars missed before a live one. The live price is shown whatever the history says, as just after the
    /// open that has no bar for the new day yet.
    fn fill_gap(&mut self, id: u64, live: Bar) {
        let Some(pane) = self.pane_mut(id) else { return };
        pane.held_back = Some(Some(live));
        let (of, turn, unwanted) = (pane.of(), pane.turn, pane.unwanted.clone());
        let feed = self.markets.clone();
        let (regular_hours, dividends) = (of.regular_hours, of.dividends);
        let ask = Ask { regular_hours, dividends, unwanted, ..Ask::latest(PAGE) };
        self.mail.ask(
            move || feed.bars(&of.symbol, of.interval, &ask),
            move |app, found| {
                let Some(pane) = app.at_turn(id, turn) else { return };
                let held = pane.held_back.take().flatten();
                let symbol = pane.settings.symbol.clone();
                match found {
                    Ok(recent)
                        if pane.takes_dividends() && tickr_client::charts::is_rescaled(pane.chart.bars(), &recent) =>
                    {
                        pane.shown = None;
                        app.charts.forget(&symbol);
                        app.load(id, false);
                        return;
                    }
                    Ok(recent) => recent.into_iter().for_each(|c| pane.chart.update(c)),
                    Err(_) => app.later(GAP_RETRY, move |app| {
                        if let Some(pane) = app.at_turn(id, turn) {
                            pane.shown = None;
                            app.charts.forget(&symbol);
                            app.load(id, false);
                        }
                    }),
                }
                if let (Some(pane), Some(bar)) = (app.at_turn(id, turn), held) {
                    pane.chart.update(bar);
                }
            },
        );
    }

    /// Loads a page of bars before those there are.
    pub fn load_history(&mut self, id: u64) {
        self.load_older(id, PAGE, None);
    }

    fn load_older(&mut self, id: u64, count: usize, since: Option<Time>) {
        let Some(pane) = self.pane_mut(id) else { return };
        let first = pane.chart.bars().first().map(|c| c.time);
        let Some(first) = first.filter(|_| !pane.is_replaying() && !pane.history_ended && pane.shown.is_some()) else {
            return;
        };
        if !pane.loading.insert(Loading::History) {
            return;
        }
        let (of, turn, unwanted) = (pane.of(), pane.turn, pane.unwanted.clone());
        let feed = self.markets.clone();
        let (end, regular_hours, dividends) = (Some(first - 1), of.regular_hours, of.dividends);
        let ask = Ask { end, since, regular_hours, dividends, unwanted, ..Ask::latest(count) };
        self.mail.ask(
            move || feed.bars(&of.symbol, of.interval, &ask),
            move |app, found| app.history_loaded(id, turn, (first, count), found),
        );
    }

    fn history_loaded(
        &mut self,
        id: u64,
        turn: u64,
        (first, count): (Time, usize),
        found: Result<Vec<Bar>, FeedError>,
    ) {
        let Some(pane) = self.at_turn(id, turn) else { return };
        let Ok(older) = found else {
            self.reach_date(id, true);
            self.later(Duration::from_secs(5), move |app| {
                if let Some(pane) = app.at_turn(id, turn) {
                    pane.loading.remove(&Loading::History);
                }
            });
            return;
        };
        pane.loading.remove(&Loading::History);
        let Some(oldest) = older.first().map(|c| c.time) else {
            pane.history_ended = true;
            self.reach_date(id, false);
            return;
        };
        pane.chart.prepend(older);
        self.load_derivatives(id, Some((oldest, first - 1)));
        self.watch_inside(id);
        if self.pane(id).is_some_and(|p| p.sessions.is_some()) {
            self.load_sessions(id);
        }
        self.load_compared_history(id, oldest, count);
        self.reach_date(id, false);
    }

    /// Goes to a date, loading bars until it is there.
    pub fn go_to(&mut self, id: u64, time: Time) {
        if let Some(pane) = self.pane_mut(id) {
            pane.going_to = Some(time);
            self.reach_date(id, false);
        }
    }

    fn reach_date(&mut self, id: u64, has_failed: bool) {
        let Some(pane) = self.pane_mut(id) else { return };
        let Some(time) = pane.going_to else { return };
        let bars = pane.chart.bars();
        let Some(first) = bars.first().map(|c| c.time) else { return };
        let is_enough = bars.len() >= MOST_TO_DATE;
        if first > time && !pane.history_ended && !is_enough && !has_failed {
            // All of it at once, as pages are loaded side by side.
            let missing = ((first - time) as f64 / pane.bar_ms as f64 * 1.1).ceil() as usize;
            let count = missing.min(MOST_TO_DATE - bars.len()).max(PAGE);
            self.load_older(id, count, Some(time));
            return;
        }
        pane.going_to = None;
        pane.chart.show_moment(time.max(first) as f64);
        let reached = if first <= time {
            Reached::Shown
        } else if pane.history_ended {
            Reached::Short
        } else if has_failed {
            Reached::Failed
        } else {
            Reached::Far
        };
        self.date_reached(first, reached);
    }

    fn load_sessions(&mut self, id: u64) {
        let Some(pane) = self.pane(id) else { return };
        let Some(first) = pane.chart.bars().first().map(|c| c.time) else { return };
        let (symbol, turn, feed) = (pane.settings.symbol.clone(), pane.turn, self.markets.clone());
        self.mail.ask(
            move || feed.sessions(&symbol, first, now() + 14 * DAY).ok().flatten(),
            move |app, sessions| {
                let counts_down = app.settings.countdown;
                let Some((pane, sessions)) = app.at_turn(id, turn).zip(sessions) else { return };
                let shown = if pane.settings.extended_hours { sessions.clone() } else { Vec::new() };
                pane.sessions = Some(sessions);
                pane.note_market();
                pane.chart.set_sessions(shown);
                pane.count_down(counts_down);
                app.follow_extended(id);
            },
        );
    }

    /// Follows what a stock trades for outside the hours its chart shows.
    fn follow_extended(&mut self, id: u64) {
        let Some(pane) = self.pane(id) else { return };
        if pane.has_extended_hours() && pane.settings.extended_hours {
            return;
        }
        let (symbol, turn) = (pane.settings.symbol.clone(), pane.turn);
        let heard = self.mail.gather(move |app, mut all: Vec<Ticker>| {
            let Some((pane, ticker)) = app.at_turn(id, turn).zip(all.pop()) else { return };
            let quote = pane.sessions.as_ref().and_then(|s| extended_quote(s, &ticker, now()));
            pane.chart.set_extended(quote.map(|q| ExtendedPrice {
                price: q.price,
                phase: match q.label {
                    "Pre-market" => Extended::Pre,
                    "Overnight" => Extended::Overnight,
                    _ => Extended::Post,
                },
                is_delayed: q.delayed,
            }));
        });
        let own = symbol.clone();
        let heard = move |t: Ticker| {
            if t.symbol == own {
                heard(t);
            }
        };
        let following = self.markets.tickers(&[symbol], Arc::new(heard));
        if let Some(pane) = self.pane_mut(id) {
            pane.followed.extended = following;
        }
    }

    pub fn load_events(&mut self, id: u64, is_on: bool) {
        let Some(pane) = self.pane_mut(id) else { return };
        if !is_on {
            pane.chart.set_events(Vec::new());
            return;
        }
        let (symbol, turn, markets) = (pane.settings.symbol.clone(), pane.turn, self.markets.clone());
        self.mail.ask(
            move || markets.events(&symbol),
            move |app, events: Vec<CompanyEvent>| {
                let is_on = app.settings.events;
                if let Some(pane) = app.at_turn(id, turn).filter(|_| is_on) {
                    pane.chart.set_events(events);
                }
            },
        );
    }

    fn load_source_change(&mut self, id: u64) {
        let Some(pane) = self.pane(id) else { return };
        let (symbol, turn, feed) = (pane.settings.symbol.clone(), pane.turn, self.markets.clone());
        self.mail.ask(
            move || feed.source_change(&symbol).ok().flatten(),
            move |app, change| {
                if let Some(pane) = app.at_turn(id, turn) {
                    pane.chart.set_source_change(change.map(|(time, lines)| SourceChange { time, lines }));
                }
            },
        );
    }

    pub fn follow_footprint(&mut self, id: u64) {
        let Some(pane) = self.pane_mut(id) else { return };
        let before = std::mem::take(&mut pane.followed.footprint);
        drop(before);
        let first = pane.chart.bars().first().map(|c| c.time);
        let (Style::Footprint, Some(first)) = (pane.settings.style, first) else {
            pane.chart.set_footprint(None, "");
            return;
        };
        let (symbol, interval, turn) = (pane.settings.symbol.clone(), pane.settings.interval, pane.turn);
        if interval.is_ticks() || market_of(&symbol) != Market::Crypto {
            const NOTE: &str = "Footprints need a time interval and every trade, which only crypto pairs have here";
            pane.chart.set_footprint(None, NOTE);
            return;
        }
        let heard = self.mail.gather(move |app, mut all: Vec<Footprint>| {
            if let Some((pane, footprint)) = app.at_turn(id, turn).zip(all.pop()) {
                pane.chart.set_footprint(Some(footprint), "");
            }
        });
        let on = move |p: &tickr_feed::prints::Prints| {
            heard(Footprint {
                step: p.step,
                bars: p.bars.iter().map(|(time, levels)| (*time, levels.clone())).collect(),
                from: p.from,
                start: p.start,
                loading: p.is_loading,
            });
        };
        let following = follow_prints(&symbol, interval, first, Arc::new(on));
        if let Some(pane) = self.pane_mut(id) {
            pane.followed.footprint = following;
        }
    }

    pub fn follow_liquidations(&mut self, id: u64, is_on: bool) {
        let Some(pane) = self.pane_mut(id) else { return };
        let before = std::mem::take(&mut pane.followed.liquidations);
        drop(before);
        let (symbol, interval, turn) = (pane.settings.symbol.clone(), pane.settings.interval, pane.turn);
        pane.chart.set_liquidations(None);
        if !is_on || interval.is_ticks() || market_of(&symbol) != Market::Crypto {
            pane.liquidations.clear();
            return;
        }
        if !pane.liquidations.is_empty() {
            let mut bars = Liquidations::new();
            pane.liquidations.iter().for_each(|l| add_liquidation(&mut bars, l, interval));
            pane.chart.set_liquidations(Some(bars));
        }
        let heard = self.mail.gather(move |app, all: Vec<Liquidation>| {
            let Some(pane) = app.at_turn(id, turn) else { return };
            if pane.liquidations.len() >= MOST_LIQUIDATIONS {
                pane.liquidations.drain(..MOST_LIQUIDATIONS / 2);
            }
            pane.chart.add_liquidations(&all);
            pane.liquidations.extend(all);
        });
        let on = move |time, price, quantity, is_long| heard(Liquidation { time, price, quantity, is_long });
        let following = follow_liquidations(&symbol, on).unwrap_or_default();
        if let Some(pane) = self.pane_mut(id) {
            pane.followed.liquidations = following;
        }
    }

    fn follow_funding(&mut self, id: u64) {
        let Some(pane) = self.pane(id) else { return };
        if market_of(pane.symbol()) != Market::Crypto {
            return;
        }
        let turn = pane.turn;
        let heard = self.mail.gather(move |app, mut all: Vec<Funding>| {
            if let Some((pane, funding)) = app.at_turn(id, turn).zip(all.pop()) {
                pane.chart.set_funding(Some(funding));
            }
        });
        let following = follow_funding(pane.symbol(), move |rate, next| heard(Funding { rate, next }));
        if let Some(pane) = self.pane_mut(id) {
            pane.followed.funding = following.unwrap_or_default();
        }
    }

    pub fn follow_book(&mut self, id: u64, is_on: bool) {
        let Some(pane) = self.pane_mut(id) else { return };
        let before = std::mem::take(&mut pane.followed.book);
        drop(before);
        pane.chart.set_book_heat(None);
        let (symbol, interval, turn) = (pane.settings.symbol.clone(), pane.settings.interval, pane.turn);
        if !is_on || interval.is_ticks() || market_of(&symbol) != Market::Crypto {
            return;
        }
        let heard = self.mail.gather(move |app, all: Vec<OrderBook>| {
            let Some(pane) = app.at_turn(id, turn) else { return };
            all.iter().for_each(|book| pane.chart.add_book(book));
        });
        let on = move |news: DepthNews| {
            if let DepthNews::Book(d) = news {
                let (bids, asks) = (d.bids.levels().collect(), d.asks.levels().collect());
                heard(OrderBook { time: d.time, bids, asks });
            }
        };
        let following = follow_depth(&symbol, false, Arc::new(on));
        if let Some(pane) = self.pane_mut(id) {
            pane.followed.book = following;
        }
    }

    /// Fetches whatever the indicators on a chart read beyond its own bars.
    pub fn load_for_studies(&mut self, id: u64) {
        self.load_derivatives(id, None);
        self.load_fundamentals(id);
        self.load_higher(id);
        self.watch_inside(id);
    }

    fn needs(&self, id: u64) -> Vec<Needs> {
        let studies = self.pane(id).map_or(&[][..], |p| &p.settings.studies);
        studies.iter().filter_map(|i| self.scripts.find(&i.id)).map(|d| d.needs).collect()
    }

    /// Fetches the futures' figures that indicators read: all of them, or those of a range where some are known.
    fn load_derivatives(&mut self, id: u64, range: Option<(Time, Time)>) {
        let needs = self.needs(id);
        for kind in [Derivative::Funding, Derivative::OpenInterest, Derivative::LongShort] {
            if !needs.iter().any(|n| matches!(n, Needs::Derivative(k) if *k == kind)) {
                continue;
            }
            let Some(pane) = self.pane_mut(id) else { return };
            let Some(first) = pane.chart.bars().first().map(|c| c.time) else { return };
            let is_known = lock(&pane.beside.derivatives).contains_key(&kind);
            let (from, to) = match range {
                Some(range) if is_known => range,
                None if is_known => continue,
                _ => (first, Time::MAX),
            };
            if !is_known && !pane.loading.insert(Loading::Derivative(kind)) {
                continue;
            }
            let (symbol, interval, turn) = (pane.settings.symbol.clone(), pane.settings.interval, pane.turn);
            self.mail.ask(
                move || derivatives(&symbol, kind, interval, (from, to.min(now())), now()).ok(),
                move |app, points| {
                    let Some(pane) = app.at_turn(id, turn) else { return };
                    pane.loading.remove(&Loading::Derivative(kind));
                    if let Some(points) = points {
                        pane.put_points(kind, (from, to), points);
                        pane.chart
                            .refresh_studies(|a| matches!(a.runner.def().needs, Needs::Derivative(k) if k == kind));
                    }
                },
            );
        }
    }

    /// Fetches the newest of those figures once a minute.
    fn refresh_derivatives(&mut self, id: u64, turn: u64) {
        self.later(DERIVATIVES_REFRESH, move |app| {
            let Some(pane) = app.at_turn(id, turn) else { return };
            let last = pane.chart.bars().last().map(|c| c.time - pane.settings.interval.ms());
            if let Some(from) = last {
                app.load_derivatives(id, Some((from, Time::MAX)));
            }
            app.refresh_derivatives(id, turn);
        });
    }

    fn load_fundamentals(&mut self, id: u64) {
        if !self.needs(id).iter().any(|n| matches!(n, Needs::Fundamentals)) {
            return;
        }
        let markets = self.markets.clone();
        let Some(pane) = self.pane_mut(id) else { return };
        if lock(&pane.beside.fundamentals).is_some() || !pane.loading.insert(Loading::Fundamentals) {
            return;
        }
        let (symbol, turn) = (pane.settings.symbol.clone(), pane.turn);
        self.mail.ask(
            move || markets.fundamentals(&symbol).ok(),
            move |app, points| {
                let Some(pane) = app.at_turn(id, turn) else { return };
                pane.loading.remove(&Loading::Fundamentals);
                if let Some(points) = points {
                    *lock(&pane.beside.fundamentals) = Some(Arc::new(points));
                    pane.chart.refresh_studies(|a| matches!(a.runner.def().needs, Needs::Fundamentals));
                }
            },
        );
    }

    /// Fetches bars of longer intervals from before the chart begins, for indicators on those.
    fn load_higher(&mut self, id: u64) {
        let Some(pane) = self.pane(id) else { return };
        let Some(first) = pane.chart.bars().first().map(|c| c.time) else { return };
        let own = pane.settings.interval.ms();
        let wanted: HashSet<Interval> =
            pane.settings.studies.iter().filter_map(|i| i.timeframe).filter(|i| i.ms() > own).collect();
        for interval in wanted {
            let feed = self.markets.clone();
            let Some(pane) = self.pane_mut(id) else { return };
            if lock(&pane.beside.higher).contains_key(&interval) || !pane.loading.insert(Loading::Higher(interval)) {
                continue;
            }
            let (of, turn) = (pane.of(), pane.turn);
            let (regular_hours, dividends) = (of.regular_hours, of.dividends);
            let ask = Ask { end: Some(first - 1), regular_hours, dividends, ..Ask::latest(HIGHER_BARS) };
            self.mail.ask(
                move || feed.bars(&of.symbol, interval, &ask).ok(),
                move |app, bars| {
                    let Some(pane) = app.at_turn(id, turn) else { return };
                    pane.loading.remove(&Loading::Higher(interval));
                    if let Some(bars) = bars {
                        let bars = bars.into_iter().filter(|c| c.time < first).collect();
                        lock(&pane.beside.higher).insert(interval, Arc::new(bars));
                        pane.chart.refresh_studies(|a| a.own.timeframe == Some(interval));
                    }
                },
            );
        }
    }

    /// Fetches and follows the bars scripts on a chart ask for: smaller ones, or those of other symbols.
    pub fn watch_inside(&mut self, id: u64) {
        let Some(pane) = self.pane(id) else { return };
        let Some(first) = pane.chart.bars().first().map(|c| c.time) else { return };
        let (of, turn) = (pane.of(), pane.turn);
        let keys: HashSet<String> = pane.chart.running().all.iter().flat_map(|a| a.runner.asks()).collect();
        let mut wanted: Vec<(String, Asked)> = keys
            .into_iter()
            .filter_map(|key| Some((key.clone(), asked_for(&self.markets, &self.charts, &key, &of)?)))
            .collect();
        wanted.sort_by(|a, b| a.0.cmp(&b.0));
        let key = wanted.iter().map(|(key, _)| key.as_str()).collect::<Vec<&str>>().join(",");
        let Some(pane) = self.pane_mut(id) else { return };
        if key != pane.inside_key {
            pane.inside_key = key;
            let before = std::mem::take(&mut pane.inside);
            lock(&pane.beside.series).retain(|key, _| wanted.iter().any(|(own, _)| own == key));
            drop(before);
            for (key, asked) in wanted {
                self.open_inside(id, turn, key, asked, first);
            }
            return;
        }
        let further: Vec<(String, Time)> = pane
            .inside
            .iter()
            .map(|(key, held)| (key.clone(), first - held.asked.warm_up))
            .filter(|(key, from)| *from < pane.inside[key].from)
            .collect();
        further.into_iter().for_each(|(key, from)| self.reach_inside(id, turn, key, from));
    }

    fn open_inside(&mut self, id: u64, turn: u64, key: String, asked: Asked, first: Time) {
        let from = first - asked.warm_up;
        let own = key.clone();
        let heard = self.mail.gather(move |app, all: Vec<Live>| {
            let Some(pane) = app.at_turn(id, turn) else { return };
            let mut series = lock(&pane.beside.series);
            // Bars that come before the history does are in it then.
            let Some(held) = series.get_mut(&own) else { return };
            let list = Arc::make_mut(held);
            all.iter().for_each(|live| {
                if let Live::Bar(bar) = live {
                    merge(list, *bar);
                }
            });
            drop(series);
            pane.chart.retip();
        });
        let of = &asked.of;
        let start = Start { seed: None, regular_hours: of.regular_hours, dividends: of.dividends };
        let following = self.markets.follow(&of.symbol, of.interval, start, Arc::new(heard));
        let Some(pane) = self.pane_mut(id) else { return };
        pane.inside.insert(key.clone(), Gathered { asked: asked.clone(), from, _following: following });
        let unwanted = pane.unwanted.clone();
        let feed = self.markets.clone();
        self.mail.ask(
            move || load_inside(&*feed, &asked, from, &unwanted),
            move |app, bars| {
                let Some(pane) = app.at_turn(id, turn) else { return };
                lock(&pane.beside.series).insert(key.clone(), Arc::new(bars));
                pane.chart.refresh_studies(|a| a.runner.asks().contains(&key));
                app.watch_inside(id);
            },
        );
    }

    fn reach_inside(&mut self, id: u64, turn: u64, key: String, from: Time) {
        let feed = self.markets.clone();
        let Some(pane) = self.pane_mut(id) else { return };
        let Some(held) = lock(&pane.beside.series).get(&key).cloned() else { return };
        let Some(own) = pane.inside.get_mut(&key) else { return };
        own.from = from;
        let Some(first) = held.first().map(|c| c.time) else { return };
        let (asked, unwanted) = (own.asked.clone(), pane.unwanted.clone());
        let count = held.len();
        self.mail.ask(
            move || older_inside(&*feed, &asked, (from, first - 1), count, &unwanted),
            move |app, older| {
                let Some(pane) = app.at_turn(id, turn).filter(|_| !older.is_empty()) else { return };
                let mut series = lock(&pane.beside.series);
                if let Some(held) = series.get_mut(&key) {
                    let first = held.first().map_or(Time::MAX, |c| c.time);
                    let older = older.into_iter().filter(|c| c.time < first);
                    *held = Arc::new(older.chain(held.iter().copied()).collect());
                }
                drop(series);
                pane.chart.refresh_studies(|a| a.runner.asks().contains(&key));
            },
        );
    }

    pub fn add_comparison(&mut self, id: u64, symbol: &str) {
        let Some(pane) = self.pane_mut(id) else { return };
        if symbol == pane.symbol() || pane.settings.compared.iter().any(|c| c.symbol == symbol) {
            return;
        }
        pane.settings.compared.push(crate::settings::Compared { symbol: symbol.to_string(), hidden: false });
        pane.chart.set_mode(tickr_chart::scales::Mode::Percent);
        self.persist();
        self.load_comparisons(id);
    }

    pub fn remove_comparison(&mut self, id: u64, symbol: &str) {
        let Some(pane) = self.pane_mut(id) else { return };
        pane.settings.compared.retain(|c| c.symbol != symbol);
        self.persist();
        self.load_comparisons(id);
    }

    pub fn toggle_comparison(&mut self, id: u64, symbol: &str) {
        let Some(pane) = self.pane_mut(id) else { return };
        if let Some(own) = pane.settings.compared.iter_mut().find(|c| c.symbol == symbol) {
            own.hidden = !own.hidden;
            pane.chart.hide_comparison(symbol, own.hidden);
        }
        self.persist();
    }

    fn load_comparisons(&mut self, id: u64) {
        let Some(pane) = self.pane_mut(id) else { return };
        let before = std::mem::take(&mut pane.followed.comparisons);
        drop(before);
        let wanted = pane.settings.compared.clone();
        if wanted.is_empty() {
            pane.chart.set_comparisons(Vec::new());
            return;
        }
        let (of, turn) = (pane.of(), pane.turn);
        let feed = self.markets.clone();
        self.mail.ask(
            move || {
                let load = |c: &crate::settings::Compared| {
                    let (symbol, feed, of) = (c.symbol.clone(), feed.clone(), of.clone());
                    let (regular_hours, dividends) = (of.regular_hours, of.dividends);
                    let ask = Ask { regular_hours, dividends, ..Ask::latest(PAGE) };
                    move || (symbol.clone(), feed.bars(&symbol, of.interval, &ask))
                };
                tickr_feed::together(wanted.iter().map(load).collect())
            },
            move |app, found| app.compared(id, turn, found),
        );
    }

    fn compared(&mut self, id: u64, turn: u64, found: Vec<(String, Result<Vec<Bar>, FeedError>)>) {
        let mut all = Vec::new();
        let mut following = Vec::new();
        for (k, (symbol, bars)) in found.into_iter().enumerate() {
            let Some(pane) = self.at_turn(id, turn) else { return };
            let Some(own) = pane.settings.compared.iter().find(|c| c.symbol == symbol) else { continue };
            let label = ticker_of(&symbol).to_string();
            let of = pane.chart_of(&symbol, pane.settings.interval);
            let is_hidden = own.hidden;
            let bars = match bars {
                Ok(bars) => bars,
                Err(e) => {
                    self.toast(&format!("Couldn't compare {label}"), &e.message);
                    continue;
                }
            };
            let start = Start { seed: bars.last().copied(), regular_hours: of.regular_hours, dividends: of.dividends };
            let name = symbol.clone();
            let heard = self.mail.gather(move |app, live: Vec<Live>| {
                let Some(pane) = app.at_turn(id, turn) else { return };
                live.iter().for_each(|live| {
                    if let Live::Bar(bar) = live {
                        pane.chart.update_comparison(&name, *bar);
                    }
                });
            });
            following.push(self.markets.follow(&symbol, of.interval, start, Arc::new(heard)));
            let color = Color::rgb(COMPARE_COLORS[k % COMPARE_COLORS.len()]);
            all.push(Comparison::new(symbol, label, color, is_hidden, bars));
        }
        if let Some(pane) = self.at_turn(id, turn) {
            pane.chart.set_comparisons(all);
            pane.followed.comparisons = following;
        }
    }

    fn load_compared_history(&mut self, id: u64, back_to: Time, count: usize) {
        let Some(pane) = self.pane(id) else { return };
        let starts = pane.chart.comparisons().iter().filter_map(|c| Some((c.id.clone(), c.bars.first()?.time)));
        let starts: Vec<(String, Time)> = starts.filter(|(_, start)| *start > back_to).collect();
        let (of, turn) = (pane.of(), pane.turn);
        for (symbol, start) in starts {
            let (feed, name) = (self.markets.clone(), symbol.clone());
            let (end, regular_hours, dividends) = (Some(start - 1), of.regular_hours, of.dividends);
            let ask = Ask { end, since: Some(back_to), regular_hours, dividends, ..Ask::latest(count) };
            let interval = of.interval;
            self.mail.ask(
                move || feed.bars(&symbol, interval, &ask).unwrap_or_default(),
                move |app, older| {
                    if let Some(pane) = app.at_turn(id, turn).filter(|_| !older.is_empty()) {
                        pane.chart.prepend_comparison(&name, older);
                    }
                },
            );
        }
    }

    /// Saves what is drawn on a chart, and shows it on the others of its symbol.
    pub fn drawings_changed(&mut self, id: u64) {
        let Some(pane) = self.pane(id) else { return };
        let (symbol, drawings): (String, Vec<Drawing>) = (pane.settings.symbol.clone(), pane.chart.drawings().to_vec());
        crate::settings::save_drawings(&self.store, &symbol, &drawings);
        for other in self.panes.iter_mut().filter(|p| p.id != id && p.settings.symbol == symbol) {
            other.chart.set_drawings(drawings.clone());
        }
        self.follow_drawn_alerts(&symbol, &drawings);
        self.changed_settings();
    }
}
