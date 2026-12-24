//! Binance's trades one by one: how much was bought and sold at each price of every bar, and bars of so many trades.

use crate::binance::{Venue, pair_for, venue_of};
use crate::time::{after, apart};
use crate::wire::Said;
use crate::{
    Ask, Bars, Feed, FeedError, Following, Live, OnLive, PAGE, Start, Trouble, Unwanted, figure, lock, moment, together,
};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Zone};
use tickr_base::json::Json;

const PARALLEL: i64 = 8;
const PAGE_LENGTH: i64 = PAGE as i64;
const MOST_BARS: usize = 5000;
const GAP_PAGES: usize = 20;
const FLUSH: Duration = Duration::from_millis(250);
const RETRY: Duration = Duration::from_secs(5);

/// Trades at one price and moment, which Binance tells of together.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Trade {
    id: i64,
    price: f64,
    size: f64,
    time: Time,
    /// Whether the seller took an order that was waiting.
    is_sold: bool,
    /// The first and last of the trades it stands for.
    first: i64,
    last: i64,
    /// How many digits its price is written with.
    digits: i32,
}

fn read(t: &Json) -> Trade {
    let price = t.get("p").text().unwrap_or("");
    let digits = price.split_once('.').map_or(0, |(_, part)| part.trim_end_matches('0').len());
    Trade {
        id: moment(t.get("a")),
        price: figure(t.get("p")),
        size: figure(t.get("q")),
        time: moment(t.get("T")),
        is_sold: t.get("m").bool() == Some(true),
        first: moment(t.get("f")),
        last: moment(t.get("l")),
        digits: digits as i32,
    }
}

/// Where a pair's trades come from.
#[derive(Clone)]
struct Source {
    venue: &'static Venue,
    pair: String,
    background: bool,
}

impl Source {
    fn of(symbol: &str, background: bool) -> Source {
        Source { venue: venue_of(symbol), pair: pair_for(symbol), background }
    }

    fn ask(&self, which: &str) -> Result<Vec<Trade>, FeedError> {
        let path = format!("aggTrades?symbol={}&{which}", self.pair);
        let response = self.venue.ask(&path, self.venue.trades_weight, self.background)?;
        if !response.is_ok() {
            let kind = if response.status == 400 { Trouble::NotFound } else { Trouble::Unavailable };
            return Err(FeedError::new(kind, format!("Binance: HTTP {}", response.status)));
        }
        Ok(response.json().unwrap_or_default().list().iter().map(read).collect())
    }

    fn newest(&self) -> Result<Vec<Trade>, FeedError> {
        self.ask(&format!("limit={PAGE}"))
    }

    fn between(&self, from: i64, to: i64) -> Result<Vec<Trade>, FeedError> {
        self.ask(&format!("fromId={from}&limit={}", to - from))
    }

    /// The `count` pages before a trade, oldest first.
    fn before(&self, id: i64, count: i64) -> Result<Vec<Trade>, FeedError> {
        let pages = (1..=count).rev().map(|k| ((id - k * PAGE_LENGTH).max(0), (id - (k - 1) * PAGE_LENGTH).max(0)));
        let load = |(from, to): (i64, i64)| move || self.between(from, to);
        let found = together(pages.filter(|(from, to)| to > from).map(load).collect());
        Ok(found.into_iter().collect::<Result<Vec<_>, _>>()?.concat())
    }

    fn listen(&self, on: impl Fn(Said) + Send + Sync + 'static) -> Following {
        self.venue.stream.listen(&format!("{}@aggTrade", self.pair.to_lowercase()), on)
    }
}

/// Bought and sold at each level of a bar.
pub type Levels = BTreeMap<i64, (f64, f64)>;

/// What was bought and sold at each price, bar by bar.
#[derive(Clone, Debug, PartialEq)]
pub struct Prints {
    /// How far apart levels are.
    pub step: f64,
    pub bars: HashMap<Time, Arc<Levels>>,
    /// The first bar that is whole, and when its trades begin. The least there is when they go back to the first trade
    /// ever made.
    pub from: Time,
    pub start: f64,
    pub is_loading: bool,
}

/// A step that is round, some hundred-thousandth of the price, and no smaller than prices are apart.
fn level_step(price: f64, tick: f64) -> f64 {
    let target = price * 1e-5;
    let power = 10_f64.powf(target.log10().floor());
    let nice = match target / power {
        n if n >= 5.0 => 5.0,
        n if n >= 2.0 => 2.0,
        _ => 1.0,
    };
    // Written and read again, so that it is the number closest to what it says.
    tick.max(format!("{:e}", nice * power).parse::<f64>().map_or(nice * power, rounded_once))
}

fn rounded_once(v: f64) -> f64 {
    format!("{v:.0e}").parse().unwrap_or(v)
}

struct Gathering {
    prints: Prints,
    interval: Interval,
    newest: i64,
    oldest: Option<(i64, Time)>,
    /// Trades heard before the first page came, or while a gap is filled.
    waiting: Option<Vec<Trade>>,
    /// Counts how often it began, so that answers to earlier questions are left.
    turn: u64,
    timers: Vec<Following>,
    is_told: bool,
}

type OnPrints = Arc<dyn Fn(&Prints) + Send + Sync>;

struct Gatherer {
    source: Source,
    since: Time,
    own: Mutex<Gathering>,
    stopped: Unwanted,
    on: OnPrints,
}

impl Gathering {
    fn new(interval: Interval, turn: u64) -> Gathering {
        let prints =
            Prints { step: 0.0, bars: HashMap::new(), from: Time::MAX, start: f64::INFINITY, is_loading: true };
        let (waiting, timers) = (Some(Vec::new()), Vec::new());
        Gathering { prints, interval, newest: -1, oldest: None, waiting, turn, timers, is_told: true }
    }

    fn add(&mut self, t: &Trade) {
        let bar = self.interval.start(t.time, Zone::Utc);
        let levels = Arc::make_mut(self.prints.bars.entry(bar).or_default());
        let cell = levels.entry((t.price / self.prints.step).round() as i64).or_default();
        *(if t.is_sold { &mut cell.1 } else { &mut cell.0 }) += t.size;
        if self.prints.bars.len() > MOST_BARS + MOST_BARS / 10 {
            let mut times: Vec<Time> = self.prints.bars.keys().copied().collect();
            times.sort_unstable();
            let dropped = &times[..times.len() - MOST_BARS];
            dropped.iter().for_each(|time| _ = self.prints.bars.remove(time));
            self.prints.from = self.prints.from.max(dropped[dropped.len() - 1]);
        }
    }

    fn reached(&mut self, page: &[Trade]) {
        let Some(first) = page.first() else {
            return;
        };
        self.oldest = Some((first.id, first.time));
        let is_first_ever = first.id == 0;
        self.prints.from = if is_first_ever { Time::MIN } else { self.interval.start(first.time, Zone::Utc) };
        self.prints.start = if is_first_ever { f64::NEG_INFINITY } else { first.time as f64 };
    }
}

impl Gatherer {
    /// Tells of changes, but not more often than they can be seen.
    fn flush(self: &Arc<Self>, own: &mut Gathering) {
        if own.is_told {
            own.is_told = false;
            let later = self.clone();
            own.timers.retain(|_| false);
            own.timers.push(after(FLUSH, move || {
                let mut own = lock(&later.own);
                own.is_told = true;
                if !later.stopped.is_given_up() {
                    (later.on)(&own.prints);
                }
            }));
        }
    }

    fn begin(self: &Arc<Self>) {
        let turn = {
            let mut own = lock(&self.own);
            *own = Gathering::new(own.interval, own.turn + 1);
            own.turn
        };
        let gatherer = self.clone();
        apart(move || {
            if gatherer.first_page(turn).is_err() && !gatherer.is_over(turn) {
                let again = gatherer.clone();
                let retry = after(RETRY, move || again.begin());
                lock(&gatherer.own).timers.push(retry);
            }
        });
    }

    fn is_over(&self, turn: u64) -> bool {
        self.stopped.is_given_up() || lock(&self.own).turn != turn
    }

    fn first_page(self: &Arc<Self>, turn: u64) -> Result<(), FeedError> {
        let page = self.source.newest()?;
        if self.is_over(turn) {
            return Ok(());
        }
        let mut own = lock(&self.own);
        let tick = 10_f64.powi(-page.iter().map(|t| t.digits).max().unwrap_or(0));
        own.prints.step = level_step(page.last().map_or(1.0, |t| t.price), tick);
        page.iter().for_each(|t| own.add(t));
        own.newest = page.last().map_or(-1, |t| t.id);
        own.reached(&page);
        if page.is_empty() {
            (own.prints.from, own.prints.start) = (Time::MIN, f64::NEG_INFINITY);
        }
        let waiting = own.waiting.take().unwrap_or_default();
        waiting.into_iter().for_each(|t| self.live(&mut own, t));
        (self.on)(&own.prints);
        drop(own);
        self.go_back(turn);
        Ok(())
    }

    /// Loads older pages until they reach what is wanted, or as many as are allowed.
    fn go_back(self: &Arc<Self>, turn: u64) {
        let mut pages = 0;
        loop {
            let (oldest, bars) = {
                let own = lock(&self.own);
                (own.oldest, own.prints.bars.len())
            };
            let is_wanted = |(id, time): &(i64, Time)| *id > 0 && *time >= self.since && bars < MOST_BARS;
            let left = self.source.venue.footprint_pages as i64 - pages;
            let Some((id, _)) = oldest.filter(is_wanted).filter(|_| left > 0) else {
                break;
            };
            let count = PARALLEL.min(left);
            pages += count;
            let Ok(found) = self.source.before(id, count) else {
                break;
            };
            if self.is_over(turn) {
                return;
            }
            let mut own = lock(&self.own);
            found.iter().for_each(|t| own.add(t));
            own.reached(&found);
            self.flush(&mut own);
        }
        if !self.is_over(turn) {
            let mut own = lock(&self.own);
            own.prints.is_loading = false;
            self.flush(&mut own);
        }
    }

    fn live(self: &Arc<Self>, own: &mut Gathering, t: Trade) {
        if let Some(waiting) = &mut own.waiting {
            waiting.push(t);
            return;
        }
        if t.id <= own.newest {
            return;
        }
        if t.id > own.newest + 1 {
            let (gatherer, turn, from) = (self.clone(), own.turn, own.newest + 1);
            apart(move || gatherer.fill(turn, from, t.id));
        }
        own.add(&t);
        own.newest = t.id;
        self.flush(own);
    }

    /// Loads trades that were missed while the connection was down.
    fn fill(self: &Arc<Self>, turn: u64, from: i64, to: i64) {
        let mut next = from;
        for _ in 0..GAP_PAGES {
            if next >= to {
                return;
            }
            let page = self.source.between(next, to.min(next + PAGE_LENGTH)).unwrap_or_default();
            if self.is_over(turn) {
                return;
            }
            let Some(last) = page.last() else {
                break;
            };
            next = last.id + 1;
            let mut own = lock(&self.own);
            page.iter().filter(|t| t.id < to).for_each(|t| own.add(t));
            self.flush(&mut own);
        }
        if next < to {
            self.begin();
        }
    }
}

/// Follows what is bought and sold at each price, back to `since` if there are pages enough.
pub fn follow_prints(symbol: &str, interval: Interval, since: Time, on: OnPrints) -> Following {
    let stopped = Unwanted::default();
    let source = Source::of(symbol, true);
    let own = Mutex::new(Gathering::new(interval, 0));
    let gatherer = Arc::new(Gatherer { source, since, own, stopped: stopped.clone(), on });
    let heard = gatherer.clone();
    let stream = gatherer.source.listen(move |said| {
        if let Said::Data(t) = said {
            heard.live(&mut lock(&heard.own), read(t));
        }
    });
    gatherer.begin();
    Following::until(move || {
        stopped.give_up();
        let timers = std::mem::take(&mut lock(&gatherer.own).timers);
        drop((stream, timers));
    })
}

/// A bar of so many trades: which one it is, counted from the pair's first trade.
#[derive(Clone, Copy, Debug, PartialEq)]
struct TickBar {
    index: i64,
    bar: Bar,
}

/// Adds a trade to the bars it is part of. They are cut at trades whose number divides by `count`, so the same trades
/// always make the same bars. Where one stands for trades on both sides of a cut, each gets its share of the size, as
/// Binance doesn't say how it was split.
fn add_trade(bars: &mut Vec<TickBar>, t: &Trade, count: i64) {
    let each = t.size / (t.last - t.first + 1) as f64;
    for index in t.first.div_euclid(count)..=t.last.div_euclid(count) {
        let trades = t.last.min((index + 1) * count - 1) - t.first.max(index * count) + 1;
        let size = each * trades as f64;
        let bought = if t.is_sold { 0.0 } else { size };
        let price = t.price;
        match bars.last_mut() {
            Some(TickBar { index: own, bar }) if *own == index => {
                (bar.high, bar.low, bar.close) = (bar.high.max(price), bar.low.min(price), price);
                bar.volume += size;
                bar.bought += bought;
            }
            last => {
                let time = t.time.max(last.map_or(0, |b| b.bar.time + 1));
                let bar = Bar { time, open: price, high: price, low: price, close: price, volume: size, bought };
                bars.push(TickBar { index, bar });
            }
        }
    }
}

/// Where a chart's first bar begins, or its last ends: the trade, and that bar.
#[derive(Clone, Copy)]
struct Edge {
    trade: i64,
    bar: TickBar,
}

type Named<T> = Mutex<HashMap<(String, Interval), T>>;

/// Bars of so many trades of a pair on Binance.
#[derive(Default)]
pub struct TickBars {
    /// By the time of the first bar, for the page before it.
    starts: Named<HashMap<Time, Edge>>,
    ends: Named<Edge>,
}

const MOST_PAGES: i64 = 9;
const MOST_GAP: i64 = 40;

impl Feed for TickBars {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        let count = interval.count;
        let limit = ask.count();
        let source = Source::of(symbol, false);
        let key = (symbol.to_string(), interval);
        let before = match ask.end {
            None => None,
            Some(end) => match lock(&self.starts).get(&key).and_then(|own| own.get(&(end + 1))).copied() {
                Some(edge) => Some(edge),
                None => return Ok(Vec::new()),
            },
        };
        let mut trades = match before {
            Some(edge) => source.between((edge.trade + 1 - PAGE_LENGTH).max(0), edge.trade + 1)?,
            None => source.newest()?,
        };
        let end = before.map_or(i64::MAX, |edge| edge.bar.index);
        let mut pages = 1;
        while let (Some(first), Some(last)) = (trades.first().copied(), trades.last().copied()) {
            let reached = end.saturating_mul(count).min(last.last);
            let missing = limit as i64 * count - (reached - first.first);
            if first.id == 0 || missing <= 0 || pages >= MOST_PAGES || ask.unwanted.is_given_up() {
                break;
            }
            let each = ((last.last - first.first) as f64 / trades.len() as f64 * PAGE as f64).max(1.0);
            let wanted = ((missing as f64 / each).ceil() as i64).min(PARALLEL).min(MOST_PAGES - pages);
            let mut older = source.before(first.id, wanted)?;
            older.append(&mut trades);
            trades = older;
            pages += wanted;
        }
        let mut bars = Vec::new();
        trades.iter().for_each(|t| add_trade(&mut bars, t, count));
        if trades.first().is_some_and(|t| t.id > 0 && t.first % count != 0) {
            // Its first trades are on a page that wasn't loaded.
            bars.remove(0);
        }
        bars.retain(|b| b.index < end);
        let mut next = before.map_or(Time::MAX, |edge| edge.bar.bar.time);
        for b in bars.iter_mut().rev() {
            next = b.bar.time.min(next - 1);
            b.bar.time = next;
        }
        let shown = &bars[bars.len().saturating_sub(limit)..];
        if let (Some(first), Some(last)) = (shown.first(), shown.last()) {
            let begins = trades.iter().find(|t| t.last >= first.index * count).map_or(0, |t| t.id);
            let edge = Edge { trade: begins, bar: *first };
            lock(&self.starts).entry(key.clone()).or_default().insert(first.bar.time, edge);
            if before.is_none() {
                let trade = trades.last().map_or(0, |t| t.id);
                lock(&self.ends).insert(key, Edge { trade, bar: *last });
            }
        }
        Ok(shown.iter().map(|b| b.bar).collect())
    }

    fn follow(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following {
        let end = lock(&self.ends).get(&(symbol.to_string(), interval)).copied();
        let end = end.filter(|edge| start.seed.is_none_or(|seed| seed.time == edge.bar.bar.time));
        let ticking = Ticking {
            source: Source::of(symbol, false),
            count: interval.count,
            own: Mutex::new(Ticked { bar: end.map(|e| e.bar), next: end.map_or(-1, |e| e.trade + 1), waiting: None }),
            stopped: Unwanted::default(),
            on,
        };
        let ticking = Arc::new(ticking);
        let heard = ticking.clone();
        let stream = ticking.source.listen(move |said| match said {
            Said::State(link) => (heard.on)(Live::State(link)),
            Said::Data(t) => heard.heard(read(t)),
        });
        Following::until(move || {
            ticking.stopped.give_up();
            drop(stream);
        })
    }
}

struct Ticked {
    bar: Option<TickBar>,
    /// The next trade to come.
    next: i64,
    /// Those that came while earlier ones were being loaded.
    waiting: Option<Vec<Trade>>,
}

struct Ticking {
    source: Source,
    count: i64,
    own: Mutex<Ticked>,
    stopped: Unwanted,
    on: OnLive,
}

impl Ticking {
    /// The chart can't go on from what it has, and has to be loaded again.
    fn lose(&self) {
        if !self.stopped.is_given_up() {
            self.stopped.give_up();
            (self.on)(Live::Gap);
        }
    }

    fn add(&self, own: &mut Ticked, trades: &[Trade]) {
        let mut bars: Vec<TickBar> = own.bar.into_iter().collect();
        for t in trades.iter().filter(|t| t.id >= own.next) {
            add_trade(&mut bars, t, self.count);
        }
        own.next = trades.last().map_or(own.next, |t| own.next.max(t.id + 1));
        bars.iter().for_each(|b| (self.on)(Live::Bar(b.bar)));
        own.bar = bars.last().copied();
    }

    fn heard(self: &Arc<Self>, t: Trade) {
        if self.stopped.is_given_up() {
            return;
        }
        let mut own = lock(&self.own);
        if t.id < own.next {
            return;
        }
        if let Some(waiting) = &mut own.waiting {
            waiting.push(t);
        } else if own.bar.is_none() {
            drop(own);
            self.lose();
        } else if t.id > own.next {
            own.waiting = Some(vec![t]);
            let ticking = self.clone();
            apart(move || ticking.catch_up(t.id));
        } else {
            self.add(&mut own, &[t]);
        }
    }

    fn catch_up(self: &Arc<Self>, to: i64) {
        for _ in 0..MOST_GAP {
            let next = lock(&self.own).next;
            if next >= to || self.stopped.is_given_up() {
                break;
            }
            let page = self.source.between(next, to.min(next + PAGE_LENGTH)).unwrap_or_default();
            if page.is_empty() {
                break;
            }
            self.add(&mut lock(&self.own), &page);
        }
        if lock(&self.own).next < to {
            self.lose();
            return;
        }
        let waiting = lock(&self.own).waiting.take().unwrap_or_default();
        waiting.into_iter().for_each(|t| self.heard(t));
    }
}

/// Tells of positions on a perpetual that are closed by force: whether it was a long one, its price, its size and when.
/// Binance reports at most one a second for each symbol, the latest, so busy moves are undercounted.
pub fn follow_liquidations(
    symbol: &str,
    on: impl Fn(Time, f64, f64, bool) + Send + Sync + 'static,
) -> Option<Following> {
    let venue = Some(venue_of(symbol)).filter(|v| v.is_futures)?;
    let channel = format!("{}@forceOrder", pair_for(symbol).to_lowercase());
    Some(venue.stream.listen(&channel, move |said| {
        if let Said::Data(data) = said {
            let o = data.get("o");
            on(moment(o.get("T")), figure(o.get("ap")), figure(o.get("z")), o.get("S").text() == Some("SELL"));
        }
    }))
}

/// Tells of a perpetual's funding: its rate, and when it is next paid.
pub fn follow_funding(symbol: &str, on: impl Fn(f64, Time) + Send + Sync + 'static) -> Option<Following> {
    let venue = Some(venue_of(symbol)).filter(|v| v.is_futures)?;
    let channel = format!("{}@markPrice", pair_for(symbol).to_lowercase());
    Some(venue.stream.listen(&channel, move |said| {
        if let Said::Data(m) = said {
            on(figure(m.get("r")), moment(m.get("T")));
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn trade(first: i64, last: i64, price: f64, size: f64, time: Time, is_sold: bool) -> Trade {
        Trade { id: first, price, size, time, is_sold, first, last, digits: 2 }
    }

    #[test]
    fn levels_are_as_far_apart_as_suits_the_price() {
        assert_eq!(level_step(97_000.0, 0.01), 0.5);
        assert_eq!(level_step(3000.0, 0.01), 0.02);
        assert_eq!(level_step(0.5, 0.0001), 0.0001);
        assert_eq!(level_step(180.0, 0.001), 0.001);
    }

    #[test]
    fn trades_are_cut_into_bars_at_the_same_places() {
        let mut bars = Vec::new();
        add_trade(&mut bars, &trade(7, 8, 10.0, 2.0, 100, false), 10);
        add_trade(&mut bars, &trade(9, 12, 12.0, 4.0, 100, true), 10);
        add_trade(&mut bars, &trade(13, 13, 11.0, 1.0, 90, false), 10);
        assert_eq!(bars.iter().map(|b| (b.index, b.bar.time)).collect::<Vec<_>>(), [(0, 100), (1, 101)]);
        let (a, b) = (bars[0].bar, bars[1].bar);
        assert_eq!((a.open, a.high, a.close, a.volume, a.bought), (10.0, 12.0, 12.0, 3.0, 2.0));
        assert_eq!((b.open, b.low, b.close, b.volume, b.bought), (12.0, 11.0, 11.0, 4.0, 1.0));
    }

    #[test]
    fn each_side_is_counted_at_its_level() {
        let mut own = Gathering::new(Interval::exact("1m").expect("an interval"), 0);
        own.prints.step = 0.5;
        own.add(&trade(1, 1, 10.1, 2.0, 61_000, false));
        own.add(&trade(2, 2, 9.9, 3.0, 62_000, true));
        own.add(&trade(3, 3, 10.6, 1.0, 119_999, true));
        let levels: Vec<_> = own.prints.bars[&60_000].iter().map(|(k, v)| (*k, *v)).collect();
        assert_eq!(levels, [(20, (2.0, 3.0)), (21, (0.0, 1.0))]);
    }
}
