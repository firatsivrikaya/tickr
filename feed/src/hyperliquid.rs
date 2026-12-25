use crate::perps::Perps;
use crate::time::now;
use crate::wire::{Said, Speech, Wire};
use crate::{
    Ask, Bars, Feed, FeedError, Following, Live, OnLive, OnTicker, Start, Trouble, figure, lock, moment, since,
};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::interval::{Interval, Unit};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_market::indices::index_info;
use tickr_net::client::{Request, Response};

/// Hyperliquid's weekly and monthly candles start on odd dates, and its 3-day ones on dates that can't be relied on, so
/// those are built from days.
#[rustfmt::skip]
pub static NATIVES: [Interval; 11] = [
    Interval::new(1, Unit::Minute), Interval::new(3, Unit::Minute), Interval::new(5, Unit::Minute),
    Interval::new(15, Unit::Minute), Interval::new(30, Unit::Minute), Interval::new(1, Unit::Hour),
    Interval::new(2, Unit::Hour), Interval::new(4, Unit::Hour), Interval::new(8, Unit::Hour),
    Interval::new(12, Unit::Hour), Interval::new(1, Unit::Day),
];
/// It keeps only the latest 5,000 candles an interval. One request for all of them costs about half of what five
/// smaller ones do.
pub const PAGE: usize = 5000;

/// The perpetual that stands for an index, given its id.
pub fn coin(symbol: &str) -> Option<&'static str> {
    index_info(symbol)?.perp
}

fn known(symbol: &str) -> Result<&'static str, FeedError> {
    let ticker = tickr_market::symbol::ticker_of(symbol);
    coin(symbol).ok_or_else(|| FeedError::new(Trouble::NotFound, format!("No live data for {ticker}.")))
}

fn bar(row: &Json) -> Bar {
    let at = |key| figure(row.get(key));
    let (open, high, low, close) = (at("o"), at("h"), at("l"), at("c"));
    Bar { time: moment(row.get("t")), open, high, low, close, volume: at("v"), bought: f64::NAN }
}

/// Asks once, by way of `send`, which may wait its turn.
pub fn candles(
    symbol: &str,
    interval: Interval,
    ask: &Ask,
    send: impl FnOnce(&Request) -> Result<Response, FeedError>,
) -> Bars {
    let coin = known(symbol)?;
    let limit = ask.count();
    let end = ask.end.unwrap_or_else(now);
    let start = (end - limit as i64 * interval.ms()).max(0);
    let wanted = object! { "coin" => coin, "interval" => interval.to_string(), "startTime" => start, "endTime" => end };
    let body = object! { "type" => "candleSnapshot", "req" => wanted };
    let request = Request::post("https://api.hyperliquid.xyz/info", body.to_string());
    let response = send(&request.with("Content-Type", "application/json"))?;
    if !response.is_ok() {
        let message = format!("Index data request failed ({})", response.status);
        return Err(FeedError::new(Trouble::Unavailable, message));
    }
    let Some(Json::List(rows)) = response.json() else {
        return Err(FeedError::new(Trouble::Unavailable, "Index data came back malformed."));
    };
    let mut out: Vec<Bar> = rows.iter().map(bar).filter(|b| b.time <= end).collect();
    out.drain(..out.len().saturating_sub(limit));
    Ok(out)
}

fn subscribe(channels: &[&str], on: bool) -> Vec<String> {
    let method = if on { "subscribe" } else { "unsubscribe" };
    let subscription = |c: &&str| match c.split(' ').collect::<Vec<&str>>()[..] {
        ["candle", coin, interval] => object! { "type" => "candle", "coin" => coin, "interval" => interval },
        [_, coin, ..] => object! { "type" => "activeAssetCtx", "coin" => coin },
        _ => Json::Null,
    };
    let message = |c| object! { "method" => method, "subscription" => subscription(c) }.to_string();
    channels.iter().map(message).collect()
}

fn read(mut message: Json) -> Vec<(String, Json)> {
    let data = message.take("data");
    let name = |key| data.get(key).text().unwrap_or("");
    let channel = match message.get("channel").text() {
        Some("candle") => format!("candle {} {}", name("s"), name("i")),
        Some("activeAssetCtx") => format!("price {}", name("coin")),
        _ => return Vec::new(),
    };
    vec![(channel, data)]
}

/// Hyperliquid drops a connection it hasn't heard from in a minute, and answers every ping.
static STREAM: LazyLock<Wire> = LazyLock::new(|| {
    Wire::new(Speech {
        url: "wss://api.hyperliquid.xyz/ws",
        subscribe,
        read,
        ping: r#"{"method":"ping"}"#,
        ping_every: Duration::from_secs(50),
        quiet: Duration::from_secs(80),
        most: usize::MAX,
        batch: 50,
        pause: Duration::from_millis(50),
        repeats: true,
    })
});

/// The price of an index's perpetual now and a day ago, each time either changes.
pub fn prices(symbol: &str, on: impl Fn(f64, f64) + Send + Sync + 'static) -> Following {
    let Some(coin) = coin(symbol) else {
        return Following::none();
    };
    let last = Mutex::new((f64::NAN, f64::NAN));
    STREAM.listen(&format!("price {coin}"), move |said| {
        let Said::Data(data) = said else {
            return;
        };
        let context = data.get("ctx");
        let middle = context.get("midPx");
        let price = figure(if middle.is_null() { context.get("markPx") } else { middle });
        let before = figure(context.get("prevDayPx"));
        let told = (price, if before > 0.0 { before } else { price });
        // These arrive with every block, whether or not the price moved.
        if price > 0.0 && std::mem::replace(&mut *lock(&last), told) != told {
            on(told.0, told.1);
        }
    })
}

pub struct Hyperliquid {
    pub history: Arc<Perps>,
}

impl Feed for Hyperliquid {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        self.history.bars(symbol, interval, ask)
    }

    fn follow(&self, symbol: &str, interval: Interval, _start: Start, on: OnLive) -> Following {
        let Some(coin) = coin(symbol) else {
            return Following::none();
        };
        STREAM.listen(&format!("candle {coin} {interval}"), move |said| match said {
            Said::State(link) => on(Live::State(link)),
            Said::Data(row) => on(Live::Bar(bar(row))),
        })
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        let follow = |id: &String| {
            let (own, on) = (id.clone(), on.clone());
            prices(id, move |price, before| on(since(&own, price, before, None)))
        };
        Following::all(symbols.iter().map(follow).collect())
    }

    fn supports(&self, _symbol: &str, interval: Interval) -> bool {
        NATIVES.contains(&interval)
    }
}
