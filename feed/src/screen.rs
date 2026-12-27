//! Every pair on Binance with what it did in the last 24 hours, kept up as it changes.

use crate::binance::{FUTURES, SPOT, Venue, split_pair};
use crate::time::{after, apart};
use crate::wire::Said;
use crate::{FeedError, Following, Link, Unwanted, figure, lock};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::json::Json;

const DOLLARS: [&str; 8] = ["USDT", "USDC", "FDUSD", "TUSD", "BUSD", "USDP", "USD1", "DAI"];
const RETRY: Duration = Duration::from_secs(2);
const LONGEST: Duration = Duration::from_secs(60);

/// A symbol of a screener. NaN where a figure isn't known.
#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub id: String,
    pub ticker: String,
    /// The coin or stock itself, and what it is traded against or on.
    pub base: String,
    pub quote: String,
    pub price: f64,
    pub change: f64,
    pub change_percent: f64,
    pub high: f64,
    pub low: f64,
    pub quote_volume: f64,
    pub dollar_volume: f64,
    /// How far from the last close the day opened, in percent, and how many usual days' volume it has had.
    pub gap: f64,
    pub times_usual: f64,
    pub name: Option<String>,
    pub lists: Vec<String>,
    /// Whether a perpetual is on a stock or a commodity rather than a coin.
    pub is_of_stock: bool,
}

impl Row {
    /// Where the price is between the day's low and high, from 0 to 1.
    pub fn range(&self) -> f64 {
        if self.high > self.low { ((self.price - self.low) / (self.high - self.low)).clamp(0.0, 1.0) } else { f64::NAN }
    }
}

/// How fresh rows are.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AsOf {
    pub time: i64,
    pub minutes_late: i64,
}

pub enum Screened<'a> {
    /// All rows there are, and which changed. None of them named means all may have.
    Rows(&'a HashMap<String, Row>, Option<&'a HashSet<String>>, Option<AsOf>),
    State(Link),
}

pub type OnScreen = Arc<dyn Fn(Screened) + Send + Sync>;

struct Own {
    rows: HashMap<String, Row>,
    /// Perpetuals that are traded now, and whether each is of a stock.
    contracts: Option<HashMap<String, bool>>,
    waiting: Vec<Json>,
    is_ready: bool,
    link: Link,
    wait: Duration,
    retry: Option<Following>,
}

struct Screener {
    venue: &'static Venue,
    own: Mutex<Own>,
    stopped: Unwanted,
    on: OnScreen,
}

fn contracts() -> Result<HashMap<String, bool>, FeedError> {
    let info = FUTURES.json("exchangeInfo", 1)?;
    let contract = |c: &Json| {
        let kind = c.get("contractType").text()?;
        let is_open = c.get("status").text() == Some("TRADING") && kind.ends_with("PERPETUAL");
        is_open.then(|| Some((c.get("symbol").text()?.to_string(), kind == "TRADIFI_PERPETUAL")))?
    };
    Ok(info.get("symbols").list().iter().filter_map(contract).collect())
}

impl Own {
    /// A row from a day's figures, in the order last, open, high, low and volume.
    fn put(&mut self, venue: &Venue, pair: &str, figures: [f64; 5]) -> Option<String> {
        let is_of_stock = match &self.contracts {
            Some(contracts) => *contracts.get(pair)?,
            None => false,
        };
        let [price, open, high, low, quote_volume] = figures;
        if price.is_nan() || price <= 0.0 {
            return None;
        }
        let id = venue.id(pair);
        let (base, quote) = split_pair(pair);
        let change = price - open;
        let row = Row {
            ticker: id.split_once(':').map_or(pair, |(_, ticker)| ticker).to_string(),
            base: base.to_string(),
            quote: quote.to_string(),
            price,
            change,
            change_percent: if open > 0.0 { change / open * 100.0 } else { 0.0 },
            high,
            low,
            quote_volume,
            dollar_volume: f64::NAN,
            gap: f64::NAN,
            times_usual: f64::NAN,
            name: None,
            lists: Vec::new(),
            is_of_stock,
            id: id.clone(),
        };
        self.rows.insert(id.clone(), row);
        Some(id)
    }

    fn take(&mut self, venue: &Venue, batch: &Json) -> HashSet<String> {
        let row = |m: &Json| {
            let pair = m.get("s").text()?.to_string();
            self.put(venue, &pair, ["c", "o", "h", "l", "q"].map(|key| figure(m.get(key))))
        };
        batch.list().iter().filter_map(row).collect()
    }

    /// Works volumes out in dollars, by the price of what each pair is traded against.
    fn count_dollars(&mut self) {
        let mut rates: HashMap<String, f64> = HashMap::new();
        let price = |rows: &HashMap<String, Row>, pair: String| rows.get(&SPOT.id(&pair)).map(|r| r.price);
        for row in self.rows.values() {
            if !rates.contains_key(&row.quote) {
                let quote = &row.quote;
                let rate = if DOLLARS.contains(&quote.as_str()) {
                    1.0
                } else {
                    let inverse = || price(&self.rows, format!("USDT{quote}")).map(|p| 1.0 / p);
                    price(&self.rows, format!("{quote}USDT")).or_else(inverse).unwrap_or(f64::NAN)
                };
                rates.insert(quote.clone(), rate);
            }
        }
        for row in self.rows.values_mut() {
            let rate = rates.get(&row.quote).copied().unwrap_or(f64::NAN);
            row.dollar_volume = if row.quote.is_empty() { f64::NAN } else { row.quote_volume * rate };
        }
    }
}

impl Screener {
    fn load(self: &Arc<Self>) {
        let own = self.clone();
        apart(move || {
            let is_futures = own.venue.is_futures;
            let found = own.venue.json("ticker/24hr", own.venue.all_tickers_weight);
            let known = if is_futures { contracts().map(Some) } else { Ok(None) };
            let mut held = lock(&own.own);
            if own.stopped.is_given_up() {
                return;
            }
            let (Ok(all), Ok(known)) = (found, known) else {
                (own.on)(Screened::State(Link::Closed));
                let again = own.clone();
                held.retry = Some(after(held.wait, move || again.load()));
                held.wait = (held.wait * 2).min(LONGEST);
                return;
            };
            held.contracts = known;
            for t in all.list() {
                let figures = ["lastPrice", "openPrice", "highPrice", "lowPrice", "quoteVolume"];
                if let Some(pair) = t.get("symbol").text() {
                    held.put(own.venue, pair, figures.map(|key| figure(t.get(key))));
                }
            }
            let waiting = std::mem::take(&mut held.waiting);
            waiting.iter().for_each(|batch| _ = held.take(own.venue, batch));
            held.is_ready = true;
            held.count_dollars();
            (own.on)(Screened::Rows(&held.rows, None, None));
            (own.on)(Screened::State(held.link));
        });
    }

    fn heard(&self, said: Said) {
        let mut own = lock(&self.own);
        match said {
            Said::State(link) => {
                own.link = link;
                if own.is_ready {
                    (self.on)(Screened::State(link));
                }
            }
            Said::Data(batch) if own.is_ready => {
                let changed = own.take(self.venue, batch);
                if !changed.is_empty() {
                    own.count_dollars();
                    (self.on)(Screened::Rows(&own.rows, Some(&changed), None));
                }
            }
            Said::Data(batch) => own.waiting.push(batch.clone()),
        }
    }
}

/// Follows all pairs of the spot market, or all perpetuals.
pub fn follow_crypto(is_perpetual: bool, on: OnScreen) -> Following {
    let venue: &'static Venue = if is_perpetual { &FUTURES } else { &SPOT };
    let own = Own {
        rows: HashMap::new(),
        contracts: None,
        waiting: Vec::new(),
        is_ready: false,
        link: Link::Connecting,
        wait: RETRY,
        retry: None,
    };
    let stopped = Unwanted::default();
    on(Screened::State(Link::Connecting));
    let screener = Arc::new(Screener { venue, own: Mutex::new(own), stopped: stopped.clone(), on });
    let heard = screener.clone();
    let stream = venue.stream.listen("!miniTicker@arr", move |said| heard.heard(said));
    screener.load();
    Following::until(move || {
        stopped.give_up();
        let retry = lock(&screener.own).retry.take();
        drop((stream, retry));
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn volumes_are_told_in_dollars() {
        let mut own = Own {
            rows: HashMap::new(),
            contracts: None,
            waiting: Vec::new(),
            is_ready: true,
            link: Link::Open,
            wait: RETRY,
            retry: None,
        };
        own.put(&SPOT, "BTCUSDT", [100.0, 80.0, 120.0, 80.0, 1000.0]);
        own.put(&SPOT, "ETHBTC", [0.05, 0.05, 0.05, 0.05, 3.0]);
        own.put(&SPOT, "USDTTRY", [40.0, 40.0, 40.0, 40.0, 80.0]);
        own.put(&SPOT, "NOPE", [0.0; 5]);
        own.count_dollars();
        let of = |id: &str| own.rows[&format!("BINANCE:{id}")].clone();
        assert_eq!(own.rows.len(), 3);
        assert_eq!((of("BTCUSDT").change_percent, of("BTCUSDT").range()), (25.0, 0.5));
        assert_eq!([of("BTCUSDT"), of("ETHBTC"), of("USDTTRY")].map(|r| r.dollar_volume), [1000.0, 300.0, 2.0]);
        assert!(of("ETHBTC").range().is_nan());
    }
}
