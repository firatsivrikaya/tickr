use crate::config::{DATA_URL, StockConfig};
use crate::held_bars::{Fetched, HeldBars, in_windows};
use crate::line::{For, GONE, Line, Waiters};
use crate::options::Options;
use crate::stock_time::*;
use crate::web::refuse;
use crate::wire::time_text;
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, HOUR, MINUTE, SECOND, Time};
use tickr_base::interval::{Interval, Unit};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::cache::Cache;
use tickr_feed::time::{apart, now};
use tickr_feed::{lock, together};
use tickr_net::server::HttpError;
use tickr_net::url::escape;

/// The intervals Alpaca has bars of.
#[rustfmt::skip]
pub static NATIVES: [Interval; 8] = [
    Interval::new(1, Unit::Minute), Interval::new(5, Unit::Minute), Interval::new(15, Unit::Minute),
    Interval::new(30, Unit::Minute), Interval::new(1, Unit::Hour), Interval::new(1, Unit::Day),
    Interval::new(1, Unit::Week), Interval::new(1, Unit::Month),
];

const SNAPSHOT_BATCH: usize = 200;
/// Alpaca pages bars by a stretch of time, not by count. A few pages keep loads within the free plan's rate.
const MOST_PAGES: usize = 4;
const PAGE: usize = 10_000;
const WINDOW: Time = 14 * DAY;
const MOST_WINDOWS: i64 = 16;
const OVERNIGHT_WINDOW: Time = 4 * WINDOW;
const HELD_SERIES: usize = 120;
/// Sixteen hours on five days of seven.
const TRADING_PER_DAY: f64 = (16 * 5 * HOUR) as f64 / 7.0;
const KEPT: usize = 300;
const DELAYED_KEPT: Time = 10 * SECOND;
const WHOLE_MARKET_KEPT: Time = MINUTE;
const WHOLE_MARKET_GOOD: Time = 5 * MINUTE;
const LAST_BARS_KEPT: Time = 10 * MINUTE;
const OVERNIGHT: &str = "boats";
const BATCH_KEPT: Time = 30 * SECOND;
pub const BATCH_SYMBOLS: usize = 100;
const BEGINNING: &str = "2015-01-01T00:00:00Z";
const ACTIONS_KEPT: Time = DAY;

type Shared<T> = Result<Arc<T>, HttpError>;
pub type Bars = Shared<Vec<Bar>>;
pub type BarTable = BTreeMap<String, Vec<Bar>>;

/// Which bars are asked for.
#[derive(Clone, Copy)]
pub struct BarAsk<'a> {
    pub ticker: &'a str,
    pub interval: Interval,
    pub end: Option<Time>,
    pub limit: usize,
    /// With the hours overnight, where there are bars of them.
    pub overnight: bool,
    /// Takes the dividends paid since out of past prices.
    pub dividends: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Quote {
    pub ticker: String,
    pub price: f64,
    pub previous: f64,
    pub regular: Option<f64>,
    pub time: Option<Time>,
    pub part: Option<&'static str>,
    pub volume: Option<f64>,
    pub is_late: bool,
}

impl Quote {
    pub fn json(&self) -> Json {
        let mut out = object! { "s" => self.ticker.as_str(), "p" => self.price, "pc" => self.previous };
        if let Some(regular) = self.regular {
            out.set("rc", regular);
        }
        if let Some(time) = self.time {
            out.set("t", time);
        }
        if let Some(part) = self.part {
            out.set("x", part);
        }
        if let Some(volume) = self.volume {
            out.set("v", volume);
        }
        if self.is_late {
            out.set("dl", 1.0);
        }
        out
    }
}

fn timeframe(interval: Interval) -> Result<&'static str, HttpError> {
    const NAMES: [&str; 8] = ["1Min", "5Min", "15Min", "30Min", "1Hour", "1Day", "1Week", "1Month"];
    let k = NATIVES.iter().position(|n| *n == interval);
    k.map_or_else(|| refuse(400, format!("Unsupported interval {interval}")), |k| Ok(NAMES[k]))
}

/// Whether bars of it begin and end within a session.
fn is_by_session(interval: Interval) -> bool {
    interval.unit < Unit::Day
}

/// Whether so few of its bars fit a page that several are asked for side by side.
fn is_windowed(interval: Interval) -> bool {
    is_by_session(interval) && interval.ms() >= 15 * MINUTE
}

fn windows_for(interval: Interval, limit: usize) -> i64 {
    let per_window = (WINDOW / DAY) as f64 * (TRADING_PER_DAY / interval.ms() as f64);
    ((limit as f64 / per_window).ceil() as i64).clamp(1, MOST_WINDOWS)
}

/// For bars of many stocks at once: how much time each bar takes up, what to add for holidays, and how many stocks go
/// into one chain of pages. Alpaca chains intraday pages stock by stock: 37 in one chain took 11 s, in chains of 4 side
/// by side 1.7 s.
fn batching(interval: Interval) -> Option<(f64, Time, Option<usize>)> {
    let day = DAY as f64;
    let intraday = |ms: Time| Some((ms as f64 * day / TRADING_PER_DAY, 4 * DAY, Some(4)));
    match (interval.count, interval.unit) {
        (5, Unit::Minute) => intraday(5 * MINUTE),
        (1, Unit::Hour) => intraday(HOUR),
        (1, Unit::Day) => Some((1.5 * day, 10 * DAY, None)),
        (1, Unit::Week) => Some((7.2 * day, 10 * DAY, None)),
        (1, Unit::Month) => Some((31.0 * day, 10 * DAY, None)),
        _ => None,
    }
}

pub fn query(pairs: &[(&str, &str)]) -> String {
    pairs.iter().map(|(k, v)| format!("{k}={}", escape(v))).collect::<Vec<String>>().join("&")
}

/// The rest of what one request of bars says.
#[derive(Clone)]
struct Pages<'a> {
    timeframe: &'static str,
    interval: Interval,
    start: String,
    end: Option<String>,
    limit: usize,
    is_newest_first: bool,
    feed: &'a str,
    dividends: bool,
}

pub struct Alpaca {
    pub config: StockConfig,
    pub line: Line,
    pub options: Options,
    calendars: Cache<Arc<Vec<TradingDay>>, HttpError>,
    /// Every trading day read so far, in order.
    days: RwLock<Arc<Vec<TradingDay>>>,
    bars: Cache<Arc<Vec<Bar>>, HttpError>,
    /// Who waits for each load on its way.
    waiters: Mutex<HashMap<String, Waiters>>,
    /// The most newest bars asked for of each series.
    widest: Mutex<HashMap<String, usize>>,
    held: HeldBars,
    batches: Cache<Arc<BarTable>, HttpError>,
    last_bars: Cache<Arc<HashMap<String, Bar>>, HttpError>,
    delayed: Cache<Arc<HashMap<String, Snapshot>>, HttpError>,
    whole_market: Mutex<HashMap<String, (Time, Snapshot)>>,
    whole_market_asked: Cache<(), HttpError>,
    listings: Cache<Time, HttpError>,
    pub(crate) reads: crate::stock_facts::Kept,
}

impl Alpaca {
    pub fn new(config: StockConfig, folder: Option<PathBuf>) -> Arc<Alpaca> {
        Arc::new(Alpaca {
            line: Line::new(config.clone()),
            options: Options::default(),
            config,
            calendars: Cache::new(KEPT),
            days: RwLock::default(),
            bars: Cache::new(KEPT),
            waiters: Mutex::default(),
            widest: Mutex::default(),
            held: HeldBars::new(HELD_SERIES, folder),
            batches: Cache::new(KEPT),
            last_bars: Cache::new(KEPT),
            delayed: Cache::new(KEPT),
            whole_market: Mutex::default(),
            whole_market_asked: Cache::new(KEPT),
            listings: Cache::new(KEPT),
            reads: Default::default(),
        })
    }

    /// Reads ahead what nearly everything needs.
    pub fn warm(self: &Arc<Alpaca>) {
        for job in [|own: &Alpaca| drop(own.assets()), |own: &Alpaca| drop(own.calendar(this_year()))] {
            let own = self.clone();
            apart(move || job(&own));
        }
    }

    fn days(&self) -> Arc<Vec<TradingDay>> {
        self.days.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    pub fn calendar(&self, year: i64) -> Shared<Vec<TradingDay>> {
        self.calendars.get(&year.to_string(), DAY, || {
            let url = format!("{}/v2/calendar?start={year}-01-01&end={year}-12-31", self.config.trading_url);
            let mut days: Vec<TradingDay> =
                self.line.get(&url, &For::SOMEONE)?.list().iter().filter_map(TradingDay::read).collect();
            days.sort_by_key(|d| d.day);
            let mut all = self.days.write().unwrap_or_else(std::sync::PoisonError::into_inner);
            let others = all.iter().filter(|d| Date::from_days(d.day).year != year);
            let mut next: Vec<TradingDay> = others.chain(&days).copied().collect();
            next.sort_by_key(|d| d.day);
            *all = Arc::new(next);
            Ok(Arc::new(days))
        })
    }

    /// The trading days of several years. Empty when they can't be had.
    fn calendar_of(&self, years: &[i64]) -> Vec<TradingDay> {
        let years = together(years.iter().map(|year| || self.calendar(*year)).collect());
        let years = years.into_iter().collect::<Result<Vec<_>, _>>().unwrap_or_default();
        years.iter().flat_map(|days| days.iter().copied()).collect()
    }

    pub fn extended_part(&self, t: Time) -> Option<&'static str> {
        extended_part(&self.days(), t)
    }

    fn pages(&self, tickers: &[String], p: &Pages, most: usize, who: &For) -> Result<BarTable, HttpError> {
        let mut out = BarTable::new();
        let (symbols, limit) = (tickers.join(","), p.limit.min(PAGE));
        let mut token: Option<String> = None;
        for _ in 0..most {
            let limit_text = limit.to_string();
            let mut pairs = vec![
                ("symbols", symbols.as_str()),
                ("timeframe", p.timeframe),
                ("adjustment", if p.dividends { "all" } else { "split" }),
                ("start", p.start.as_str()),
                ("limit", limit_text.as_str()),
                ("sort", if p.is_newest_first { "desc" } else { "asc" }),
                ("feed", p.feed),
            ];
            if let Some(end) = &p.end {
                pairs.push(("end", end));
            }
            if let Some(token) = &token {
                pairs.push(("page_token", token));
            }
            let body = self.line.get(&format!("{DATA_URL}/v2/stocks/bars?{}", query(&pairs)), who)?;
            for (ticker, bars) in body.get("bars").entries() {
                let own = out.entry(ticker.clone()).or_default();
                own.extend(bars.list().iter().filter_map(read_raw_bar));
            }
            token = body.get("next_page_token").text().map(str::to_string);
            let is_enough = tickers.len() == 1 && out.values().next().map_or(0, Vec::len) >= p.limit;
            if token.is_none() || is_enough {
                break;
            }
        }
        if is_by_session(p.interval) {
            for bars in out.values_mut() {
                let days = self.calendar_of(&new_york_years(bars));
                *bars = session_bars(std::mem::take(bars), &days, p.feed == OVERNIGHT);
            }
        }
        Ok(out)
    }

    /// One stock's bars, oldest first.
    fn page(&self, ticker: &str, p: &Pages, who: &For) -> Fetched {
        let mut found = self.pages(&[ticker.to_string()], p, MOST_PAGES, who)?;
        let mut bars = found.remove(ticker).unwrap_or_default();
        bars.truncate(p.limit);
        if p.is_newest_first {
            bars.reverse();
        }
        Ok(bars)
    }

    fn series(ask: &BarAsk) -> String {
        let hours = if ask.overnight || !is_by_session(ask.interval) { "" } else { "|day" };
        format!("{}|{}{hours}{}", ask.ticker, ask.interval, if ask.dividends { "|all" } else { "" })
    }

    /// The newest bars out of a longer list of them that is kept or on its way.
    fn within_widest(&self, series: &str, limit: usize, who: &For) -> Option<Bars> {
        let widest = *lock(&self.widest).get(series).filter(|widest| **widest >= limit)?;
        let key = format!("{series}||{widest}");
        if let Some(waiters) = lock(&self.waiters).get(&key) {
            waiters.join(who);
        }
        let bars = match self.bars.held(&key)? {
            Ok(bars) => bars,
            Err(e) => return Some(Err(e)),
        };
        Some(Ok(if bars.len() > limit { Arc::new(bars[bars.len() - limit..].to_vec()) } else { bars }))
    }

    pub fn bars(&self, ask: &BarAsk, who: &For) -> Bars {
        loop {
            let answer = self.shared_bars(ask, who);
            // Whoever began it went away, but this one is still here.
            let is_left = matches!(&answer, Err(e) if e.status == GONE) && !who.is_gone();
            if !is_left {
                return answer;
            }
        }
    }

    fn shared_bars(&self, ask: &BarAsk, who: &For) -> Bars {
        let now = now();
        let series = Alpaca::series(ask);
        if ask.end.is_none() {
            if let Some(bars) = self.within_widest(&series, ask.limit, who) {
                return bars;
            }
            lock(&self.widest).insert(series.clone(), ask.limit);
        }
        let is_settled = ask.end.is_some_and(|end| end < now - HOUR);
        let keep = if is_settled { HOUR } else { 10 * SECOND };
        let key = bars_key(&series, ask);
        let waiters = lock(&self.waiters).entry(key.clone()).or_default().clone();
        waiters.join(who);
        let all = waiters.together(who.background);
        let bars = self.bars.get(&key, keep, || Ok(Arc::new(self.load_bars(ask, now, &all)?)));
        lock(&self.waiters).remove(&key);
        bars
    }

    /// The same, unless Alpaca is busy: None then.
    pub fn bars_for_later(&self, ask: &BarAsk, who: &For) -> Option<Bars> {
        let series = Alpaca::series(ask);
        let kept = if ask.end.is_none() { self.within_widest(&series, ask.limit, who) } else { None };
        let kept = kept.or_else(|| self.bars.held(&bars_key(&series, ask)));
        kept.or_else(|| (!self.line.is_busy()).then(|| self.bars(ask, &For { background: true, ..who.clone() })))
    }

    fn load_bars(&self, ask: &BarAsk, now: Time, who: &For) -> Fetched {
        let BarAsk { ticker, interval, end, limit, overnight, dividends } = *ask;
        let timeframe = timeframe(interval)?;
        // The free plan has the whole market only up to 15 minutes ago. One exchange fills in the rest live.
        let is_delayed = !self.config.is_sip;
        let until = end.unwrap_or(now).min(if is_delayed { now - DELAY - MINUTE } else { Time::MAX });
        let base = Pages {
            timeframe,
            interval,
            start: BEGINNING.to_string(),
            end: Some(time_text(until)),
            limit,
            is_newest_first: true,
            feed: "sip",
            dividends,
        };
        let history = |feed: &'static str| {
            if !is_windowed(interval) {
                return self.page(ticker, &Pages { feed, limit: limit.min(PAGE), ..base.clone() }, who);
            }
            let fetch = |from: Time, to: Time| {
                let (start, end) = (time_text(from), Some(time_text(to)));
                let window = Pages { start, end, limit: PAGE, is_newest_first: false, feed, ..base.clone() };
                self.page(ticker, &window, who)
            };
            let span = if feed == OVERNIGHT { OVERNIGHT_WINDOW } else { WINDOW };
            let start = until - windows_for(interval, limit) * WINDOW;
            if end.is_some() {
                return in_windows(start, until, span, fetch);
            }
            let adjustment = if dividends { "all" } else { "split" };
            self.held.range(&format!("{ticker}|{timeframe}|{feed}|{adjustment}"), (start, until), span, fetch)
        };
        let recent = || {
            let start = until - if is_windowed(interval) { interval.ms() } else { DAY };
            let start = time_text(start);
            let recent = Pages { start, end: None, limit: PAGE, is_newest_first: false, feed: "iex", ..base.clone() };
            self.page(ticker, &recent, who)
        };
        std::thread::scope(|s| {
            let night = (overnight && is_by_session(interval)).then(|| s.spawn(|| history(OVERNIGHT)));
            let latest = (is_delayed && end.is_none()).then(|| s.spawn(recent));
            let listed = s.spawn(|| self.listing(ticker, who));
            let day = history("sip");
            let night = night.map(joined).transpose()?;
            let latest = latest.map(joined).transpose()?;
            let listed = listed.join().unwrap_or(0);
            let mut bars = newest(day?, limit);
            if let Some(night) = night {
                bars = newest(with_overnight(bars, night), limit);
            }
            if let Some(latest) = latest {
                bars = merge_recent(bars, &latest, self.is_settled(interval, until));
            }
            // Intraday bars go by ticker, so a reused one brings an earlier stock's history.
            bars.retain(|b| b.time >= listed);
            Ok(bars)
        })
    }

    /// Whether the whole market's last bar already is what it will stay.
    fn is_settled(&self, interval: Interval, until: Time) -> bool {
        let days = self.days();
        !is_by_session(interval) && !days.is_empty() && session_part(&days, until) != Some(Part::Regular)
    }

    /// When the stock that has this ticker now began to trade. Zero when that can't be found out.
    fn listing(&self, ticker: &str, who: &For) -> Time {
        let load = || {
            let first = Pages {
                timeframe: "1Day",
                interval: Interval::new(1, Unit::Day),
                start: BEGINNING.to_string(),
                end: None,
                limit: 1,
                is_newest_first: false,
                feed: "sip",
                dividends: false,
            };
            Ok(self.page(ticker, &first, who)?.first().map_or(0, |b| b.time))
        };
        self.listings.get(ticker, ACTIONS_KEPT, load).unwrap_or(0)
    }

    /// The newest bars of many stocks. None when it is for later and Alpaca is busy.
    pub fn bars_many(
        &self,
        tickers: &[String],
        interval: Interval,
        limit: usize,
        dividends: bool,
        who: &For,
    ) -> Result<Option<Arc<BarTable>>, HttpError> {
        let Some(batching) = batching(interval) else {
            return refuse(400, format!("Unsupported interval {interval}"));
        };
        if who.background && self.line.is_busy() {
            return Ok(None);
        }
        let key = format!("{interval}|{limit}|{dividends}|{}", tickers.join(","));
        let load = || self.load_many(tickers, interval, limit, dividends, batching, who);
        self.batches.get(&key, BATCH_KEPT, || Ok(Arc::new(load()?))).map(Some)
    }

    fn load_many(
        &self,
        tickers: &[String],
        interval: Interval,
        limit: usize,
        dividends: bool,
        (per_bar, pad, group): (f64, Time, Option<usize>),
        who: &For,
    ) -> Result<BarTable, HttpError> {
        let is_delayed = !self.config.is_sip;
        let until = now() - if is_delayed { DELAY + MINUTE } else { 0 };
        let start = until - (limit as f64 * per_bar).ceil() as Time - pad;
        let base = Pages {
            timeframe: timeframe(interval)?,
            interval,
            start: time_text(start),
            end: Some(time_text(until)),
            limit: PAGE,
            is_newest_first: false,
            feed: "sip",
            dividends,
        };
        let size = group.unwrap_or((PAGE / limit).max(1));
        let across = |feed: &'static str| -> Result<BarTable, HttpError> {
            let p = &Pages { feed, ..base.clone() };
            let load = |group: &'_ [String]| self.pages(group, p, 2 * group.len() + 5, who);
            let parts = together(tickers.chunks(size).map(|g| move || load(g)).collect());
            Ok(parts.into_iter().collect::<Result<Vec<BarTable>, HttpError>>()?.into_iter().flatten().collect())
        };
        let recent = || {
            let p = Pages { feed: "iex", start: time_text(until - DAY), end: None, ..base.clone() };
            self.pages(tickers, &p, 2 * tickers.len() + 5, who)
        };
        let (mut day, mut night, latest) = std::thread::scope(|s| {
            let night = is_by_session(interval).then(|| s.spawn(|| across(OVERNIGHT)));
            let latest = is_delayed.then(|| s.spawn(recent));
            let day = across("sip");
            let night = night.map(joined).transpose()?.unwrap_or_default();
            Ok::<_, HttpError>((day?, night, latest.map(joined).transpose()?.unwrap_or_default()))
        })?;
        let is_settled = self.is_settled(interval, until);
        let bars = |ticker: &String| {
            let take = |from: &mut BarTable| from.remove(ticker).unwrap_or_default();
            let bars = with_overnight(take(&mut day), take(&mut night));
            let recent = latest.get(ticker).map_or(&[][..], Vec::as_slice);
            (ticker.clone(), newest(merge_recent(bars, recent, is_settled), limit))
        };
        Ok(tickers.iter().map(bars).collect())
    }

    pub(crate) fn snapshots(&self, symbols: &str, feed: &str, who: &For) -> Shared<HashMap<String, Snapshot>> {
        let url = format!("{DATA_URL}/v2/stocks/snapshots?{}", query(&[("symbols", symbols), ("feed", feed)]));
        let body = self.line.get(&url, who)?;
        Ok(Arc::new(body.entries().iter().map(|(s, v)| (s.clone(), Snapshot::read(v))).collect()))
    }

    /// Prices now, and how many requests they took.
    pub fn quotes(self: &Arc<Alpaca>, tickers: &[String]) -> Result<(Vec<Quote>, usize), HttpError> {
        let now = now();
        let is_open = self.calendar(this_year()).map_or(true, |days| in_session(&days, now));
        // Outside trading hours one exchange knows only its own last trades, which aren't the official close.
        let feed = match (self.config.is_sip, is_open) {
            (true, _) => "sip",
            (false, true) => "iex",
            (false, false) => "delayed_sip",
        };
        // Outside the regular hours almost no single stock trades on it, so its last trade is the 4 pm close.
        let is_extended = feed == "iex" && self.extended_part(now).is_some();
        // The free plan sees the overnight venue only 15 minutes late.
        let is_night = feed == "delayed_sip";
        let calls = AtomicUsize::new(0);
        let spend = || {
            calls.fetch_add(1, Ordering::Relaxed);
        };
        let mut out = Vec::new();
        for batch in tickers.chunks(SNAPSHOT_BATCH) {
            let symbols = batch.join(",");
            if feed == "iex" && !self.whole_market_asked.has(&symbols) {
                spend();
                self.refresh_whole_market(&symbols);
            }
            let late = |feed: &str| {
                let load = || {
                    spend();
                    self.snapshots(&symbols, feed, &For::SOMEONE)
                };
                self.delayed.get(&format!("{feed}|{symbols}"), DELAYED_KEPT, load).unwrap_or_default()
            };
            spend();
            let (live, delayed, night) = std::thread::scope(|s| {
                let delayed = is_extended.then(|| s.spawn(|| late("delayed_sip")));
                let night = is_night.then(|| s.spawn(|| late("overnight")));
                let live = self.snapshots(&symbols, feed, &For::SOMEONE);
                let got =
                    |t: Option<std::thread::ScopedJoinHandle<_>>| t.and_then(|t| t.join().ok()).unwrap_or_default();
                (live, got(delayed), got(night))
            });
            let live = live?;
            let days = self.days();
            let is_closed = |s: &Snapshot| s.trade.is_some_and(|t| session_part(&days, t.time).is_none());
            let last_bars = if live.values().any(is_closed) {
                self.last_session_bars(&symbols, &days, now, &spend)
            } else {
                Arc::default()
            };
            let whole = lock(&self.whole_market);
            for ticker in batch {
                let Some(raw) = live.get(ticker) else {
                    continue;
                };
                let last_bar = last_bars.get(ticker).copied();
                let snap = market_trade(*raw, &days, last_bar);
                let late = delayed.get(ticker).map(|s| market_trade(*s, &days, last_bar));
                let late_trade = newer_trade(&snap, late.as_ref());
                let nightly = night.get(ticker).filter(|s| s.trade.is_some_and(|t| overnight_open(&days, t.time)));
                let night_trade = newer_trade(&snap, nightly.filter(|_| late_trade.is_none()));
                let trade = late_trade.or(night_trade).or(snap.trade);
                let day_close = |s: &Snapshot| s.day.map(|d| d.bar.close);
                let Some(price) = trade.map(|t| t.price).or_else(|| day_close(&snap)) else {
                    continue;
                };
                let time = trade.map(|t| t.time);
                let late = late.filter(|_| late_trade.is_some());
                let is_overnight = night_trade.is_some_and(|t| session_part(&days, t.time).is_none());
                let is_good = |(at, _): &&(Time, Snapshot)| feed == "iex" && *at > now - WHOLE_MARKET_GOOD;
                let whole = whole.get(ticker).filter(is_good).map(|(_, s)| s);
                let volume = if feed == "iex" { whole } else { Some(&snap) };
                out.push(Quote {
                    ticker: ticker.clone(),
                    price,
                    previous: official_previous_close(&snap, whole, time.unwrap_or(now)),
                    regular: late.as_ref().and_then(day_close).or_else(|| day_close(&snap)),
                    time,
                    part: if is_overnight { Some("overnight") } else { quote_part(&days, time, now) },
                    volume: volume.and_then(|s| s.day).map(|d| d.bar.volume),
                    is_late: late_trade.is_some() || night_trade.is_some(),
                });
            }
        }
        Ok((out, calls.into_inner()))
    }

    /// The last minute traded in the last session. Empty while it can't be had: the free plan keeps back the latest 15
    /// minutes.
    fn last_session_bars(
        &self,
        symbols: &str,
        days: &[TradingDay],
        now: Time,
        spend: &(dyn Fn() + Sync),
    ) -> Arc<HashMap<String, Bar>> {
        let Some(day) = days.iter().rfind(|d| d.at(d.post) <= now) else {
            return Arc::default();
        };
        let load = || {
            spend();
            let (start, end) = (time_text(day.at(day.close)), time_text(day.at(day.post)));
            let pairs = [
                ("symbols", symbols),
                ("timeframe", "1Min"),
                ("start", &start),
                ("end", &end),
                ("limit", "10000"),
                ("sort", "desc"),
                ("feed", "sip"),
            ];
            let body = self.line.get(&format!("{DATA_URL}/v2/stocks/bars?{}", query(&pairs)), &For::LATER)?;
            let last = |(s, bars): &(String, Json)| Some((s.clone(), read_raw_bar(bars.at(0))?));
            Ok(Arc::new(body.get("bars").entries().iter().filter_map(last).collect()))
        };
        self.last_bars.get(&format!("{}|{symbols}", day.day), LAST_BARS_KEPT, load).unwrap_or_default()
    }

    /// One exchange's own volume is a few percent of the market's, and its last trade of a day isn't the official close.
    /// Nothing waits for this: the next round of quotes carries what it found.
    fn refresh_whole_market(self: &Arc<Alpaca>, symbols: &str) {
        let (own, symbols) = (self.clone(), symbols.to_string());
        apart(move || {
            let load = || {
                let found = own.snapshots(&symbols, "delayed_sip", &For::SOMEONE)?;
                let at = now();
                lock(&own.whole_market).extend(found.iter().map(|(s, snap)| (s.clone(), (at, *snap))));
                Ok(())
            };
            let _ = own.whole_market_asked.get(&symbols, WHOLE_MARKET_KEPT, load);
        });
    }
}

fn bars_key(series: &str, ask: &BarAsk) -> String {
    format!("{series}|{}|{}", ask.end.map(|e| e.to_string()).unwrap_or_default(), ask.limit)
}

fn newest(mut bars: Vec<Bar>, limit: usize) -> Vec<Bar> {
    bars.drain(..bars.len().saturating_sub(limit));
    bars
}

fn joined<T>(thread: std::thread::ScopedJoinHandle<Result<T, HttpError>>) -> Result<T, HttpError> {
    thread.join().unwrap_or_else(|_| refuse(500, "Something went wrong"))
}

pub fn this_year() -> i64 {
    Date::of(now()).year
}
