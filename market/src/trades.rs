use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Unit, Zone};

/// Makes a US stock's bars from its trades.
#[derive(Clone, Debug)]
pub struct Aggregator {
    interval: Interval,
    pub bar: Option<Bar>,
}

impl Aggregator {
    pub fn new(interval: Interval, seed: Option<Bar>) -> Aggregator {
        Aggregator { interval, bar: seed }
    }

    fn start(&self, t: Time) -> Time {
        if !matches!(self.interval.unit, Unit::Second | Unit::Minute | Unit::Hour) {
            return self.interval.start(t, Zone::NewYork);
        }
        let ms = self.interval.ms();
        let anchor = self.bar.map_or(0, |b| b.time);
        anchor + (t - anchor).div_euclid(ms) * ms
    }

    /// Takes over a bar from history, unless its own is newer.
    pub fn settled(&mut self, bar: Bar) {
        if self.bar.is_none_or(|own| bar.time >= own.time) {
            self.bar = Some(bar);
        }
    }

    /// Adds what history knows of the forming bar to what the trades made of it.
    pub fn resume(&mut self, bar: Bar) {
        match &mut self.bar {
            Some(own) if own.time == bar.time => {
                own.open = bar.open;
                own.high = own.high.max(bar.high);
                own.low = own.low.min(bar.low);
                own.volume = own.volume.max(bar.volume);
            }
            _ => self.settled(bar),
        }
    }

    pub fn add(&mut self, price: f64, size: f64, time: Time) -> Option<Bar> {
        if self.bar.is_some_and(|bar| time < bar.time) {
            return None;
        }
        let start = self.start(time);
        self.bar = Some(match self.bar {
            Some(bar) if start <= self.start(bar.time) => Bar { volume: bar.volume + size, ..stretched(bar, price) },
            _ => Bar { volume: size, ..opened(start, price) },
        });
        self.bar
    }
}

fn opened(time: Time, price: f64) -> Bar {
    Bar { time, open: price, high: price, low: price, close: price, volume: 0.0, bought: f64::NAN }
}

fn stretched(bar: Bar, price: f64) -> Bar {
    Bar { close: price, high: bar.high.max(price), low: bar.low.min(price), ..bar }
}

#[derive(Clone, Copy, Debug)]
struct Latest {
    price: f64,
    at: Time,
    id: i64,
}

#[derive(Clone, Copy, Debug)]
struct Pushed {
    bar: Bar,
    closes: Time,
    /// The last trade the push counts.
    counted: i64,
    settled: bool,
}

/// Binance pushes a forming bar only every second or two, while its trades arrive as they happen. Each trade since the
/// last push moves the bar's close and stretches its range, and the first trade after a bar has settled starts the next
/// one. Volume waits for the next push, which is the exchange's own.
#[derive(Clone, Debug, Default)]
pub struct Forming {
    pushed: Option<Pushed>,
    next: Option<Bar>,
    last: Option<Latest>,
}

impl Forming {
    /// The bars to show now. A push can arrive after a trade newer than it, so the latest trade is applied to it again.
    /// The chart drops a bar older than its last, so the next bar waits for this one's settled push.
    pub fn push(&mut self, bar: Bar, closes: Time, counted: i64, settled: bool) -> (Bar, Option<Bar>) {
        self.next = self.next.filter(|next| bar.time < next.time);
        self.pushed = Some(Pushed { bar, closes, counted, settled });
        self.apply();
        (self.pushed.map_or(bar, |p| p.bar), self.next.filter(|_| settled))
    }

    /// Whether the trade changed what `shown` gives. Trades come far faster than they need drawing.
    pub fn trade(&mut self, price: f64, at: Time, id: i64) -> bool {
        self.last = Some(Latest { price, at, id });
        match self.pushed {
            Some(p) if at > p.closes => {
                self.next = Some(stretched(self.next.unwrap_or(opened(p.closes + 1, price)), price));
                p.settled
            }
            _ => self.apply(),
        }
    }

    pub fn shown(&self) -> Option<Bar> {
        let pushed = self.pushed?;
        self.next.filter(|_| pushed.settled).or(Some(pushed.bar))
    }

    fn apply(&mut self) -> bool {
        let (Some(p), Some(last)) = (&mut self.pushed, self.last) else {
            return false;
        };
        if last.id <= p.counted || last.at > p.closes || last.price == p.bar.close {
            return false;
        }
        p.bar = stretched(p.bar, last.price);
        true
    }
}
