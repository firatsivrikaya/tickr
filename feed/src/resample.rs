use crate::time::{apart, now};
use crate::{
    Ask, Bars, Feed, FeedError, Following, Link, Live, OnLive, OnTicker, PAGE, Start, Trouble, Unwanted, lock, since,
    together,
};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, HOUR, Time};
use tickr_base::interval::{Interval, Unit, Zone};
use tickr_base::session::Session;
use tickr_market::bars::{group, is_intraday, regular_base, resample, resample_regular, session_bucket};
use tickr_market::hours::Hours;
use tickr_market::phase::Ticker;
use tickr_market::symbol::Listing;

const MOST_ROWS: usize = 5000;
/// How much of the first page's reach the others are counted on for, so that few of them take a second request.
const SURE_REACH: f64 = 0.92;
/// How many bars a day has with its extended hours, for each two of the regular session.
const EXTENDED_SHARE: usize = 5;
const ONE_DAY: Interval = Interval::new(1, Unit::Day);
/// Session days are built from hours: every market's sessions open and close on the hour.
const SESSION_BASE: Interval = Interval::new(1, Unit::Hour);

/// What a source offers.
#[derive(Clone, Copy)]
pub struct Profile {
    pub natives: &'static [Interval],
    pub zone: Zone,
    /// Whether it makes a live bar of any length itself.
    pub live_any_interval: bool,
    pub page: usize,
    /// The hours of markets whose source goes on around the clock.
    pub hours: fn(&str) -> Option<Hours>,
}

impl Profile {
    pub const fn new(natives: &'static [Interval], zone: Zone) -> Profile {
        Profile { natives, zone, live_any_interval: false, page: PAGE, hours: |_| None }
    }
}

type Bucket = Arc<dyn Fn(Time) -> Option<Time> + Send + Sync>;

/// The smaller bars the forming one was made of.
#[derive(Clone)]
struct Parts {
    rows: Vec<Bar>,
    base: Interval,
    sessions: Vec<Session>,
}

struct Rows {
    rows: Vec<Bar>,
    /// Whether the source has nothing older.
    is_all: bool,
}

struct Inner {
    feed: Arc<dyn Feed>,
    profile: Profile,
    forming: Mutex<HashMap<String, Parts>>,
}

/// Makes the intervals a source doesn't have from those it does.
#[derive(Clone)]
pub struct Resampling(Arc<Inner>);

fn session_day_bucket(interval: Interval, hours: Hours) -> impl Fn(Time) -> Option<Time> + Send + Sync + 'static {
    move |t| hours.session_day(t).map(|day| interval.start(day * DAY, Zone::Utc))
}

fn last(mut bars: Vec<Bar>, limit: usize) -> Vec<Bar> {
    bars.drain(..bars.len().saturating_sub(limit));
    bars
}

fn joined(mut older: Vec<Bar>, newer: &[Bar]) -> Vec<Bar> {
    older.extend_from_slice(newer);
    older
}

fn missing(interval: Interval, what: &str) -> FeedError {
    FeedError::new(Trouble::NotFound, format!("{} {what} aren't available for this market.", interval.label()))
}

impl Resampling {
    pub fn new(feed: Arc<dyn Feed>, profile: Profile) -> Resampling {
        Resampling(Arc::new(Inner { feed, profile, forming: Mutex::default() }))
    }

    fn hours(&self, symbol: &str) -> Option<Hours> {
        (self.0.profile.hours)(symbol)
    }

    fn is_by_session(&self, symbol: &str, interval: Interval, regular_hours: bool) -> bool {
        self.hours(symbol).is_some() || (regular_hours && is_intraday(interval) && self.0.feed.has_sessions())
    }

    fn sessions_of(
        &self,
        symbol: &str,
        from: Time,
        to: Time,
        is_extended: bool,
    ) -> Result<Option<Vec<Session>>, FeedError> {
        let Some(hours) = self.hours(symbol) else {
            return self.0.feed.sessions(symbol, from, to);
        };
        let mut sessions = hours.sessions(from, to);
        if is_extended {
            sessions.iter_mut().for_each(|s| (s.open, s.close) = (s.pre_open, s.post_close));
        }
        Ok(Some(sessions))
    }

    fn session_days(&self, symbol: &str, interval: Interval, hours: Hours, ask: &Ask) -> Bars {
        let limit = ask.count();
        let needed = (limit + 1) * (interval.ms() / HOUR) as usize;
        let Rows { rows, is_all } = self.base_rows(symbol, SESSION_BASE, needed, ask, MOST_ROWS)?;
        let mut days = group(&rows, session_day_bucket(ONE_DAY, hours));
        let is_short = days.len() < needed.div_ceil(24) && self.0.profile.natives.contains(&ONE_DAY);
        if is_short {
            if !is_all && !days.is_empty() {
                days.remove(0);
            }
            let before = days.first().map(|d| d.time).or(ask.end).unwrap_or_else(now);
            let older =
                Ask { regular_hours: false, dividends: false, ..ask.page(Some(before - 1), needed.div_ceil(24)) };
            let mut older = self.0.feed.bars(symbol, ONE_DAY, &older)?;
            older.retain(|c| c.time < before && hours.session_day(c.time + DAY / 2).is_some());
            days = joined(older, &days);
        }
        let mut bars = if interval == ONE_DAY { days } else { resample(&days, interval, Zone::Utc) };
        if !is_short && !is_all && !bars.is_empty() {
            bars.remove(0);
        }
        Ok(last(bars, limit))
    }

    fn regular_base(
        &self,
        symbol: &str,
        interval: Interval,
        around: Time,
        is_extended: bool,
    ) -> Result<(Interval, Time), FeedError> {
        let recent = self.sessions_of(symbol, around - 14 * DAY, around + DAY, is_extended)?.unwrap_or_default();
        // The longest session, as a holiday's early close at 13:15 would ask every other day for 15m bars too.
        let longest = recent.iter().rev().max_by_key(|s| s.close - s.open);
        let closed = || FeedError::new(Trouble::Unavailable, "The trading calendar is unavailable right now.");
        let session = longest.ok_or_else(closed)?;
        let Profile { zone, natives, .. } = self.0.profile;
        let past = |t: Time| t - zone.day_start(t);
        let base = regular_base(interval, natives, past(session.open), past(session.close));
        Ok((base.ok_or_else(|| missing(interval, "regular-hours bars"))?, session.close - session.open))
    }

    fn session_rows(
        &self,
        symbol: &str,
        interval: Interval,
        base: Interval,
        needed: usize,
        ask: &Ask,
    ) -> Result<Rows, FeedError> {
        let Rows { mut rows, mut is_all } = self.base_rows(symbol, base, needed, ask, MOST_ROWS)?;
        if self.hours(symbol).is_none() {
            return Ok(Rows { rows, is_all });
        }
        // What the exact bars don't reach is filled in with larger ones that still tile the interval.
        let fits = |n: &Interval| is_intraday(*n) && n.ms() > base.ms() && interval.ms() % n.ms() == 0;
        let mut larger: Vec<Interval> = self.0.profile.natives.iter().copied().filter(fits).collect();
        larger.sort_by_key(|n| n.ms());
        let mut start = rows.first().map(|r| r.time);
        let mut left = (needed as i64 - rows.len() as i64) * base.ms();
        for size in larger.into_iter().map(|size| (size, size.ms())) {
            if left <= 0 {
                break;
            }
            let (size, ms) = size;
            let end = start.map_or(ask.end, |start| Some(start - 1));
            let count = (left as u64).div_ceil(ms as u64) as usize;
            let older = self.base_rows(symbol, size, count, &Ask { end, ..ask.clone() }, MOST_ROWS)?;
            let mut before = older.rows;
            before.retain(|c| start.is_none_or(|start| c.time + ms <= start));
            start = before.first().map(|c| c.time).or(start);
            left -= before.len() as i64 * ms;
            // Half way in, a bar falls in the session it is mostly of.
            before.iter_mut().for_each(|c| c.time += ms / 2);
            rows = joined(before, &rows);
            is_all = older.is_all;
        }
        Ok(Rows { rows, is_all })
    }

    fn regular(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        let (ms, limit, is_extended) = (interval.ms(), ask.count(), !ask.regular_hours);
        let (base, session) = self.regular_base(symbol, interval, ask.end.unwrap_or_else(now), is_extended)?;
        let factor = (ms / base.ms()).max(1) as usize;
        let in_session = if factor == 1 { limit } else { (limit + 1) * factor };
        // A source that goes on around the clock gives every hour of the day, and only the session's rows make bars.
        let is_filtered = self.hours(symbol).is_some();
        let mut needed =
            if is_filtered { (in_session as u64 * DAY as u64).div_ceil(session as u64) as usize } else { in_session };
        let mut end = ask.end;
        loop {
            let ask_now = Ask { end, ..ask.clone() };
            let Rows { rows, is_all } = match ask.since.filter(|_| !is_filtered) {
                Some(since) => self.rows_since(symbol, base, since, needed * EXTENDED_SHARE / 2, &ask_now)?,
                None => self.session_rows(symbol, interval, base, needed, &ask_now)?,
            };
            let (Some(first), Some(newest)) = (rows.first(), rows.last()) else {
                return Ok(Vec::new());
            };
            let sessions = self.sessions_of(symbol, first.time - DAY, newest.time + DAY, is_extended)?;
            let sessions = sessions.unwrap_or_default();
            let mut bars = resample_regular(&rows, ms, &sessions);
            if bars.is_empty() && !is_all {
                (end, needed) = (Some(first.time - 1), MOST_ROWS);
                continue;
            }
            let bucket = |r: &Bar| session_bucket(r.time, ms, &sessions);
            let first_regular = rows.iter().find(|r| bucket(r).is_some());
            // The oldest bar may have lost its beginning to where the rows were cut.
            if !is_all && first_regular.is_some_and(|r| bars.first().is_some_and(|b| b.time < r.time)) {
                bars.remove(0);
            }
            if let Some(forming) = bars.last().filter(|_| ask.end.is_none()) {
                let rows = rows.iter().copied().filter(|r| bucket(r) == Some(forming.time)).collect();
                self.remember(session_key(symbol, interval, is_extended), Parts { rows, base, sessions });
            }
            return Ok(if ask.since.is_some() { bars } else { last(bars, limit) });
        }
    }

    fn remember(&self, key: String, parts: Parts) {
        lock(&self.0.forming).insert(key, parts);
    }

    /// Where the source fills whole pages, those after the first are asked for side by side at end times one page's
    /// span apart: where the market has gaps a page reaches further back than one span, so pages can overlap but never
    /// leave holes. A source that returns short pages (Alpaca splits answers by time) is walked one page at a time, as
    /// are the pages still missing where overlaps left the others short. Only an empty page proves there is no more.
    fn base_rows(
        &self,
        symbol: &str,
        base: Interval,
        needed: usize,
        ask: &Ask,
        most: usize,
    ) -> Result<Rows, FeedError> {
        let page = self.0.profile.page;
        let wanted = needed.min(most);
        let pages = wanted.div_ceil(page).max(1);
        let load = |end: Option<Time>, limit: usize| {
            let ask = Ask { dividends: false, ..ask.page(end, limit) };
            self.0.feed.bars(symbol, base, &ask)
        };
        let mut rows = load(ask.end, if pages == 1 { wanted } else { page })?;
        let Some(first) = rows.first().map(|r| r.time) else {
            return Ok(Rows { rows, is_all: true });
        };
        if pages == 1 {
            return Ok(Rows { rows, is_all: false });
        }
        let is_whole = rows.len() >= page;
        if is_whole {
            let span = page as i64 * base.ms();
            let jobs = (0..pages as i64 - 1).map(|k| move || load(Some(first - 1 - k * span), page)).collect();
            let older = together(jobs).into_iter().collect::<Result<Vec<Vec<Bar>>, FeedError>>()?;
            let is_all = older.iter().any(Vec::is_empty);
            rows.extend(older.into_iter().flatten());
            rows.sort_by_key(|r| r.time);
            rows.dedup_by_key(|r| r.time);
            if is_all {
                return Ok(Rows { rows, is_all });
            }
        }
        for _ in 1..pages {
            if is_whole && rows.len() >= wanted {
                break;
            }
            let older = load(Some(rows[0].time - 1), page)?;
            if older.is_empty() {
                return Ok(Rows { rows, is_all: true });
            }
            rows = joined(older, &rows);
        }
        Ok(Rows { rows, is_all: false })
    }

    /// Every bar back to a moment. The first page shows how far one reaches, whatever hours the market keeps, and the
    /// rest is split into stretches a little shorter than that, each loaded until it is whole.
    fn rows_since(&self, symbol: &str, base: Interval, since: Time, most: usize, ask: &Ask) -> Result<Rows, FeedError> {
        let page = self.0.profile.page;
        let load = |end: Option<Time>, limit: usize| {
            let ask = Ask { dividends: false, ..ask.page(end, limit) };
            self.0.feed.bars(symbol, base, &ask)
        };
        let mut rows = load(ask.end, page)?;
        let (Some(first), Some(last)) = (rows.first().map(|r| r.time), rows.last().map(|r| r.time)) else {
            return Ok(Rows { rows, is_all: true });
        };
        if first <= since {
            return Ok(Rows { rows, is_all: false });
        }
        let ms = base.ms();
        let reach = (((ask.end.unwrap_or(last) - first) as f64 * SURE_REACH) as Time).max(ms);
        let allowed = (most.div_ceil(rows.len()) as i64 - 1).max(1);
        let lanes = ((first - since) as u64).div_ceil(reach as u64).min(allowed as u64) as i64;
        let oldest = since.max(first - lanes * reach);
        let stretch = |k: i64| -> Result<Rows, FeedError> {
            let from = oldest.max(first - (k + 1) * reach);
            let (mut rows, mut end) = (Vec::new(), first - k * reach - 1);
            while end >= from {
                let limit = if rows.is_empty() { page } else { page.min(((end - from) / ms) as usize + 2) };
                let older = load(Some(end), limit)?;
                let Some(first) = older.first() else {
                    return Ok(Rows { rows, is_all: true });
                };
                end = first.time - 1;
                rows = joined(older, &rows);
            }
            Ok(Rows { rows, is_all: false })
        };
        let mut is_all = false;
        for part in together((0..lanes).map(|k| move || stretch(k)).collect()) {
            let part = part?;
            is_all |= part.is_all;
            rows.extend(part.rows);
        }
        rows.sort_by_key(|r| r.time);
        rows.dedup_by_key(|r| r.time);
        Ok(Rows { rows, is_all })
    }

    /// The newest smaller bars, back to before the forming bar began.
    fn forming_rows(&self, symbol: &str, base: Interval, bucket: &Bucket, regular_hours: bool) -> Bars {
        let limit = self.0.profile.page.min(PAGE);
        let ask = Ask { regular_hours, ..Ask::latest(limit) };
        let mut rows = self.0.feed.bars(symbol, base, &ask)?;
        let newest = rows.iter().filter_map(|c| bucket(c.time)).max();
        while !rows.is_empty()
            && rows.len() < MOST_ROWS
            && !rows.iter().any(|c| bucket(c.time) < newest && bucket(c.time).is_some())
        {
            let older = self.0.feed.bars(symbol, base, &ask.page(Some(rows[0].time - 1), limit))?;
            if older.is_empty() {
                break;
            }
            rows = joined(older, &rows);
        }
        Ok(rows)
    }

    fn follow_base(&self, symbol: &str, base: Interval, way: Way, on: OnLive) -> Following {
        let follower = Arc::new(Mutex::new(Follower {
            bucket_of: way.bucket.clone(),
            parts: BTreeMap::new(),
            bucket: Time::MIN,
            is_synced: false,
            was_open: false,
            pending: Vec::new(),
            on: on.clone(),
        }));
        let stopped = Unwanted::default();
        let sync = Arc::new(Catching {
            feed: self.clone(),
            symbol: symbol.to_string(),
            base,
            bucket: way.bucket,
            prepare: way.prepare,
            seed: way.seed,
            regular_hours: way.regular_hours,
            follower: follower.clone(),
            stopped: stopped.clone(),
        });
        let cached = way.cached.filter(|rows| {
            let begins = rows.first().and_then(|c| (sync.bucket)(c.time));
            begins.is_some() && begins == way.seed.map(|s| s.time)
        });
        if let Some(rows) = cached {
            let mut own = lock(&follower);
            rows.into_iter().for_each(|c| {
                own.add(c);
            });
            own.is_synced = true;
            drop(own);
            let sync = sync.clone();
            apart(move || (sync.prepare)());
        } else {
            let sync = sync.clone();
            apart(move || sync.run());
        }
        let hear = move |live| match live {
            Live::Bar(bar) => lock(&follower).hear(bar),
            Live::Gap => on(Live::Gap),
            Live::State(link) => {
                on(Live::State(link));
                if link != Link::Open {
                    return;
                }
                let mut own = lock(&follower);
                // What was missed while the connection was down has to be asked for.
                if std::mem::replace(&mut own.was_open, true) {
                    own.is_synced = false;
                    let sync = sync.clone();
                    apart(move || sync.run());
                }
            }
        };
        let start = Start { seed: None, regular_hours: way.regular_hours, dividends: false };
        let following = self.0.feed.follow(symbol, base, start, Arc::new(hear));
        Following::until(move || {
            stopped.give_up();
            drop(following);
        })
    }

    fn follow_regular(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following {
        let (ms, is_extended) = (interval.ms(), !start.regular_hours);
        let cached = lock(&self.0.forming).get(&session_key(symbol, interval, is_extended)).cloned();
        let sessions = Arc::new(Mutex::new(cached.as_ref().map(|c| c.sessions.clone()).unwrap_or_default()));
        let (own, name, known) = (self.clone(), symbol.to_string(), sessions.clone());
        let prepare = move || {
            let now = now();
            // The sessions known so far go on for weeks.
            if let Ok(Some(fresh)) = own.sessions_of(&name, now - 3 * DAY, now + 30 * DAY, is_extended)
                && !fresh.is_empty()
            {
                *lock(&known) = fresh;
            }
        };
        let way = Way {
            bucket: Arc::new(move |t| session_bucket(t, ms, &lock(&sessions))),
            prepare: Arc::new(prepare),
            cached: cached.as_ref().map(|c| c.rows.clone()),
            regular_hours: true,
            seed: start.seed,
        };
        if let Some(cached) = cached {
            return self.follow_base(symbol, cached.base, way, on);
        }
        let begun: Arc<Mutex<Option<Following>>> = Arc::new(Mutex::new(Some(Following::none())));
        let (own, name, slot) = (self.clone(), symbol.to_string(), begun.clone());
        apart(move || {
            let Ok((base, _)) = own.regular_base(&name, interval, now(), is_extended) else {
                return;
            };
            let following = own.follow_base(&name, base, way, on);
            let mut slot = lock(&slot);
            // Empty once nobody wants it any more.
            if slot.is_some() {
                *slot = Some(following);
            }
        });
        Following::until(move || {
            let begun = lock(&begun).take();
            drop(begun);
        })
    }

    /// The last session's close, which stands while a market is shut.
    fn session_close(&self, symbol: &str) -> Option<Ticker> {
        let ask = Ask { regular_hours: true, background: true, ..Ask::latest(2) };
        let days = self.bars(symbol, ONE_DAY, &ask).ok()?;
        let last = days.last()?;
        let before = if days.len() > 1 { days[0].close } else { last.open };
        Some(since(symbol, last.close, before, None))
    }
}

fn session_key(symbol: &str, interval: Interval, is_extended: bool) -> String {
    format!("{symbol}|{interval}|{}", if is_extended { "all" } else { "regular" })
}

/// How to follow a longer bar by way of a shorter one.
struct Way {
    bucket: Bucket,
    prepare: Arc<dyn Fn() + Send + Sync>,
    cached: Option<Vec<Bar>>,
    regular_hours: bool,
    seed: Option<Bar>,
}

struct Follower {
    bucket_of: Bucket,
    parts: BTreeMap<Time, Bar>,
    bucket: Time,
    is_synced: bool,
    was_open: bool,
    /// What came before it was known what the bar holds so far.
    pending: Vec<Bar>,
    on: OnLive,
}

impl Follower {
    fn add(&mut self, bar: Bar) -> bool {
        let Some(start) = (self.bucket_of)(bar.time).filter(|start| *start >= self.bucket) else {
            return false;
        };
        if start > self.bucket {
            self.parts.clear();
            self.bucket = start;
        }
        self.parts.insert(bar.time, bar);
        true
    }

    fn tell(&self) {
        let parts: Vec<Bar> = self.parts.values().copied().collect();
        if let Some(bar) = group(&parts, |_| Some(self.bucket)).first() {
            (self.on)(Live::Bar(*bar));
        }
    }

    fn hear(&mut self, bar: Bar) {
        if !self.is_synced {
            self.pending.push(bar);
        } else if self.add(bar) {
            self.tell();
        }
    }
}

/// Finds out what the forming bar holds so far.
struct Catching {
    feed: Resampling,
    symbol: String,
    base: Interval,
    bucket: Bucket,
    prepare: Arc<dyn Fn() + Send + Sync>,
    seed: Option<Bar>,
    regular_hours: bool,
    follower: Arc<Mutex<Follower>>,
    stopped: Unwanted,
}

impl Catching {
    fn run(&self) {
        (self.prepare)();
        let recent = self.feed.forming_rows(&self.symbol, self.base, &self.bucket, self.regular_hours);
        let mut own = lock(&self.follower);
        if self.stopped.is_given_up() {
            return;
        }
        if let Ok(recent) = recent {
            recent.iter().for_each(|c| {
                own.add(*c);
            });
            let bucket = own.bucket;
            let reaches_back = recent.iter().any(|c| (self.bucket)(c.time).is_some_and(|b| b < bucket));
            if let Some(seed) = self.seed.filter(|s| s.time == bucket && !reaches_back) {
                // The rows don't reach back to the bar's beginning, so the seed stands in for what is before them.
                if !own.parts.contains_key(&bucket) {
                    let later: f64 = own.parts.values().map(|c| c.volume).sum();
                    let volume = (seed.volume - later).max(0.0);
                    own.parts.insert(bucket, Bar { close: seed.open, volume, bought: f64::NAN, ..seed });
                }
            }
        }
        own.is_synced = true;
        for bar in std::mem::take(&mut own.pending) {
            own.add(bar);
        }
        own.tell();
    }
}

impl Feed for Resampling {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        if self.is_by_session(symbol, interval, ask.regular_hours) {
            return match self.hours(symbol).filter(|_| !is_intraday(interval)) {
                Some(hours) => self.session_days(symbol, interval, hours, ask),
                None => self.regular(symbol, interval, ask),
            };
        }
        let Profile { natives, zone, page, .. } = self.0.profile;
        let base = interval.base(natives).ok_or_else(|| missing(interval, "bars"))?;
        let limit = ask.count();
        if base == interval {
            if let Some(since) = ask.since {
                return Ok(self.rows_since(symbol, interval, since, limit, ask)?.rows);
            }
            if limit > page {
                return Ok(last(self.base_rows(symbol, interval, limit, ask, limit)?.rows, limit));
            }
            return self.0.feed.bars(symbol, interval, &Ask { dividends: false, ..ask.clone() });
        }
        let factor = ((interval.ms() as f64 / base.ms() as f64).round() as usize).max(1);
        let needed = (limit + 1) * factor;
        let Rows { rows, is_all } = match ask.since {
            Some(since) => self.rows_since(symbol, base, since, needed, ask)?,
            None => self.base_rows(symbol, base, needed, ask, MOST_ROWS)?,
        };
        let mut bars = resample(&rows, interval, zone);
        // The oldest bar may have lost its beginning to where the rows were cut.
        if !is_all && bars.first().is_some_and(|b| b.time < rows[0].time) {
            bars.remove(0);
        }
        if let Some(forming) = bars.last().filter(|_| ask.end.is_none()) {
            let rows = rows.iter().copied().filter(|r| r.time >= forming.time).collect();
            self.remember(format!("{symbol}|{interval}"), Parts { rows, base, sessions: Vec::new() });
        }
        Ok(if ask.since.is_some() { bars } else { last(bars, limit) })
    }

    fn follow(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following {
        let Profile { natives, zone, live_any_interval, .. } = self.0.profile;
        if self.is_by_session(symbol, interval, start.regular_hours) {
            let Some(hours) = self.hours(symbol).filter(|_| !is_intraday(interval)) else {
                return self.follow_regular(symbol, interval, start, on);
            };
            let bucket: Bucket = Arc::new(session_day_bucket(interval, hours));
            let way = Way { bucket, prepare: Arc::new(|| {}), cached: None, regular_hours: true, seed: start.seed };
            return self.follow_base(symbol, SESSION_BASE, way, on);
        }
        let Some(base) = interval.base(natives) else {
            return Following::none();
        };
        if base == interval || live_any_interval {
            return self.0.feed.follow(symbol, interval, Start { seed: start.seed, ..Start::default() }, on);
        }
        let cached = lock(&self.0.forming).get(&format!("{symbol}|{interval}")).map(|p| p.rows.clone());
        let bucket: Bucket = Arc::new(move |t| Some(interval.start(t, zone)));
        let way = Way { bucket, prepare: Arc::new(|| {}), cached, regular_hours: false, seed: start.seed };
        self.follow_base(symbol, base, way, on)
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        if !symbols.iter().any(|s| self.hours(s).is_some()) {
            return self.0.feed.tickers(symbols, on);
        }
        let shut: Arc<Mutex<HashSet<String>>> = Arc::default();
        let stopped = Unwanted::default();
        let (own, is_stopped) = (self.clone(), stopped.clone());
        let hear = move |t: Ticker| {
            let is_open = own.hours(&t.symbol).is_none_or(|hours| hours.session_day(now()).is_some());
            if is_open {
                lock(&shut).remove(&t.symbol);
                on(t);
            } else if lock(&shut).insert(t.symbol.clone()) {
                let (own, shut, on, stopped) = (own.clone(), shut.clone(), on.clone(), is_stopped.clone());
                apart(move || {
                    let close = own.session_close(&t.symbol);
                    if let Some(close) = close.filter(|_| !stopped.is_given_up() && lock(&shut).contains(&t.symbol)) {
                        on(close);
                    }
                });
            }
        };
        let following = self.0.feed.tickers(symbols, Arc::new(hear));
        Following::until(move || {
            stopped.give_up();
            drop(following);
        })
    }

    fn supports(&self, _symbol: &str, interval: Interval) -> bool {
        interval.base(self.0.profile.natives).is_some()
    }

    fn has_sessions(&self) -> bool {
        true
    }

    fn sessions(&self, symbol: &str, from: Time, to: Time) -> Result<Option<Vec<Session>>, FeedError> {
        self.sessions_of(symbol, from, to, false)
    }

    fn zone(&self, _symbol: &str) -> Zone {
        self.0.profile.zone
    }

    fn search(&self, query: &str) -> Result<Vec<Listing>, FeedError> {
        self.0.feed.search(query)
    }

    fn source_note(&self, symbol: &str) -> Option<String> {
        self.0.feed.source_note(symbol)
    }

    fn on_source_change(&self, on: Arc<dyn Fn() + Send + Sync>) -> Following {
        self.0.feed.on_source_change(on)
    }
}
