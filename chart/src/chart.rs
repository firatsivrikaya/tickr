//! What a chart holds and how it changes. Drawing it is in `paint`, and what a person does to it in `hand`.

use crate::canvas::Measure;
use crate::drawing::{Drawing, Kind, Pointer, Style as DrawnStyle, Tool};
use crate::format::Clock;
use crate::hand::Hand;
use crate::layers::{BookHeat, Footprint, Liquidation, Liquidations, OrderBook, Tpo, add_liquidation};
use crate::look::{Look, Theme};
use crate::moments::{Vwap, align_closes, first_at};
use crate::options::OptionsLayer;
use crate::price_bars::{Builder, KagiLines, Style, heikin_ashi, usual_size};
use crate::running::Studies;
use crate::scales::{Mode, NARROWEST, PriceScale, TimeScale, WIDEST, clamp};
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Unit, Zone as MarketZone};
use tickr_base::number::{price_precision, round};
use tickr_base::session::Session;
use tickr_base::zone::Zone;
use tickr_market::phase::Extended;
use tickr_study::color::Color;
use tickr_study::def::Setup;
use tickr_study::instance::{Defs, Instance};
use tickr_study::profile::VolumeProfile;

const FOOTPRINT_WIDEST: f64 = 240.0;
const FOOTPRINT_SPACING: f64 = 90.0;
const USUAL_SPACING: f64 = 6.0;
const MOST_BOXES: f64 = 50_000.0;
const MOST_UNDONE: usize = 100;

/// Another symbol's price over the chart's own.
#[derive(Clone, Debug)]
pub struct Comparison {
    pub id: String,
    pub label: String,
    pub color: Color,
    pub hidden: bool,
    pub bars: Vec<Bar>,
    /// Its closes at the chart's bars.
    pub(crate) closes: Vec<f64>,
}

impl Comparison {
    pub fn new(id: String, label: String, color: Color, hidden: bool, bars: Vec<Bar>) -> Comparison {
        Comparison { id, label, color, hidden, bars, closes: Vec::new() }
    }

    /// What its percentages are counted from: its first close in sight.
    pub(crate) fn base(&self, from: usize) -> Option<f64> {
        self.closes.iter().skip(from).copied().find(|v| v.is_finite())
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct AlertLine {
    pub id: String,
    pub price: f64,
    pub is_active: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Up,
    Down,
    Order,
    Holding,
}

/// A position or an order, at its price. One with an id can be dragged.
#[derive(Clone, Debug, PartialEq)]
pub struct TradeLine {
    pub id: Option<String>,
    pub price: f64,
    pub label: String,
    pub tone: Tone,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TradeMark {
    pub time: Time,
    pub is_buy: bool,
    pub lines: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventKind {
    Earnings,
    Dividend,
    Split,
}

/// Something that happened to a company, and what to say of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CompanyEvent {
    pub time: Time,
    pub kind: EventKind,
    pub lines: Vec<String>,
}

/// Where bars begin to come from another source.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceChange {
    pub time: Time,
    pub lines: Vec<String>,
}

/// What trades outside regular hours go for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ExtendedPrice {
    pub price: f64,
    pub phase: Extended,
    pub is_delayed: bool,
}

/// The alert on a drawing.
#[derive(Clone, Debug, PartialEq)]
pub struct Bell {
    pub is_active: bool,
    pub title: String,
    pub price: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Funding {
    pub rate: f64,
    pub next: Time,
}

/// Which part of the chart prices are of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pane {
    Main,
    /// The pane at this place under it.
    Sub(usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Region {
    Plot(Pane),
    PriceAxis(Pane),
    TimeAxis,
}

/// Where a menu was asked for, and what is there.
#[derive(Clone, Debug, PartialEq)]
pub struct MenuAt {
    pub x: f64,
    pub y: f64,
    pub region: Region,
    pub price: Option<f64>,
    pub precision: usize,
    pub drawing: Option<String>,
    pub indicator: Option<String>,
    pub alert: Option<String>,
}

/// What the chart has to tell whoever shows it.
#[derive(Clone, Debug, PartialEq)]
pub enum News {
    NeedsHistory,
    DrawingsChanged,
    /// What can be undone and done again changed.
    HistoryChanged,
    DrawingAdded(String),
    ToolChanged(Tool),
    ScaleChanged(Mode),
    ScaleFlipped(bool),
    /// The button at the crosshair was pressed.
    PricePlus {
        x: f64,
        y: f64,
        price: f64,
    },
    PanesSized(Vec<(String, f64)>),
    Menu(MenuAt),
    AlertMoved(String, f64),
    TradeMoved(String, f64),
    AlertOpened(String),
    AlertDeleted(String),
    BellPressed(String),
    DrawingOpened(String),
    /// A note to be written. One that isn't on the chart yet goes there through `put_note`.
    WriteNote(Box<Drawing>),
    /// A picture to be chosen for a drawing, which then goes on the chart through `put_picture`.
    ChoosePicture(Box<Drawing>),
    Crosshair(Option<f64>),
    View(f64, f64),
    Selected(Vec<String>),
    StudiesReady,
    BarPicked(usize),
}

/// What of the chart has to be drawn again.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Stale {
    #[default]
    Nothing,
    /// The crosshair and the scales.
    Top,
    All,
}

/// Drawings as they were, to go back to.
#[derive(Clone, Debug, Default)]
pub(crate) struct History {
    past: Vec<Vec<Drawing>>,
    future: Vec<Vec<Drawing>>,
}

impl History {
    pub fn record(&mut self, drawings: Vec<Drawing>) {
        self.past.push(drawings);
        let extra = self.past.len().saturating_sub(MOST_UNDONE);
        self.past.drain(..extra);
        self.future.clear();
    }
}

pub type BarClose = Box<dyn Fn(Time) -> Option<Time>>;

/// Profiles and averages worked out while drawing, kept until something else is asked for.
#[derive(Default)]
pub(crate) struct Kept {
    pub visible: HashMap<String, (ProfileKey, Option<VolumeProfile>)>,
    pub sessions: HashMap<ProfileKey, Option<VolumeProfile>>,
    pub ranges: HashMap<ProfileKey, Option<VolumeProfile>>,
    pub tpo: HashMap<(ProfileKey, Time), Option<Tpo>>,
    pub vwaps: HashMap<u64, Vwap>,
    /// Which trading day each bar is of.
    pub days: Vec<i64>,
}

/// What a profile is of: its first bar and how many there are, what its last bar came to, and how it was asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct ProfileKey {
    pub first: Time,
    pub count: usize,
    pub last: [u64; 4],
    pub rows: u64,
    pub share: u64,
}

impl ProfileKey {
    pub fn new(bars: &[Bar], rows: f64, share: f64) -> ProfileKey {
        let last = bars.last().map_or([0; 4], |c| [c.high, c.low, c.close, c.volume].map(f64::to_bits));
        let first = bars.first().map_or(0, |c| c.time);
        ProfileKey { first, count: bars.len(), last, rows: rows.to_bits(), share: share.to_bits() }
    }
}

/// Where a mark is, for telling about it when the pointer is on it.
#[derive(Clone, Debug, PartialEq)]
pub struct Spot {
    pub x: f64,
    pub y: f64,
    pub lines: Vec<String>,
}

pub struct Chart {
    pub(crate) bars: Vec<Bar>,
    pub(crate) heikin: Vec<Bar>,
    /// The bars of time that bars of price are made from.
    raw: Option<Vec<Bar>>,
    builder: Option<Builder>,
    /// How many bars of price won't change any more.
    built: usize,
    /// How large a person wants the boxes.
    box_size: Option<f64>,
    pub(crate) kagi: KagiLines,
    pub(crate) style: Style,
    pub(crate) setup: Setup,
    pub(crate) interval: Interval,
    pub(crate) precision: usize,
    pub(crate) studies: Studies,
    wanted: Vec<Instance>,

    pub(crate) time: TimeScale,
    pub(crate) main: PriceScale,
    pub(crate) pane_sizes: Vec<(String, f64)>,
    pub(crate) look: Look,
    pub(crate) is_dark: bool,
    pub(crate) theme: Theme,
    pub(crate) clock: Clock,
    pub(crate) measure: Arc<dyn Measure>,

    pub(crate) title: String,
    pub(crate) symbol_label: String,
    pub(crate) market_note: Option<String>,
    pub(crate) shows_volume: bool,
    pub(crate) comparisons: Vec<Comparison>,
    pub(crate) alerts: Vec<AlertLine>,
    pub(crate) trades: Vec<TradeLine>,
    pub(crate) trade_marks: Vec<TradeMark>,
    pub(crate) events: Vec<CompanyEvent>,
    pub(crate) source_change: Option<SourceChange>,
    pub(crate) sessions: Vec<Session>,
    pub(crate) extended: Option<ExtendedPrice>,
    pub(crate) bells: HashMap<String, Bell>,
    pub(crate) bar_close: Option<BarClose>,
    pub(crate) funding: Option<Funding>,
    pub(crate) liquidations: Option<Liquidations>,
    pub(crate) book_heat: Option<BookHeat>,
    pub(crate) footprint: Option<Footprint>,
    pub(crate) footprint_note: String,
    pub(crate) options: Option<OptionsLayer>,
    pub(crate) pictures: Vec<String>,

    pub(crate) drawings: Vec<Drawing>,
    pub(crate) shows_drawings: bool,
    pub(crate) defaults: Vec<(Kind, DrawnStyle)>,
    pub(crate) history: History,
    pub(crate) hand: Hand,
    pub(crate) synced: Option<f64>,

    pub(crate) paper: crate::paint::Paper,
    pub(crate) kept: RefCell<Kept>,
    pub(crate) stale: Stale,
    /// What time it is, for what counts down.
    pub now: Time,
    pub(crate) news: Vec<News>,
}

fn starts_same(a: &Bar, b: &Bar) -> bool {
    a.time == b.time && a.open == b.open
}

fn is_same(a: &Bar, b: &Bar) -> bool {
    starts_same(a, b) && a.close == b.close && a.high == b.high && a.low == b.low && a.volume == b.volume
}

impl Chart {
    /// `wake` is called from another thread when there is something for `poll` to take in.
    pub fn new(measure: Arc<dyn Measure>, defs: Arc<dyn Defs>, wake: Arc<dyn Fn() + Send + Sync>) -> Chart {
        let look = Look::default();
        let hour = Interval::new(1, Unit::Hour);
        Chart {
            bars: Vec::new(),
            heikin: Vec::new(),
            raw: None,
            builder: None,
            built: 0,
            box_size: None,
            kagi: KagiLines::default(),
            style: Style::Candles,
            setup: Setup::new(hour.ms(), MarketZone::Utc),
            interval: hour,
            precision: 2,
            studies: Studies::new(defs, wake),
            wanted: Vec::new(),
            time: TimeScale::default(),
            main: PriceScale::new(0.12, 0.22),
            pane_sizes: Vec::new(),
            theme: look.theme(true),
            look,
            is_dark: true,
            clock: Clock::new(Zone::local()),
            measure,
            title: String::new(),
            symbol_label: String::new(),
            market_note: None,
            shows_volume: true,
            comparisons: Vec::new(),
            alerts: Vec::new(),
            trades: Vec::new(),
            trade_marks: Vec::new(),
            events: Vec::new(),
            source_change: None,
            sessions: Vec::new(),
            extended: None,
            bells: HashMap::new(),
            bar_close: None,
            funding: None,
            liquidations: None,
            book_heat: None,
            footprint: None,
            footprint_note: String::new(),
            options: None,
            pictures: Vec::new(),
            drawings: Vec::new(),
            shows_drawings: true,
            defaults: Vec::new(),
            history: History::default(),
            hand: Hand::default(),
            synced: None,
            paper: crate::paint::Paper::default(),
            kept: RefCell::default(),
            stale: Stale::All,
            now: 0,
            news: Vec::new(),
        }
    }

    /// Takes what there is to tell.
    pub fn take_news(&mut self) -> Vec<News> {
        std::mem::take(&mut self.news)
    }

    pub fn stale(&self) -> Stale {
        self.stale
    }

    pub(crate) fn spoil(&mut self) {
        self.stale = Stale::All;
    }

    pub(crate) fn spoil_top(&mut self) {
        self.stale = self.stale.max(Stale::Top);
    }

    /// Puts bars on the chart in the place of those that were.
    pub fn set_bars(&mut self, bars: Vec<Bar>, setup: Setup) {
        self.precision = bars.last().map_or(2, |last| price_precision(last.close));
        if self.style.is_built() {
            let size = self.box_for(&bars);
            self.build(&bars, size);
            self.raw = Some(bars);
        } else {
            (self.bars, self.raw) = (bars, None);
        }
        self.hand.key_index = None;
        self.setup = setup;
        self.main.auto = true;
        self.time.scroll_to_end(self.bars.len());
        self.comparisons.iter_mut().for_each(|c| c.closes.clear());
        self.rebuild();
        self.kept = RefCell::default();
        self.studies.clear();
        let wanted = std::mem::take(&mut self.wanted);
        self.set_studies(wanted);
    }

    fn box_for(&self, raw: &[Bar]) -> f64 {
        let Some(size) = self.box_size else {
            return usual_size(raw);
        };
        let mut boxes = 0.0;
        let mut at = raw.first().map_or(0.0, |c| c.close);
        for c in raw {
            let moved = ((c.close - at) / size).trunc();
            at += moved * size;
            boxes += moved.abs();
            if self.style == Style::Range {
                boxes += ((c.high - c.low) / size).floor();
            }
        }
        if boxes > MOST_BOXES { usual_size(raw) } else { size }
    }

    /// Makes the chart's bars from bars of time.
    fn build(&mut self, raw: &[Bar], size: f64) {
        let mut builder = Builder::new(self.style, size);
        (self.bars, self.built) = Default::default();
        if let Some((last, closed)) = raw.split_last() {
            closed.iter().for_each(|c| builder.step(c, true, &mut self.bars));
            self.built = self.bars.len();
            builder.step(last, false, &mut self.bars);
        }
        self.builder = Some(builder);
    }

    /// Puts older bars in front, leaving what is in sight where it is.
    pub fn prepend(&mut self, mut older: Vec<Bar>) {
        let first = self.raw.as_ref().unwrap_or(&self.bars).first().map(|c| c.time);
        older.retain(|c| first.is_none_or(|first| c.time < first));
        if older.is_empty() {
            return;
        }
        if let Some(raw) = self.raw.take() {
            let last = self.bars.len() as f64 - 1.0;
            let shown = self.bars.get(clamp(round(self.time.right), 0.0, last) as usize).map(|c| c.time);
            older.extend(raw);
            self.build(&older, self.box_size());
            self.raw = Some(older);
            self.rebuild();
            let at = shown.and_then(|shown| self.bars.iter().position(|c| c.time >= shown));
            if let Some(at) = at {
                self.time.right += at as f64 - round(self.time.right);
            }
            self.hand.key_index = None;
            self.restart_studies();
            return;
        }
        let count = older.len();
        older.append(&mut self.bars);
        self.bars = older;
        self.time.right += count as f64;
        self.hand.move_along(count);
        self.rebuild();
        self.studies.begin(&self.bars, count, |_| true);
        self.spoil();
    }

    fn restart_studies(&mut self) {
        self.studies.begin(&self.bars, 0, |_| true);
        self.spoil();
    }

    /// The last bar as it is now, or a new one.
    pub fn update(&mut self, c: Bar) {
        if self.raw.is_some() {
            self.update_built(c);
        } else {
            self.apply(c);
        }
    }

    fn update_built(&mut self, c: Bar) {
        let (Some(raw), Some(builder)) = (&mut self.raw, &mut self.builder) else {
            return;
        };
        let base = self.built;
        let mut tail = Vec::new();
        match raw.last_mut() {
            Some(last) if c.time < last.time => return,
            Some(last) if c.time == last.time => *last = c,
            Some(last) => {
                builder.step(last, true, &mut tail);
                self.built += tail.len();
                raw.push(c);
            }
            None => raw.push(c),
        }
        builder.step(&c, false, &mut tail);
        let count = self.bars.len();
        let known = self.bars.get(base..).unwrap_or(&[]);
        let same = known.iter().zip(&tail).take_while(|(a, b)| starts_same(a, b)).count();
        if base + same < count {
            let is_following = self.time.right >= count as f64 - 1.0;
            self.bars.truncate(base + same);
            self.bars.extend_from_slice(&tail[same..]);
            if is_following {
                self.time.right = self.bars.len() as f64 - 1.0;
            }
            self.rebuild();
            self.restart_studies();
            return;
        }
        let changed = same.checked_sub(1).filter(|k| !self.bars.last().is_some_and(|last| is_same(last, &tail[*k])));
        tail[changed.unwrap_or(same)..].iter().for_each(|c| self.apply(*c));
    }

    fn apply(&mut self, c: Bar) {
        let Some(last) = self.bars.last().copied().filter(|last| c.time >= last.time) else {
            return;
        };
        let is_new = c.time != last.time;
        if is_new {
            let is_following = self.time.right >= self.bars.len() as f64 - 1.0;
            self.studies.commit(&last);
            self.bars.push(c);
            self.time.right += f64::from(u8::from(is_following));
        } else if is_same(&c, &last) {
            return;
        } else if let Some(last) = self.bars.last_mut() {
            *last = c;
        }
        self.follow_bars(is_new);
        self.studies.tip(&self.bars);
        self.spoil();
    }

    /// Works out what is drawn from the bars but isn't them.
    fn rebuild(&mut self) {
        self.heikin.clear();
        self.kagi = KagiLines::default();
        self.kept.get_mut().days.clear();
        if self.style == Style::Kagi {
            self.kagi.follow(&self.bars, 0);
        }
        if self.style == Style::Heikin {
            for c in &self.bars {
                self.heikin.push(heikin_ashi(c, self.heikin.last()));
            }
        }
    }

    fn follow_bars(&mut self, is_new: bool) {
        if self.style == Style::Kagi {
            let from = self.bars.len().saturating_sub(1 + usize::from(is_new));
            self.kagi.follow(&self.bars, from);
        }
        if let Some(last) = self.bars.last().filter(|_| self.style == Style::Heikin) {
            if !is_new {
                self.heikin.pop();
            }
            self.heikin.push(heikin_ashi(last, self.heikin.last()));
        }
    }

    /// The bars as they are drawn.
    pub(crate) fn shown_bars(&self) -> &[Bar] {
        if self.style == Style::Heikin { &self.heikin } else { &self.bars }
    }

    /// The bars as they came.
    pub fn bars(&self) -> &[Bar] {
        self.raw.as_ref().unwrap_or(&self.bars)
    }

    pub fn precision(&self) -> usize {
        self.precision
    }

    pub fn box_size(&self) -> f64 {
        self.builder.as_ref().map_or(f64::NAN, |b| b.size)
    }

    /// How large boxes are to be. None for what suits the prices.
    pub fn set_box_size(&mut self, size: Option<f64>) {
        let is_new = std::mem::replace(&mut self.box_size, size) != size;
        if is_new && self.raw.is_some() {
            self.remake();
        }
    }

    fn remake(&mut self) {
        let bars = self.raw.take().unwrap_or_else(|| std::mem::take(&mut self.bars));
        self.set_bars(bars, self.setup.clone());
    }

    pub fn style(&self) -> Style {
        self.style
    }

    pub fn set_style(&mut self, style: Style) {
        let was = std::mem::replace(&mut self.style, style);
        if (was == Style::Footprint) != (style == Style::Footprint) {
            self.widen();
        }
        if was.is_built() || style.is_built() {
            self.remake();
        } else {
            self.rebuild();
        }
        self.spoil();
    }

    /// Makes room for the volume at each price, or takes it back.
    fn widen(&mut self) {
        let anchor = self.time.index(self.time.width);
        let is_wide = self.style == Style::Footprint;
        self.time.widest = if is_wide { FOOTPRINT_WIDEST } else { WIDEST };
        let spacing = self.time.spacing;
        self.time.spacing = if is_wide { spacing.max(FOOTPRINT_SPACING) } else { spacing.min(WIDEST) };
        if anchor >= self.bars.len() as f64 - 1.0 {
            self.time.scroll_to_end(self.bars.len());
        } else {
            self.time.right = anchor;
        }
    }

    pub fn set_interval(&mut self, interval: Interval) {
        self.interval = interval;
    }

    pub fn studies(&self) -> &[Instance] {
        &self.wanted
    }

    pub fn running(&self) -> &Studies {
        &self.studies
    }

    pub fn set_studies(&mut self, all: Vec<Instance>) {
        self.pane_sizes.clear();
        let shown: Vec<Instance> = all.iter().filter(|i| i.frames.shows(self.interval)).cloned().collect();
        self.wanted = all;
        self.studies.set(&shown, &self.setup, &self.bars);
        self.spoil();
    }

    /// Runs those again that read what came from elsewhere since.
    pub fn refresh_studies(&mut self, is_wanted: impl Fn(&crate::running::Active) -> bool) {
        self.studies.begin(&self.bars, 0, is_wanted);
        self.spoil();
    }

    /// Takes in what was worked out meanwhile.
    pub fn poll(&mut self) {
        if self.studies.poll(&self.bars) {
            self.news.push(News::StudiesReady);
            self.spoil();
        }
    }

    pub fn finish_studies(&mut self) {
        self.studies.finish(&self.bars);
        self.spoil();
    }

    pub fn mode(&self) -> Mode {
        self.main.mode
    }

    pub fn set_mode(&mut self, mode: Mode) {
        if self.main.mode != mode {
            (self.main.mode, self.main.auto) = (mode, true);
            self.news.push(News::ScaleChanged(mode));
            self.spoil();
        }
    }

    pub fn is_flipped(&self) -> bool {
        self.main.is_flipped
    }

    pub fn flip(&mut self, is_flipped: bool) {
        if self.main.is_flipped != is_flipped {
            self.main.is_flipped = is_flipped;
            self.news.push(News::ScaleFlipped(is_flipped));
            self.spoil();
        }
    }

    pub fn is_auto(&self) -> bool {
        self.main.auto
    }

    /// Fits the price's scale again, or that of the pane an indicator is in.
    pub fn auto_scale(&mut self, uid: Option<&str>) {
        match uid {
            None => self.main.auto = true,
            Some(uid) => {
                let studies = &self.studies;
                let has = |members: &[usize]| members.iter().any(|k| studies.all[*k].own.uid == uid);
                if let Some(k) = studies.subs.iter().position(|s| has(&s.members)) {
                    self.studies.subs[k].scale.auto = true;
                }
            }
        }
        self.spoil();
    }

    pub fn theme(&self) -> &Theme {
        &self.theme
    }

    pub fn set_look(&mut self, is_dark: bool, look: Look) {
        (self.look, self.is_dark, self.theme) = (look, is_dark, look.theme(is_dark));
        self.spoil();
    }

    pub fn set_zone(&mut self, zone: Zone) {
        self.clock = Clock::new(zone);
        self.spoil();
    }

    pub fn set_title(&mut self, title: &str, symbol_label: &str) {
        (self.title, self.symbol_label) = (title.to_string(), symbol_label.to_string());
        self.spoil();
    }

    pub fn set_comparisons(&mut self, all: Vec<Comparison>) {
        self.comparisons = all;
        self.spoil();
    }

    pub fn comparisons(&self) -> &[Comparison] {
        &self.comparisons
    }

    fn change_comparison(&mut self, id: &str, change: impl FnOnce(&mut Comparison)) {
        if let Some(c) = self.comparisons.iter_mut().find(|c| c.id == id) {
            change(c);
            self.spoil();
        }
    }

    pub fn update_comparison(&mut self, id: &str, bar: Bar) {
        self.change_comparison(id, |c| {
            match c.bars.last_mut() {
                Some(last) if bar.time < last.time => {}
                Some(last) if bar.time == last.time => *last = bar,
                _ => c.bars.push(bar),
            }
            c.closes.clear();
        });
    }

    pub fn prepend_comparison(&mut self, id: &str, mut older: Vec<Bar>) {
        self.change_comparison(id, |c| {
            if let Some(first) = c.bars.first().map(|b| b.time) {
                older.retain(|b| b.time < first);
                older.append(&mut c.bars);
                c.bars = older;
                c.closes.clear();
            }
        });
    }

    pub fn hide_comparison(&mut self, id: &str, is_hidden: bool) {
        self.change_comparison(id, |c| c.hidden = is_hidden);
    }

    pub(crate) fn align_comparisons(&mut self) {
        for c in self.comparisons.iter_mut().filter(|c| c.closes.len() != self.bars.len()) {
            c.closes = align_closes(&self.bars, &c.bars);
        }
    }

    pub fn set_alerts(&mut self, alerts: Vec<AlertLine>) {
        if self.hand.is_moving_alert() {
            return;
        }
        self.alerts = alerts;
        let is_there = |id: &String| self.alerts.iter().any(|a| a.id == *id);
        self.hand.selected_alert = self.hand.selected_alert.take().filter(is_there);
        self.spoil();
    }

    pub fn set_trades(&mut self, trades: Vec<TradeLine>) {
        if !self.hand.is_moving_trade() {
            self.trades = trades;
            self.spoil();
        }
    }

    /// The time at a place among the bars, which may be past either end.
    pub fn time_at(&self, i: f64) -> f64 {
        let (Some(first), Some(last)) = (self.bars.first(), self.bars.last()) else {
            return 0.0;
        };
        let (end, ms) = (self.bars.len() as f64 - 1.0, self.setup.interval_ms as f64);
        if i <= 0.0 {
            return first.time as f64 + i * ms;
        }
        if i >= end {
            return last.time as f64 + (i - end) * ms;
        }
        let low = i.floor();
        let (a, b) = (self.bars[low as usize].time as f64, self.bars[low as usize + 1].time as f64);
        a + (i - low) * (b - a)
    }

    /// Where among the bars a time is.
    pub fn index_of(&self, time: f64) -> f64 {
        let (Some(first), Some(last)) = (self.bars.first(), self.bars.last()) else {
            return 0.0;
        };
        let (first, last, ms) = (first.time as f64, last.time as f64, self.setup.interval_ms as f64);
        if time <= first {
            return (time - first) / ms;
        }
        if time >= last {
            return self.bars.len() as f64 - 1.0 + (time - last) / ms;
        }
        let high = self.bars.partition_point(|c| c.time as f64 <= time);
        let (a, b) = (self.bars[high - 1].time as f64, self.bars[high].time as f64);
        (high - 1) as f64 + (time - a) / (b - a)
    }

    pub(crate) fn time_x(&self, time: f64) -> f64 {
        self.time.x(self.index_of(time))
    }

    /// The bars between two times, whichever comes first.
    pub(crate) fn between(&self, a: f64, b: f64) -> Option<(usize, usize)> {
        let from = first_at(&self.bars, a.min(b));
        let to = (self.bars.len() as f64 - 1.0).min((self.index_of(a.max(b)) + 1e-9).floor());
        (to >= from as f64).then_some((from, to as usize))
    }

    /// Shows a stretch of time.
    pub fn show_range(&mut self, from: f64, to: f64) {
        if self.bars.is_empty() || self.time.width == 0.0 || to <= from {
            return;
        }
        let (a, b) = (self.index_of(from), self.index_of(to));
        self.time.spacing = clamp(self.time.width / (b - a).max(1e-9), NARROWEST, self.time.widest);
        self.center_on((a + b) / 2.0);
        self.paper.told_view = Some(self.view());
    }

    /// The time in the middle, or none while the last bar is in sight.
    pub fn held_time(&self) -> Option<f64> {
        let is_back = !self.bars.is_empty() && self.time.width > 0.0 && self.time.right < self.bars.len() as f64 - 1.0;
        is_back.then(|| self.time_at(self.time.index(self.time.width / 2.0)))
    }

    /// Shows a moment in the middle.
    pub fn show_moment(&mut self, time: f64) {
        if !self.bars.is_empty() && self.time.width > 0.0 {
            self.center_on(self.index_of(time));
        }
    }

    pub(crate) fn center_on(&mut self, i: f64) {
        self.time.right = i + self.time.width / self.time.spacing / 2.0;
        self.time.constrain(self.bars.len());
        self.spoil();
    }

    /// The times at both edges.
    pub fn view(&self) -> (f64, f64) {
        (self.time_at(self.time.index(0.0)), self.time_at(self.time.right))
    }

    pub fn reset_view(&mut self) {
        self.time.spacing = if self.style == Style::Footprint { FOOTPRINT_SPACING } else { USUAL_SPACING };
        self.time.scroll_to_end(self.bars.len());
        self.main.auto = true;
        self.studies.subs.iter_mut().for_each(|s| s.scale.auto = true);
        self.spoil();
    }

    /// Lays options over the chart. With `follows`, makes room for them ahead when the last bar is in sight.
    pub fn set_options(&mut self, layer: Option<OptionsLayer>, follows: bool) {
        self.options = layer;
        self.time.ahead = self.options.as_ref().map_or(0.0, |o| o.ahead(&self.options_ground()));
        if follows && self.time.right >= self.bars.len() as f64 - 1.0 {
            self.time.scroll_to_end(self.bars.len());
        }
        self.spoil();
    }

    /// How many bars past the last the options reach.
    pub fn options_ahead(&self) -> f64 {
        self.time.ahead
    }

    pub fn set_footprint(&mut self, footprint: Option<Footprint>, note: &str) {
        (self.footprint, self.footprint_note) = (footprint, note.to_string());
        if self.style == Style::Footprint {
            self.spoil();
        }
    }

    /// The moment to show the crosshair of another chart at.
    pub fn set_synced(&mut self, time: Option<f64>) {
        if time != self.synced {
            self.synced = time;
            self.spoil_top();
        }
    }

    pub fn drawings(&self) -> &[Drawing] {
        &self.drawings
    }

    pub fn drawing(&self, id: &str) -> Option<&Drawing> {
        self.drawings.iter().find(|d| d.id == id)
    }

    /// Whether a drawing isn't shown now.
    pub(crate) fn is_unseen(&self, d: &Drawing) -> bool {
        d.hidden || !d.frames.shows(self.interval)
    }

    pub fn set_drawings(&mut self, drawings: Vec<Drawing>) {
        self.drawings = drawings;
        self.hand.let_go();
        self.history = History::default();
        self.news.push(News::HistoryChanged);
        self.spoil();
    }

    pub(crate) fn told_drawings(&mut self) {
        self.news.extend([News::HistoryChanged, News::DrawingsChanged]);
        self.spoil();
    }

    pub(crate) fn record(&mut self) {
        self.history.record(self.drawings.clone());
    }

    pub fn can_undo(&self) -> bool {
        !self.history.past.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.history.future.is_empty()
    }

    pub fn undo(&mut self) {
        if let Some(before) = self.history.past.pop() {
            let now = self.restore(before);
            self.history.future.push(now);
        }
    }

    pub fn redo(&mut self) {
        if let Some(after) = self.history.future.pop() {
            let now = self.restore(after);
            self.history.past.push(now);
        }
    }

    fn restore(&mut self, drawings: Vec<Drawing>) -> Vec<Drawing> {
        self.hand.let_go();
        self.told_drawings();
        std::mem::replace(&mut self.drawings, drawings)
    }

    /// Changes drawings, as one step that can be undone.
    pub fn change_drawings(&mut self, ids: &[String], change: impl Fn(&mut Drawing)) {
        let mut changed = self.drawings.clone();
        changed.iter_mut().filter(|d| ids.contains(&d.id)).for_each(change);
        if changed == self.drawings {
            return;
        }
        let before = std::mem::replace(&mut self.drawings, changed);
        self.history.record(before);
        let selected = self.hand.selected.as_ref().and_then(|id| self.drawing(id));
        if selected.is_some_and(|d| self.is_unseen(d)) {
            self.hand.selected = None;
        }
        self.told_drawings();
    }

    /// Adds a drawing and selects it.
    pub fn add_drawing(&mut self, d: Drawing) {
        self.record();
        let id = d.id.clone();
        self.hand.selected = Some(id.clone());
        self.drawings.push(d);
        self.told_drawings();
        self.news.push(News::DrawingAdded(id));
    }

    /// Takes away those that aren't locked.
    pub fn delete_drawings(&mut self, ids: &[String]) {
        let goes = |d: &Drawing| ids.contains(&d.id) && !d.locked;
        if !self.drawings.iter().any(goes) {
            return;
        }
        self.record();
        self.drawings.retain(|d| !goes(d));
        let selected = self.hand.selected.take();
        self.hand.selected = selected.filter(|id| self.drawing(id).is_some());
        self.hand.hovered = None;
        self.told_drawings();
    }

    pub fn clear_drawings(&mut self) {
        let all: Vec<String> = self.drawings.iter().map(|d| d.id.clone()).collect();
        self.delete_drawings(&all);
        self.hand.selected = None;
    }

    pub fn removable_drawings(&self) -> usize {
        self.drawings.iter().filter(|d| !d.locked).count()
    }

    pub fn drawings_of(&self, ids: &[String]) -> Vec<Drawing> {
        self.drawings.iter().filter(|d| ids.contains(&d.id)).cloned().collect()
    }

    /// Puts copies of drawings a little beside them and selects those. Returns the copies.
    pub fn copy_drawings(&mut self, all: &[Drawing]) -> Vec<Drawing> {
        self.record();
        let shift = |t: f64| self.time_at(self.index_of(t) + 5.0);
        let by = -(self.main.max - self.main.min) * 0.03;
        let copies: Vec<Drawing> = all.iter().map(|d| d.copied(shift, by)).collect();
        self.drawings.extend(copies.iter().cloned());
        self.select_drawings(&copies.iter().map(|d| d.id.clone()).collect::<Vec<_>>());
        self.told_drawings();
        copies
    }

    pub fn add_level(&mut self, price: f64) {
        let level = self.styled(Drawing::new(Kind::HLine, vec![(0.0, price)]));
        self.add_drawing(level);
    }

    /// A drawing in the style a person has its kind drawn in.
    pub(crate) fn styled(&self, d: Drawing) -> Drawing {
        let own = self.defaults.iter().find(|(kind, _)| *kind == d.kind);
        Drawing { style: own.map_or(DrawnStyle::default(), |(_, style)| style.clone()), ..d }
    }

    pub fn set_drawing_styles(&mut self, defaults: Vec<(Kind, DrawnStyle)>) {
        self.defaults = defaults;
    }

    pub fn shows_drawings(&self) -> bool {
        self.shows_drawings
    }

    pub fn show_drawings(&mut self, is_on: bool) {
        self.shows_drawings = is_on;
        if !is_on {
            self.hand.let_go();
        }
        self.spoil();
    }

    pub fn tool(&self) -> Tool {
        self.hand.tool
    }

    pub fn set_tool(&mut self, tool: Tool) {
        self.hand.take_up(tool);
        self.news.push(News::ToolChanged(tool));
        self.spoil();
    }

    /// Puts the drawing tool away.
    pub(crate) fn put_tool_away(&mut self) {
        self.set_tool(Tool::Pointer(self.hand.pointer));
    }

    pub fn pointer(&self) -> Pointer {
        self.hand.pointer
    }
}

/// Setters that only have the chart drawn again.
impl Chart {
    /// Takes in positions closed by force since.
    pub fn add_liquidations(&mut self, all: &[Liquidation]) {
        let bars = self.liquidations.get_or_insert_default();
        all.iter().for_each(|l| add_liquidation(bars, l, self.interval));
        self.spoil();
    }

    /// Looks at the order book once more.
    pub fn add_book(&mut self, book: &OrderBook) {
        self.book_heat.get_or_insert_default().add(book, self.interval);
        self.spoil();
    }

    /// Works the forming bar out again, as when bars scripts read beside it moved.
    pub fn retip(&mut self) {
        self.studies.tip(&self.bars);
        self.spoil();
    }

    /// When indicators that are slow to follow a price are due.
    pub fn next_tip(&self) -> Option<std::time::Instant> {
        self.studies.next_tip()
    }
}

macro_rules! shown {
    ($($set:ident $field:ident $kind:ty),* $(,)?) => {
        impl Chart {
            $(pub fn $set(&mut self, value: $kind) {
                self.$field = value;
                self.spoil();
            })*
        }
    };
}

shown! {
    set_volume_shown shows_volume bool,
    set_market_note market_note Option<String>,
    set_trade_marks trade_marks Vec<TradeMark>,
    set_events events Vec<CompanyEvent>,
    set_source_change source_change Option<SourceChange>,
    set_sessions sessions Vec<Session>,
    set_extended extended Option<ExtendedPrice>,
    set_bells bells HashMap<String, Bell>,
    set_bar_close bar_close Option<BarClose>,
    set_funding funding Option<Funding>,
    set_liquidations liquidations Option<Liquidations>,
    set_book_heat book_heat Option<BookHeat>,
    set_pictures pictures Vec<String>,
}
