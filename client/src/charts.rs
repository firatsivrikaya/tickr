//! The bars charts open with: from memory or the disk at once, then the newest from their source.

use crate::markets::Markets;
use std::collections::{HashMap, HashSet, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Time};
use tickr_base::interval::{Interval, Unit};
use tickr_feed::cache::Cache;
use tickr_feed::time::now;
use tickr_feed::{Ask, Bars, Feed, FeedError, PAGE, Trouble, Unwanted, lock};
use tickr_market::symbol::{Market, market_of};

/// What a chart shows.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ChartOf {
    pub symbol: String,
    pub interval: Interval,
    pub regular_hours: bool,
    pub dividends: bool,
}

const JUST_NOW: Time = 10_000;
/// Shown until the newest bars arrive, so a long weekend or a holiday still opens at once.
const SHOWN_FOR: Time = 10 * DAY;
const MOST_BARS: usize = 250_000;
const MOST_FILES: usize = 250;
const MARK: &[u8; 8] = b"tickr b1";

struct Held {
    of: ChartOf,
    bars: Arc<Vec<Bar>>,
    at: Time,
}

/// Charts by when they were last used, the latest last.
#[derive(Default)]
struct Memory {
    charts: VecDeque<Held>,
    /// Those whose bars came from their own source in this session, and may be kept.
    confirmed: HashSet<ChartOf>,
}

impl Memory {
    fn get(&mut self, of: &ChartOf) -> Option<(Arc<Vec<Bar>>, Time)> {
        let k = self.charts.iter().position(|h| h.of == *of)?;
        let held = self.charts.remove(k)?;
        let found = (held.bars.clone(), held.at);
        self.charts.push_back(held);
        (now() - found.1 <= SHOWN_FOR).then_some(found)
    }

    fn put(&mut self, of: &ChartOf, bars: Arc<Vec<Bar>>) {
        self.charts.retain(|h| h.of != *of);
        if bars.is_empty() {
            return;
        }
        self.charts.push_back(Held { of: of.clone(), bars, at: now() });
        let mut count: usize = self.charts.iter().map(|h| h.bars.len()).sum();
        while count > MOST_BARS && self.charts.len() > 1 {
            count -= self.charts.pop_front().map_or(0, |h| h.bars.len());
        }
    }
}

pub struct Charts {
    markets: Arc<Markets>,
    folder: PathBuf,
    memory: Mutex<Memory>,
    /// Loads on their way, which charts that open meanwhile share.
    loads: Cache<Arc<Vec<Bar>>, FeedError>,
}

/// Whether past prices were changed since these were loaded, as a dividend or a split does.
pub fn is_rescaled(held: &[Bar], fresh: &[Bar]) -> bool {
    let Some(first) = fresh.first() else {
        return false;
    };
    let same = held.binary_search_by_key(&first.time, |c| c.time).ok().map(|k| held[k].close);
    same.is_some_and(|close| (close / first.close - 1.0).abs() > 1e-5)
}

fn key(of: &ChartOf) -> String {
    let hours = if of.regular_hours { "regular" } else { "extended" };
    format!("{}|{}|{hours}{}", of.symbol, of.interval, if of.dividends { "|dividends" } else { "" })
}

impl Charts {
    pub fn new(markets: Arc<Markets>, folder: &Path) -> Charts {
        Charts { markets, folder: folder.to_path_buf(), memory: Mutex::default(), loads: Cache::new(100) }
    }

    /// The interval to show where a symbol doesn't have the one wanted, as an index told once a day.
    pub fn served(&self, symbol: &str, interval: Interval) -> Interval {
        let others = [Interval::new(1, Unit::Day), Interval::new(1, Unit::Month)];
        let has = |i: &Interval| self.markets.supports(symbol, *i);
        if has(&interval) { interval } else { others.into_iter().find(has).unwrap_or(interval) }
    }

    /// Whether bars come from elsewhere than usual, and so mustn't be taken for the usual ones later.
    fn is_stand_in(&self, of: &ChartOf) -> bool {
        self.markets.source_note(&of.symbol).is_some()
    }

    /// What there is to show at once.
    pub fn early(&self, of: &ChartOf) -> Option<Arc<Vec<Bar>>> {
        if let Some((bars, _)) = lock(&self.memory).get(of) {
            return Some(bars);
        }
        let (at, bars) = read_file(&self.file(of))?;
        (now() - at <= SHOWN_FOR && !bars.is_empty()).then(|| Arc::new(bars))
    }

    /// The newest bars, going on from those in memory where that is enough.
    pub fn latest(&self, of: &ChartOf, unwanted: &Unwanted) -> Result<Arc<Vec<Bar>>, FeedError> {
        let held = lock(&self.memory).get(of);
        match held {
            Some((bars, at)) if now() - at < JUST_NOW => Ok(bars),
            Some((bars, _)) => self.top_up(of, &bars, unwanted),
            None => self.load_twice(of, unwanted),
        }
    }

    fn ask(&self, of: &ChartOf, limit: usize, background: bool, unwanted: &Unwanted) -> Bars {
        let Ask { end, batch, .. } = Ask::default();
        let (regular_hours, dividends, unwanted) = (of.regular_hours, of.dividends, unwanted.clone());
        let ask = Ask { end, limit: Some(limit), since: None, regular_hours, dividends, background, batch, unwanted };
        self.markets.bars(&of.symbol, of.interval, &ask)
    }

    fn load(&self, of: &ChartOf, background: bool, unwanted: &Unwanted) -> Result<Arc<Vec<Bar>>, FeedError> {
        if self.is_stand_in(of) {
            return self.ask(of, PAGE, background, unwanted).map(Arc::new);
        }
        let load = || self.ask(of, PAGE, background, unwanted).map(Arc::new);
        let bars = self.loads.get(&key(of), 1, load)?;
        let mut memory = lock(&self.memory);
        // A chart may have more history in memory than one page.
        let held = memory.get(of).map(|h| h.0);
        let joined = held.filter(|h| overlaps(h, &bars)).map(|h| Arc::new(joined(&h, &bars)));
        memory.put(of, joined.unwrap_or_else(|| bars.clone()));
        memory.confirmed.insert(of.clone());
        drop(memory);
        self.save(of, &bars);
        Ok(bars)
    }

    /// A load in the background may have been refused while the source was busy, which one that is waited for isn't.
    fn load_twice(&self, of: &ChartOf, unwanted: &Unwanted) -> Result<Arc<Vec<Bar>>, FeedError> {
        match self.load(of, false, unwanted) {
            Err(e) if e.kind == Trouble::Busy && !unwanted.is_given_up() => self.load(of, false, unwanted),
            other => other,
        }
    }

    fn top_up(&self, of: &ChartOf, held: &[Bar], unwanted: &Unwanted) -> Result<Arc<Vec<Bar>>, FeedError> {
        let Some(last) = held.last() else {
            return self.load_twice(of, unwanted);
        };
        let since = now() - last.time;
        let is_ticks = of.interval.is_ticks();
        let limit = if is_ticks { PAGE } else { (since.max(0) / of.interval.ms()) as usize + 3 };
        if limit >= PAGE || self.is_stand_in(of) {
            return self.load_twice(of, unwanted);
        }
        let fresh = self.ask(of, limit, false, unwanted)?;
        let is_stale = (of.dividends || since > DAY) && is_rescaled(held, &fresh);
        if is_stale {
            lock(&self.memory).charts.retain(|h| h.of != *of);
        }
        if is_stale || fresh.first().is_none_or(|first| first.time > last.time) {
            return self.load_twice(of, unwanted);
        }
        let bars = Arc::new(joined(held, &fresh));
        let mut memory = lock(&self.memory);
        memory.put(of, bars.clone());
        memory.confirmed.insert(of.clone());
        Ok(bars)
    }

    /// Keeps a chart as it is when it is closed, with all history that was loaded.
    pub fn keep(&self, of: &ChartOf, bars: &[Bar]) {
        let is_stand_in = self.is_stand_in(of);
        let mut memory = lock(&self.memory);
        if memory.confirmed.contains(of) && !is_stand_in {
            memory.put(of, Arc::new(bars.to_vec()));
        }
    }

    /// Loads a chart that may be opened next. False when the source had no room for it now.
    pub fn prepare(&self, of: &ChartOf) -> bool {
        let fresh_for = if of.interval.is_ticks() { 0 } else { (of.interval.ms() * 100).min(DAY) };
        let is_known = lock(&self.memory).get(of).is_some_and(|(_, at)| now() - at <= fresh_for);
        if of.interval.is_ticks() || is_known || !self.markets.supports(&of.symbol, of.interval) {
            return true;
        }
        !matches!(self.load(of, true, &Unwanted::default()), Err(e) if e.kind == Trouble::Busy)
    }

    /// Lets go of a symbol's charts, whose past prices are no longer right.
    pub fn forget(&self, symbol: &str) {
        let mut memory = lock(&self.memory);
        memory.charts.retain(|h| h.of.symbol != symbol);
        memory.confirmed.retain(|of| of.symbol != symbol);
    }

    fn file(&self, of: &ChartOf) -> PathBuf {
        let mut hasher = DefaultHasher::new();
        key(of).hash(&mut hasher);
        self.folder.join(format!("{:016x}.bars", hasher.finish()))
    }

    /// Saves a chart's newest page, to open with next time.
    pub fn save(&self, of: &ChartOf, bars: &[Bar]) {
        let is_own = lock(&self.memory).confirmed.contains(of) && !self.is_stand_in(of);
        if bars.is_empty() || !is_own {
            return;
        }
        let bars = &bars[bars.len().saturating_sub(PAGE)..];
        // Without a file the chart opens a moment later, and nothing else is lost.
        let _ = write_file(&self.file(of), now(), bars);
        self.tidy();
    }

    fn tidy(&self) {
        let Ok(files) = std::fs::read_dir(&self.folder) else {
            return;
        };
        let of = |f: std::io::Result<std::fs::DirEntry>| {
            let f = f.ok()?;
            Some((f.metadata().ok()?.modified().ok()?, f.path()))
        };
        let mut all: Vec<_> =
            files.filter_map(of).filter(|(_, p)| p.extension().is_some_and(|e| e == "bars")).collect();
        if all.len() > MOST_FILES {
            all.sort();
            all[..all.len() - MOST_FILES].iter().for_each(|(_, path)| _ = std::fs::remove_file(path));
        }
    }
}

fn overlaps(held: &[Bar], fresh: &[Bar]) -> bool {
    let ends = held.first().zip(held.last()).zip(fresh.first());
    ends.is_some_and(|((first, last), next)| first.time < next.time && last.time >= next.time)
}

/// Older bars with newer ones in the place of those they overlap.
fn joined(held: &[Bar], fresh: &[Bar]) -> Vec<Bar> {
    let from = fresh.first().map_or(Time::MAX, |c| c.time);
    let mut out = held[..held.partition_point(|c| c.time < from)].to_vec();
    out.extend_from_slice(fresh);
    out
}

fn write_file(path: &Path, at: Time, bars: &[Bar]) -> std::io::Result<()> {
    let mut out = Vec::with_capacity(16 + bars.len() * 56);
    out.extend_from_slice(MARK);
    out.extend_from_slice(&at.to_le_bytes());
    for c in bars {
        out.extend_from_slice(&c.time.to_le_bytes());
        for v in [c.open, c.high, c.low, c.close, c.volume, c.bought] {
            out.extend_from_slice(&v.to_le_bytes());
        }
    }
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    // Written beside it first, so a file is never half there.
    let beside = path.with_extension(format!("{}.new", std::process::id()));
    std::fs::write(&beside, out)?;
    std::fs::rename(beside, path)
}

fn read_file(path: &Path) -> Option<(Time, Vec<Bar>)> {
    let bytes = std::fs::read(path).ok()?;
    let rest = bytes.strip_prefix(MARK)?;
    let (at, rest) = rest.split_first_chunk::<8>()?;
    let (rows, []) = rest.as_chunks::<56>() else {
        return None;
    };
    let bar = |row: &[u8; 56]| {
        let (words, _) = row.as_chunks::<8>();
        let n = |k: usize| f64::from_le_bytes(words[k]);
        let time = Time::from_le_bytes(words[0]);
        Bar { time, open: n(1), high: n(2), low: n(3), close: n(4), volume: n(5), bought: n(6) }
    };
    Some((Time::from_le_bytes(*at), rows.iter().map(bar).collect()))
}

/// How far along loading a range is.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Reach {
    Share(f64),
    /// The source's budget is spent, and it waits for more.
    Busy,
}

/// Which bars a range has at most, and who gives up on them.
#[derive(Clone, Default)]
pub struct Limits {
    pub most: Option<usize>,
    pub unwanted: Unwanted,
}

/// Every bar between two times, loaded in the background. A market that never closes has a bar for every interval, so its
/// range is split into parts of about a page each, side by side. Stocks load in one go, as each of their pages costs
/// several calls already.
pub fn load_range(
    feed: &dyn Feed,
    of: &ChartOf,
    (from, to): (Time, Time),
    limits: &Limits,
    tell: &(dyn Fn(Reach) + Sync),
) -> Bars {
    const LANES: i64 = 32;
    const LANE_BARS: i64 = 1000;
    let ms = of.interval.ms();
    let from = limits.most.map_or(from, |most| from.max(to - most as i64 * ms + 1));
    let unwanted = &limits.unwanted;
    if market_of(&of.symbol) != Market::Crypto || ms >= DAY {
        return walk_range(feed, of, (from, to), unwanted, &|reach| tell(reach));
    }
    let lanes = ((to - from) as f64 / (LANE_BARS * ms) as f64).ceil().clamp(1.0, LANES as f64) as i64;
    let mut starts = vec![from];
    for k in 1..lanes {
        let start = (from + k * (to - from) / lanes).div_euclid(DAY) * DAY;
        if start > starts[starts.len() - 1] {
            starts.push(start);
        }
    }
    let done = Mutex::new(vec![0.0; starts.len()]);
    let lane = |k: usize| {
        let end = starts.get(k + 1).map_or(to, |next| next - 1);
        let (range, done) = ((starts[k], end), &done);
        move || {
            walk_range(feed, of, range, unwanted, &|reach| match reach {
                Reach::Busy => tell(reach),
                Reach::Share(share) => {
                    let mut done = lock(done);
                    done[k] = share;
                    tell(Reach::Share(done.iter().sum::<f64>() / done.len() as f64));
                }
            })
        }
    };
    let parts = tickr_feed::together((0..starts.len()).map(lane).collect());
    Ok(parts.into_iter().collect::<Result<Vec<Vec<Bar>>, FeedError>>()?.concat())
}

/// Waits, but not for something that nobody wants any more.
fn wait(time: Duration, unwanted: &Unwanted) {
    let end = Instant::now() + time;
    while Instant::now() < end && !unwanted.is_given_up() {
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn walk_range(
    feed: &dyn Feed,
    of: &ChartOf,
    (from, to): (Time, Time),
    unwanted: &Unwanted,
    tell: &dyn Fn(Reach),
) -> Bars {
    const LONG_PAGE: usize = 5000;
    const PATIENCE: u32 = 4;
    let mut pages: Vec<Vec<Bar>> = Vec::new();
    let (mut end, mut failures) = (to, 0);
    while end >= from {
        if unwanted.is_given_up() {
            return Err(FeedError::new(Trouble::Unavailable, "Stopped."));
        }
        let limit = (((end - from) / of.interval.ms()) as usize + 2).min(LONG_PAGE);
        let (regular_hours, dividends) = (of.regular_hours, of.dividends);
        let ask = Ask {
            regular_hours,
            dividends,
            background: true,
            unwanted: unwanted.clone(),
            ..Ask::default().page(Some(end), limit)
        };
        match feed.bars(&of.symbol, of.interval, &ask) {
            Ok(page) => {
                failures = 0;
                let kept: Vec<Bar> = page.into_iter().filter(|c| c.time <= end).collect();
                let Some(first) = kept.first() else {
                    break;
                };
                end = first.time - 1;
                tell(Reach::Share(((to - end) as f64 / (to - from).max(1) as f64).min(1.0)));
                pages.push(kept.into_iter().filter(|c| c.time >= from).collect());
            }
            Err(e) if e.kind == Trouble::Busy => {
                tell(Reach::Busy);
                wait(Duration::from_secs(5), unwanted);
            }
            Err(e) if e.kind == Trouble::NotFound || failures == PATIENCE => return Err(e),
            Err(_) => {
                wait(Duration::from_secs(1 << failures), unwanted);
                failures += 1;
            }
        }
    }
    pages.reverse();
    Ok(pages.concat())
}

/// Bars by symbol, for whoever wants several at once.
pub type Several = HashMap<String, Vec<Bar>>;

#[cfg(test)]
mod tests {
    use super::*;

    fn bars(times: std::ops::Range<i64>, price: f64) -> Vec<Bar> {
        let bar =
            |t: i64| Bar { time: t, open: price, high: price, low: price, close: price, volume: 1.0, bought: 0.5 };
        times.map(bar).collect()
    }

    #[test]
    fn a_file_reads_back_the_same_and_a_broken_one_is_nothing() {
        let path = std::env::temp_dir().join(format!("tickr-charts-{}.bars", std::process::id()));
        let all = bars(0..3, 1.25);
        write_file(&path, 77, &all).expect("a file");
        assert_eq!(read_file(&path), Some((77, all)));
        let whole = std::fs::read(&path).expect("the file");
        std::fs::write(&path, &whole[..whole.len() - 1]).expect("a broken file");
        assert_eq!(read_file(&path), None);
        std::fs::remove_file(&path).expect("no file any more");
    }

    #[test]
    fn newer_bars_take_the_place_of_older_ones() {
        let (held, fresh) = (bars(0..10, 1.0), bars(8..12, 2.0));
        assert!(overlaps(&held, &fresh) && !overlaps(&fresh, &held));
        let all = joined(&held, &fresh);
        assert_eq!((all.len(), all[7].close, all[8].close, all[11].time), (12, 1.0, 2.0, 11));
        assert!(is_rescaled(&held, &fresh) && !is_rescaled(&held, &bars(8..12, 1.0)));
    }
}
