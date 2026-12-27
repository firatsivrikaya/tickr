//! The same made-up source behind today's feeds and these.

use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, Time, weekday};
use tickr_base::interval::{Interval, Unit, Zone};
use tickr_base::json::Json;
use tickr_base::session::{Session, new_york_time};
use tickr_feed::index::{Indices, PERPS};
use tickr_feed::resample::{Profile, Resampling};
use tickr_feed::spread::Spreads;
use tickr_feed::{Ask, Bars, Feed, FeedError, Following, Link, Live, OnLive, Start, Trouble};

const END: Time = 1_781_102_220_000;
const BEGIN: Time = 1_759_276_800_000;
const NATIVES: [Interval; 5] = [
    Interval::new(1, Unit::Minute),
    Interval::new(5, Unit::Minute),
    Interval::new(15, Unit::Minute),
    Interval::new(1, Unit::Hour),
    Interval::new(1, Unit::Day),
];

type Follower = Box<dyn Fn(Time) + Send>;

struct Source {
    gaps: bool,
    span: Option<Time>,
    begin: Time,
    zone: Zone,
    sessions: bool,
    followers: Mutex<Vec<Follower>>,
}

fn plain() -> Source {
    Source {
        gaps: false,
        span: None,
        begin: BEGIN,
        zone: Zone::Utc,
        sessions: false,
        followers: Mutex::new(Vec::new()),
    }
}

fn made(symbol: &str, interval: Interval, begin: Time, gaps: bool, zone: Zone, time: Time) -> Option<Bar> {
    let wave = |t: Time| 100.0 + ((t.div_euclid(60_000) * 7919 + symbol.len() as i64 * 31) % 997) as f64 / 8.0;
    let is_gap = gaps && (time as f64 / 1.7e7).floor() as i64 % 5 == 0;
    if time < begin || is_gap || interval.start(time, zone) != time {
        return None;
    }
    let (at, to) = (wave(time), wave(time + interval.ms()));
    let minute = time.div_euclid(60_000);
    let (volume, bought) = ((1 + minute % 97) as f64, (minute % 7) as f64);
    Some(Bar { time, open: at, high: at.max(to) + 1.0, low: at.min(to) - 1.0, close: to, volume, bought })
}

impl Feed for Source {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        let mut out = Vec::new();
        let mut t = interval.start(ask.end.unwrap_or(END).min(END), self.zone);
        let stop = self.span.map_or(Time::MIN, |span| t - span);
        while out.len() < ask.count() && t >= self.begin && t > stop {
            out.extend(made(symbol, interval, self.begin, self.gaps, self.zone, t));
            t = interval.start(t - 1, self.zone);
        }
        out.reverse();
        Ok(out)
    }

    fn follow(&self, symbol: &str, interval: Interval, _start: Start, on: OnLive) -> Following {
        on(Live::State(Link::Open));
        let (symbol, begin, zone) = (symbol.to_string(), self.begin, self.zone);
        self.followers.lock().unwrap().push(Box::new(move |t| {
            if let Some(bar) = made(&symbol, interval, begin, false, zone, interval.start(t, zone)) {
                on(Live::Bar(bar));
            }
        }));
        Following::none()
    }

    fn has_sessions(&self) -> bool {
        self.sessions
    }

    fn sessions(&self, _symbol: &str, from: Time, to: Time) -> Result<Option<Vec<Session>>, FeedError> {
        let days = (from.div_euclid(DAY)..=to.div_euclid(DAY)).filter(|d| !matches!(weekday(*d), 0 | 6));
        let session = |d: i64| {
            let date = Date::from_days(d).to_string();
            let at = |clock| new_york_time(&date, clock).unwrap();
            let close = at(if d % 50 == 0 { "13:00" } else { "16:00" });
            Session {
                night_open: at("04:00") - 8 * 3_600_000,
                pre_open: at("04:00"),
                open: at("09:30"),
                close,
                post_close: at("20:00"),
            }
        };
        Ok(self.sessions.then(|| days.map(session).collect()))
    }
}

/// Stocks from one feed, everything else from another.
struct Both(Arc<dyn Feed>, Arc<dyn Feed>);

impl Both {
    fn of(&self, symbol: &str) -> &Arc<dyn Feed> {
        if symbol.starts_with("NASDAQ") { &self.0 } else { &self.1 }
    }
}

impl Feed for Both {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        self.of(symbol).bars(symbol, interval, ask)
    }

    fn follow(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following {
        self.of(symbol).follow(symbol, interval, start, on)
    }
}

fn resampled(source: Arc<Source>, profile: Profile) -> Arc<dyn Feed> {
    Arc::new(Resampling::new(source, profile))
}

const PROFILE: Profile = Profile::new(&NATIVES, Zone::Utc);

fn source(name: &str) -> Source {
    let new_york = Source { zone: Zone::NewYork, sessions: true, span: Some(5 * DAY), ..plain() };
    match name {
        "gaps" => Source { gaps: true, ..plain() },
        "young" => Source { begin: END - 40 * DAY - 12_345, ..plain() },
        "stocks" => new_york,
        "perps" => Source { begin: END - 100 * DAY, ..plain() },
        _ => plain(),
    }
}

fn feed(name: &str) -> Arc<dyn Feed> {
    match name {
        "stocks" => resampled(Arc::new(source(name)), Profile::new(&NATIVES, Zone::NewYork)),
        "perps" => resampled(Arc::new(source(name)), Profile { page: 1500, ..PERPS }),
        "index" => {
            let rates = Arc::new(Source { begin: BEGIN - 300 * DAY, ..plain() });
            Arc::new(Indices { perps: feed("perps"), stocks: Some(feed("stocks")), rates })
        }
        _ => resampled(Arc::new(source(name)), PROFILE),
    }
}

fn row(c: &Bar) -> Json {
    let bought = if c.bought.is_nan() { Json::Null } else { c.bought.into() };
    Json::List(vec![c.time.into(), c.open.into(), c.high.into(), c.low.into(), c.close.into(), c.volume.into(), bought])
}

/// Today's session bars forget what buyers took, which no source with sessions tells anyway.
fn is_same(got: &[Json], wanted: &Json) -> bool {
    let same = |(a, b): (&Json, &Json)| a.list()[..6] == b.list()[..6] && (b.at(6).is_null() || a.at(6) == b.at(6));
    got.len() == wanted.list().len() && got.iter().zip(wanted.list()).all(same)
}

fn answers() -> Json {
    Json::parse(include_str!("feeds.json")).unwrap()
}

fn interval(of: &Json) -> Interval {
    Interval::exact(of.get("interval").text().unwrap()).unwrap()
}

#[test]
fn history_agrees() {
    let all = answers();
    let both: Arc<dyn Feed> = Arc::new(Both(feed("stocks"), feed("gaps")));
    let spreads: Arc<dyn Feed> = Arc::new(Spreads { legs: Arc::downgrade(&both) });
    let mut wrong = 0;
    for h in all.get("history").list() {
        let (name, symbol) = (h.get("source").text().unwrap(), h.get("symbol").text().unwrap());
        let feed = if name == "spread" { spreads.clone() } else { feed(name) };
        let number = |key| h.get(key).number().unwrap() as i64;
        let regular_hours = h.get("regularHours").bool().unwrap();
        let ask = Ask { end: Some(number("end")), regular_hours, ..Ask::latest(number("limit") as usize) };
        let got = feed.bars(symbol, interval(h), &ask);
        let same = match &got {
            Ok(bars) => {
                let n = bars.len();
                let shown = if n > 6 { vec![0, 1, 2, n / 2, n - 2, n - 1] } else { (0..n).collect() };
                let rows: Vec<Json> = shown.into_iter().map(|i| row(&bars[i])).collect();
                let sum = |f: fn(&Bar) -> f64| bars.iter().fold(0.0, |s, c| s + f(c));
                let sums = vec![sum(|c| c.open), sum(|c| c.high), sum(|c| c.low), sum(|c| c.close), sum(|c| c.volume)];
                h.get("count").number() == Some(n as f64)
                    && is_same(&rows, h.get("rows"))
                    && *h.get("sums") == Json::from(sums)
            }
            Err(e) => h.get("error").text() == Some(&e.message) && e.kind != Trouble::Network,
        };
        if !same || h.get("supports").bool() != Some(feed.supports(symbol, interval(h))) {
            wrong += 1;
            if wrong < 8 {
                let count = got.as_ref().map(Vec::len);
                println!("{name} {symbol} {} {ask:?}: {count:?} for {}", interval(h), h.get("count"));
                println!(
                    "  {}\n  {}",
                    got.map(|b| Json::List(b.iter().take(3).map(row).collect())).unwrap_or_default(),
                    h.get("rows")
                );
            }
        }
    }
    assert_eq!(wrong, 0, "of {}", all.get("history").list().len());
}

#[test]
fn live_bars_agree() {
    for l in answers().get("live").list() {
        let (name, symbol) = (l.get("source").text().unwrap(), l.get("symbol").text().unwrap());
        let (interval, is_warm) = (interval(l), l.get("warm").bool().unwrap());
        let inner = Arc::new(source(name));
        let made = resampled(inner.clone(), PROFILE);
        let spreads: Arc<dyn Feed> = Arc::new(Spreads { legs: Arc::downgrade(&made) });
        let feed = if name == "spread" { spreads } else { made.clone() };
        let seed = feed.bars(symbol, interval, &Ask::latest(3)).unwrap().last().copied();
        let fresh = if is_warm || name == "spread" { feed } else { resampled(inner.clone(), PROFILE) };
        let told = Arc::new(Mutex::new(Vec::new()));
        let own = told.clone();
        let hear = move |live| {
            if let Live::Bar(bar) = live {
                own.lock().unwrap().push(row(&bar));
            }
        };
        let following = fresh.follow(symbol, interval, Start { seed, ..Start::default() }, Arc::new(hear));
        std::thread::sleep(Duration::from_millis(60));
        for (k, step) in l.get("steps").list().iter().enumerate() {
            told.lock().unwrap().clear();
            let at = END + (k as f64 * interval.ms() as f64 * 0.21) as i64;
            inner.followers.lock().unwrap().iter().for_each(|f| f(at));
            let got = told.lock().unwrap().last().cloned().unwrap_or_default();
            assert_eq!(got, *step, "{name} {symbol} {interval} warm {is_warm} step {k}");
        }
        drop(following);
    }
}

/// Whatever gaps a market has and however short a source's pages are, nothing is missing and nothing is twice.
#[test]
fn reaching_back_to_a_moment_leaves_no_holes() {
    let cases = [("gaps", "5m", false), ("gaps", "7m", false), ("young", "15m", false), ("stocks", "5m", true)];
    for (name, length, regular_hours) in cases {
        let (feed, interval) = (feed(name), Interval::exact(length).unwrap());
        let symbol = if name == "stocks" { "NASDAQ:AAPL" } else { "X" };
        let since = END - 60 * DAY;
        let ask = Ask { end: Some(END - DAY), regular_hours, ..Ask::latest(50_000) };
        let got = feed.bars(symbol, interval, &Ask { since: Some(since), ..ask.clone() }).unwrap();
        let mut walked: Vec<Bar> = Vec::new();
        while walked.first().is_none_or(|b| b.time > got[0].time) {
            let end = walked.first().map_or(ask.end, |b| Some(b.time - 1));
            let older = feed.bars(symbol, interval, &Ask { end, ..ask.page(end, 200) }).unwrap();
            if older.is_empty() {
                break;
            }
            walked.splice(0..0, older);
        }
        walked.retain(|b| b.time >= got[0].time);
        assert!(name == "young" || got[0].time <= since + DAY * 3, "{name} {length} reaches {}", got[0].time);
        assert_eq!(got.len(), walked.len(), "{name} {length}");
        assert!(got.iter().zip(&walked).all(|(a, b)| a.time == b.time && a.close == b.close), "{name} {length}");
    }
}
