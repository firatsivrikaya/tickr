//! The sources behind the feeds: failing over, keeping answers, sharing a connection, and the real ones when asked.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tickr_base::bar::Bar;
use tickr_base::interval::{Interval, Unit};
use tickr_feed::binance::Meter;
use tickr_feed::cache::Cache;
use tickr_feed::depth::{DepthNews, follow_depth};
use tickr_feed::failover::{Failover, Mode, crypto};
use tickr_feed::futures::derivatives;
use tickr_feed::hyperliquid::Hyperliquid;
use tickr_feed::perps::Perps;
use tickr_feed::prints::{Prints, TickBars, follow_funding, follow_prints};
use tickr_feed::screen::{Screened, follow_crypto};
use tickr_feed::time::{after, every, now};
use tickr_feed::{Ask, Bars, Feed, FeedError, Following, Link, Live, OnLive, Start, Trouble};
use tickr_study::def::Derivative;

const MINUTE: Interval = Interval::new(1, Unit::Minute);

fn until(what: &str, wait: Duration, is_so: impl Fn() -> bool) {
    let since = Instant::now();
    while !is_so() {
        assert!(since.elapsed() < wait, "{what} never came");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn timers_run_unless_dropped() {
    let count = Arc::new(AtomicUsize::new(0));
    let add = |n: usize| {
        let count = count.clone();
        move || {
            count.fetch_add(n, Ordering::Relaxed);
        }
    };
    let kept = after(Duration::from_millis(20), add(1));
    drop(after(Duration::from_millis(10), add(100)));
    let repeated = every(Duration::from_millis(10), add(1000));
    until("three rounds", Duration::from_secs(2), || count.load(Ordering::Relaxed) >= 3001);
    drop((kept, repeated));
    std::thread::sleep(Duration::from_millis(30));
    let then = count.load(Ordering::Relaxed);
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!((count.load(Ordering::Relaxed), then % 1000), (then, 1));
}

#[test]
fn a_cache_asks_once() {
    let cache: Cache<usize, String> = Cache::new(2);
    let asked = AtomicUsize::new(0);
    let load = || {
        std::thread::sleep(Duration::from_millis(30));
        Ok(asked.fetch_add(1, Ordering::Relaxed))
    };
    std::thread::scope(|s| {
        (0..8).for_each(|_| {
            s.spawn(|| assert_eq!(cache.get("a", 1000, load), Ok(0)));
        });
    });
    assert_eq!(cache.get("b", 1000, || Err("no".to_string())), Err("no".to_string()));
    assert!(!cache.has("b"), "a failure isn't kept");
    let failed =
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| cache.get("c", 1000, || panic!("on purpose"))));
    assert!(failed.is_err() && !cache.has("c"));
    assert_eq!(cache.get("c", 0, || Ok(7)), Ok(7));
    assert_eq!(cache.get("c", 1000, || Ok(8)), Ok(8), "the first was kept for no time");
    let _ = cache.get("d", 1000, || Ok(9));
    assert_eq!((cache.has("a"), cache.held("d")), (false, Some(Ok(9))), "the oldest makes room");
}

#[test]
fn a_meter_leaves_room_and_waits_out_a_pause() {
    let meter = Meter::new(10);
    assert!(meter.take(8, true, 0).is_ok());
    assert_eq!(meter.take(8, true, 100).unwrap_err().kind, Trouble::Busy);
    assert!(meter.take(8, false, 100).is_ok(), "someone waits for this one");
    assert!(meter.take(8, true, 60_000).is_ok());
    meter.pause(90, 61_000);
    assert_eq!(meter.take(1, false, 150_999).unwrap_err().status, Some(429));
    assert!(meter.take(1, false, 151_000).is_ok());
}

/// A source that can be told to fail.
#[derive(Default)]
struct Shaky {
    price: f64,
    status: Mutex<Option<u16>>,
    followers: Mutex<Vec<(usize, OnLive)>>,
    next: AtomicUsize,
}

impl Shaky {
    fn tell(&self, live: Live) {
        let all: Vec<OnLive> = self.followers.lock().unwrap().iter().map(|(_, on)| on.clone()).collect();
        all.iter().for_each(|on| on(live));
    }
}

fn bar(price: f64) -> Bar {
    Bar { time: 0, open: price, high: price, low: price, close: price, volume: 0.0, bought: f64::NAN }
}

struct Shared(Arc<Shaky>);

impl Feed for Shared {
    fn bars(&self, _symbol: &str, _interval: Interval, _ask: &Ask) -> Bars {
        match *self.0.status.lock().unwrap() {
            Some(status) => Err(FeedError::new(Trouble::Unavailable, "no").with_status(status)),
            None => Ok(vec![bar(self.0.price)]),
        }
    }

    fn follow(&self, _symbol: &str, _interval: Interval, _start: Start, on: OnLive) -> Following {
        let id = self.0.next.fetch_add(1, Ordering::Relaxed);
        self.0.followers.lock().unwrap().push((id, on.clone()));
        on(Live::State(Link::Open));
        let own = self.0.clone();
        Following::until(move || own.followers.lock().unwrap().retain(|(k, _)| *k != id))
    }
}

static IS_BACK: AtomicBool = AtomicBool::new(false);

#[test]
fn a_feed_fails_over_and_comes_back() {
    let main = Arc::new(Shaky { price: 1.0, ..Shaky::default() });
    let spare = Arc::new(Shaky { price: 2.0, ..Shaky::default() });
    let covers = |s: &str| s != "ALONE";
    let is_back = || IS_BACK.load(Ordering::Relaxed);
    let feed = Failover::new(Arc::new(Shared(main.clone())), Arc::new(Shared(spare.clone())), covers, is_back, "Spare");
    let feed = feed.with_waits(Duration::from_millis(400), Duration::from_millis(100));
    let price = |symbol| feed.bars(symbol, MINUTE, &Ask::default()).map(|b| b[0].close).map_err(|e| e.status);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let own = seen.clone();
    let hear = move |live| {
        if let Live::Bar(bar) = live {
            own.lock().unwrap().push(bar.close);
        }
    };
    let changes = Arc::new(AtomicUsize::new(0));
    let own = changes.clone();
    let told = feed.on_source_change(Arc::new(move || {
        own.fetch_add(1, Ordering::Relaxed);
    }));
    let following = feed.follow("PAIR", MINUTE, Start::default(), Arc::new(hear));
    assert_eq!((price("PAIR"), feed.source_note("PAIR")), (Ok(1.0), None));

    // A short loss isn't worth moving for.
    main.tell(Live::State(Link::Closed));
    std::thread::sleep(Duration::from_millis(20));
    main.tell(Live::State(Link::Open));
    std::thread::sleep(Duration::from_millis(500));
    assert!(!feed.is_on_backup());

    main.tell(Live::State(Link::Closed));
    until("the spare", Duration::from_secs(2), || feed.is_on_backup());
    until("the follower there", Duration::from_secs(2), || spare.followers.lock().unwrap().len() == 1);
    main.tell(Live::Bar(bar(1.5)));
    spare.tell(Live::Bar(bar(2.5)));
    assert_eq!(*seen.lock().unwrap(), [2.5]);
    assert_eq!((price("PAIR"), price("ALONE")), (Ok(2.0), Ok(1.0)));
    assert_eq!(feed.source_note("PAIR").as_deref(), Some("via Spare"));

    main.tell(Live::State(Link::Open));
    std::thread::sleep(Duration::from_millis(80));
    assert!(feed.is_on_backup(), "it isn't reachable yet");
    IS_BACK.store(true, Ordering::Relaxed);
    until("the first one again", Duration::from_secs(2), || {
        !feed.is_on_backup() && changes.load(Ordering::Relaxed) == 2
    });

    // Being refused moves at once, unless one source was chosen.
    *main.status.lock().unwrap() = Some(451);
    feed.set_mode(Mode::Primary);
    assert_eq!(price("PAIR"), Err(Some(451)));
    feed.set_mode(Mode::Auto);
    IS_BACK.store(false, Ordering::Relaxed);
    assert_eq!((price("ALONE"), price("PAIR")), (Err(Some(451)), Ok(2.0)));
    feed.set_mode(Mode::Backup);
    assert!(feed.is_on_backup());
    drop((following, told));
    assert_eq!(spare.followers.lock().unwrap().len(), 0);
}

/// Goes out to the real exchanges, so it runs only when asked: `cargo test -p tickr-feed -- --ignored`.
#[test]
#[ignore = "needs the internet"]
fn real_exchanges_answer() {
    let hour = Interval::new(1, Unit::Hour);
    let perps = Hyperliquid { history: Arc::new(Perps::default()) };
    let crypto = crypto();
    let okx = tickr_feed::okx::Okx;
    let cases: [(&dyn Feed, &str); 4] = [
        (&crypto, "BINANCE:BTCUSDT"),
        (&crypto, "BINANCE:BTCUSDT.P"),
        (&okx, "BINANCE:BTCUSDT"),
        (&perps, "INDEX:SPX"),
    ];
    for (feed, symbol) in cases {
        let bars = feed.bars(symbol, hour, &Ask::latest(450)).unwrap();
        assert!(bars.len() == 450 && bars.windows(2).all(|w| w[0].time < w[1].time), "{symbol}");
        let last = bars[449];
        assert!(now() - last.time < 3_600_000 && last.low <= last.close && last.close <= last.high, "{symbol}");
        let seen = Arc::new(Mutex::new(None));
        let own = seen.clone();
        let hear = move |live| {
            if let Live::Bar(bar) = live {
                *own.lock().unwrap() = Some(bar);
            }
        };
        let _following = feed.follow(symbol, hour, Start::default(), Arc::new(hear));
        until(symbol, Duration::from_secs(20), || seen.lock().unwrap().is_some());
        assert_eq!(seen.lock().unwrap().unwrap().time, last.time, "{symbol}");
        let prices = Arc::new(Mutex::new(0.0));
        let own = prices.clone();
        let _tickers = feed.tickers(&[symbol.to_string()], Arc::new(move |t| *own.lock().unwrap() = t.price));
        until("a price", Duration::from_secs(20), || (*prices.lock().unwrap() / last.close - 1.0).abs() < 0.05);
    }
    assert_eq!(crypto.search("btc").unwrap()[0].ticker, "BTCUSDT");
}

#[test]
#[ignore = "needs the internet"]
fn binance_tells_more_than_bars() {
    let wait = Duration::from_secs(30);
    for symbol in ["BINANCE:BTCUSDT", "BINANCE:BTCUSDT.P"] {
        let spread = Arc::new(Mutex::new(None));
        let own = spread.clone();
        let hear = move |news: DepthNews| {
            if let DepthNews::Book(book) = news {
                *own.lock().unwrap() = book.bids.highest().zip(book.asks.lowest());
            }
        };
        let _depth = follow_depth(symbol, true, Arc::new(hear));
        until("a book", wait, || spread.lock().unwrap().is_some_and(|(bid, ask)| bid < ask && ask / bid < 1.001));

        let minute = Interval::new(1, Unit::Minute);
        let since = now() - 5 * 60_000;
        let prints = Arc::new(Mutex::new(None));
        let own = prints.clone();
        let hear = move |p: &Prints| *own.lock().unwrap() = Some(p.clone());
        let _prints = follow_prints(symbol, minute, since, Arc::new(hear));
        until("prints", wait, || prints.lock().unwrap().as_ref().is_some_and(|p: &Prints| !p.is_loading));
        let prints = prints.lock().unwrap().clone().unwrap();
        // The minute before this one is whole, so it adds up to what Binance says of it.
        let bars = crypto().bars(symbol, minute, &Ask::latest(3)).unwrap();
        let whole = bars[1];
        let sum = |k: usize| prints.bars[&whole.time].values().map(|v| [v.0, v.1][k]).sum::<f64>();
        assert!(
            ((sum(0) + sum(1)) / whole.volume - 1.0).abs() < 1e-6,
            "{symbol}: {} of {}",
            sum(0) + sum(1),
            whole.volume
        );
        assert!((sum(0) - whole.bought).abs() <= whole.volume * 1e-6, "{symbol}");

        let ticks = TickBars::default();
        let hundred = Interval::new(100, Unit::Tick);
        let bars = ticks.bars(symbol, hundred, &Ask::latest(50)).unwrap();
        assert!(bars.len() == 50 && bars.windows(2).all(|w| w[0].time < w[1].time && w[0].volume > 0.0));
        let older = ticks.bars(symbol, hundred, &Ask { end: Some(bars[0].time - 1), ..Ask::latest(50) }).unwrap();
        assert!(older.len() == 50 && older[49].time < bars[0].time);
        let seen = Arc::new(Mutex::new(Vec::new()));
        let own = seen.clone();
        let start = Start { seed: bars.last().copied(), ..Start::default() };
        let _ticking = ticks.follow(symbol, hundred, start, Arc::new(move |live| own.lock().unwrap().push(live)));
        until("a bar of trades", wait, || seen.lock().unwrap().iter().any(|l| matches!(l, Live::Bar(_))));
        assert!(!seen.lock().unwrap().contains(&Live::Gap));

        let rows = Arc::new(Mutex::new((0, false)));
        let own = rows.clone();
        let hear = move |s: Screened| {
            if let Screened::Rows(all, changed, _) = s {
                let dollars = all.values().filter(|r| r.dollar_volume > 0.0).count();
                *own.lock().unwrap() = (dollars, changed.is_some());
            }
        };
        let _screen = follow_crypto(symbol.ends_with(".P"), Arc::new(hear));
        until("a screener", wait, || rows.lock().unwrap().0 > 300 && rows.lock().unwrap().1);
    }
    let hour = Interval::new(1, Unit::Hour);
    for kind in [Derivative::Funding, Derivative::OpenInterest, Derivative::LongShort] {
        let range = (now() - 5 * 86_400_000, now());
        let points = derivatives("BINANCE:BTCUSDT", kind, hour, range, now()).unwrap();
        assert!(points.len() > 10 && points.windows(2).all(|w| w[0].time < w[1].time), "{kind:?}: {}", points.len());
    }
    let paid = Arc::new(Mutex::new(None));
    let own = paid.clone();
    let _funding = follow_funding("BINANCE:BTCUSDT.P", move |rate, next| *own.lock().unwrap() = Some((rate, next)));
    until("funding", wait, || {
        paid.lock().unwrap().is_some_and(|(rate, next): (f64, i64)| rate.abs() < 0.1 && next > now())
    });
    assert!(follow_funding("BINANCE:BTCUSDT", |_, _| {}).is_none());
}
