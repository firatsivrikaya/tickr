//! Indices through tickr's server: those followed by a perpetual, and series told once a day.

use crate::server::{Server, query, read};
use crate::stocks::{read_bars, read_ticker};
use crate::stream::{ServerStream, Want};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Unit};
use tickr_base::json::Json;
use tickr_feed::time::every;
use tickr_feed::{
    Ask, Bars, Feed, FeedError, Following, Link, Live, OnLive, OnTicker, Start, Trouble, hyperliquid, since,
};
use tickr_market::indices::daily_series;
use tickr_market::symbol::ticker_of;

const DAY: Interval = Interval::new(1, Unit::Day);
const DAILY_EVERY: Duration = Duration::from_secs(30 * 60);

/// Perpetuals on indices.
pub struct ServerPerps {
    pub server: Server,
    pub stream: Arc<ServerStream>,
}

impl Feed for ServerPerps {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        let (limit, interval) = (ask.count().to_string(), interval.to_string());
        let own = query(&[("symbol", &ticker_of(symbol)), ("interval", &interval), ("limit", &limit)]);
        let mut path = format!("/api/index/bars?{own}");
        path += &ask.end.map_or(String::new(), |end| format!("&end={end}"));
        path += if ask.background { "&background=1" } else { "" };
        loop {
            let response = self.server.get(&path)?;
            match response.status {
                // Hyperliquid allows only so much a minute, and the server says when there will be room.
                202 => {
                    let wait = response.json().and_then(|v| v.get("retryMs").number()).unwrap_or(1000.0);
                    std::thread::sleep(Duration::from_millis(wait.clamp(50.0, 60_000.0) as u64));
                    if ask.unwanted.is_given_up() {
                        return Err(FeedError::new(Trouble::Unavailable, "Nobody waits for it any more."));
                    }
                }
                204 => return Err(FeedError::new(Trouble::Busy, "Skipped while index data is busy.")),
                _ => return Ok(read_bars(&read(Ok(response))?)),
            }
        }
    }

    fn follow(&self, symbol: &str, interval: Interval, _start: Start, on: OnLive) -> Following {
        let ticker = ticker_of(symbol).into_owned();
        let (want, name) = (Want::Index(format!("{ticker}@{interval}")), interval.to_string());
        let tell = on.clone();
        let hear = move |list: &Json| {
            for b in list.list() {
                if b.get("s").text() == Some(&ticker) && b.get("i").text() == Some(&name) {
                    let n = |key| b.get(key).number().unwrap_or(f64::NAN);
                    let (open, high, low, close) = (n("o"), n("h"), n("l"), n("c"));
                    let (time, volume) = (n("t") as Time, n("v"));
                    tell(Live::Bar(Bar { time, open, high, low, close, volume, bought: f64::NAN }));
                }
            }
        };
        let bars = self.stream.listen(vec![want], "index-candles", Arc::new(hear));
        let link = self.stream.on_link(Arc::new(move |link| on(Live::State(link))));
        Following::all(vec![bars, link])
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        if symbols.is_empty() {
            return Following::none();
        }
        let ids: HashMap<String, String> = symbols.iter().map(|id| (ticker_of(id).into_owned(), id.clone())).collect();
        let wants = ids.keys().cloned().map(Want::Index).collect();
        let hear = move |list: &Json| {
            for q in list.list() {
                if let Some(id) = q.get("s").text().and_then(|s| ids.get(s)) {
                    on(read_ticker(id, q));
                }
            }
        };
        self.stream.listen(wants, "index-quotes", Arc::new(hear))
    }

    fn supports(&self, _symbol: &str, interval: Interval) -> bool {
        hyperliquid::NATIVES.contains(&interval)
    }
}

/// Rates and other series told once a day.
#[derive(Clone)]
pub struct ServerRates {
    pub server: Server,
}

impl Feed for ServerRates {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        let missing = |message: String| FeedError::new(Trouble::NotFound, message);
        if interval != DAY {
            return Err(missing("Only daily values are published for this rate.".to_string()));
        }
        let series = daily_series(symbol).ok_or_else(|| missing(format!("No daily series for {symbol}.")))?;
        let mut path =
            format!("/api/index/rates?{}", query(&[("series", &series), ("limit", &ask.count().to_string())]));
        path += &ask.end.map_or(String::new(), |end| format!("&end={end}"));
        Ok(read_bars(&self.server.json(&path)?))
    }

    fn follow(&self, _symbol: &str, _interval: Interval, _start: Start, on: OnLive) -> Following {
        on(Live::State(Link::Open));
        Following::none()
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        if symbols.is_empty() {
            return Following::none();
        }
        let (own, symbols) = (self.clone(), symbols.to_vec());
        every(DAILY_EVERY, move || {
            for symbol in &symbols {
                let bars = own.bars(symbol, DAY, &Ask::latest(2)).unwrap_or_default();
                if let Some(last) = bars.last() {
                    on(since(symbol, last.close, bars[0].close, None));
                }
            }
        })
    }

    fn supports(&self, _symbol: &str, interval: Interval) -> bool {
        interval == DAY
    }
}
