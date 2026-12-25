use crate::binance::QUOTES;
use crate::wire::{Said, Speech, Wire};
use crate::{
    Ask, Bars, Feed, FeedError, Following, Link, Live, OnLive, OnTicker, Start, Trouble, figure, moment, since,
};
use std::sync::LazyLock;
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::interval::{Interval, Unit};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_market::symbol::{is_perpetual, qualify, ticker_of};
use tickr_net::client::Request;

const REST: &str = "https://www.okx.com/api/v5/market";
/// The newest bars come 300 a page, older ones from another address 100 a page.
const RECENT_PAGE: usize = 300;
const HISTORY_PAGE: usize = 100;

fn subscribe(channels: &[&str], on: bool) -> Vec<String> {
    let arg = |c: &&str| {
        let (channel, instrument) = c.split_once(' ').unwrap_or((c, ""));
        object! { "channel" => channel, "instId" => instrument }
    };
    let op = if on { "subscribe" } else { "unsubscribe" };
    vec![object! { "op" => op, "args" => channels.iter().map(arg).collect::<Vec<Json>>() }.to_string()]
}

fn read(message: Json) -> Vec<(String, Json)> {
    let arg = message.get("arg");
    let (Some(channel), Some(instrument)) = (arg.get("channel").text(), arg.get("instId").text()) else {
        return Vec::new();
    };
    let channel = format!("{channel} {instrument}");
    message.get("data").list().iter().map(|d| (channel.clone(), d.clone())).collect()
}

/// OKX drops a connection that sends nothing for 30 s.
const fn speech(url: &'static str) -> Speech {
    Speech {
        url,
        subscribe,
        read,
        ping: "ping",
        ping_every: Duration::from_secs(20),
        quiet: Duration::from_secs(50),
        most: usize::MAX,
        batch: 100,
        pause: Duration::from_millis(100),
        repeats: false,
    }
}

static BARS: LazyLock<Wire> = LazyLock::new(|| Wire::new(speech("wss://ws.okx.com:8443/ws/v5/business")));
static TICKERS: LazyLock<Wire> = LazyLock::new(|| Wire::new(speech("wss://ws.okx.com:8443/ws/v5/public")));

/// The pair as OKX writes it. None for what it doesn't trade.
pub fn instrument(symbol: &str) -> Option<String> {
    let ticker = ticker_of(symbol);
    if is_perpetual(&ticker) {
        return None;
    }
    let quote = QUOTES.iter().find(|q| ticker.ends_with(**q) && ticker.len() > q.len())?;
    Some(format!("{}-{quote}", &ticker[..ticker.len() - quote.len()]))
}

/// Binance's intervals as OKX names them. Those of 6 hours and longer are the ones counted in UTC, as Binance counts
/// them: OKX's plain ones follow Hong Kong. It has no 8h or 3d bars.
fn interval_name(interval: Interval) -> Option<String> {
    let Interval { count, unit } = interval;
    match (count, unit) {
        (1, Unit::Second) => Some("1s".to_string()),
        (1 | 3 | 5 | 15 | 30, Unit::Minute) => Some(format!("{count}m")),
        (1 | 2 | 4, Unit::Hour) => Some(format!("{count}H")),
        (6 | 12, Unit::Hour) => Some(format!("{count}Hutc")),
        (1, Unit::Day) => Some("1Dutc".to_string()),
        (1, Unit::Week) => Some("1Wutc".to_string()),
        (1, Unit::Month) => Some("1Mutc".to_string()),
        _ => None,
    }
}

fn bar(row: &Json) -> Bar {
    let at = |i| figure(row.at(i));
    let (open, high, low, close) = (at(1), at(2), at(3), at(4));
    Bar { time: moment(row.at(0)), open, high, low, close, volume: at(5), bought: f64::NAN }
}

fn get(url: &str) -> Result<Json, FeedError> {
    let response = Request::get(url).send()?;
    if response.status == 429 {
        return Err(FeedError::new(Trouble::Busy, "OKX asked for a pause. Retrying shortly."));
    }
    let mut body = response.json().unwrap_or_default();
    if response.is_ok() && body.get("code").text() == Some("0") && body.has("data") {
        return Ok(body.take("data"));
    }
    let kind = if body.get("code").text() == Some("51001") { Trouble::NotFound } else { Trouble::Unavailable };
    let said = body.get("msg").text().filter(|m| !m.is_empty());
    let said = said.map_or_else(|| format!("HTTP {}", response.status), str::to_string);
    Err(FeedError::new(kind, format!("OKX: {said}")))
}

pub struct Okx;

impl Feed for Okx {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        let missing = || FeedError::new(Trouble::NotFound, "OKX has no market for this pair.");
        let instrument = instrument(symbol).ok_or_else(missing)?;
        let unavailable = || format!("OKX has no {interval} bars; they return when Binance does.");
        let name = interval_name(interval).ok_or_else(|| FeedError::new(Trouble::Unavailable, unavailable()))?;
        let limit = ask.count();
        let mut out: Vec<Bar> = Vec::new();
        let mut before = ask.end.map(|end| end + 1);
        let mut recent = before.is_none();
        while out.len() < limit {
            let want = (limit - out.len()).min(if recent { RECENT_PAGE } else { HISTORY_PAGE });
            let path = if recent { "candles" } else { "history-candles" };
            let mut url = format!("{REST}/{path}?instId={instrument}&bar={name}&limit={want}");
            if let Some(before) = before {
                url.push_str(&format!("&after={before}"));
            }
            let rows = get(&url)?;
            let rows = rows.list();
            out.extend(rows.iter().map(bar));
            if rows.is_empty() || (rows.len() < want && !recent) {
                break;
            }
            before = out.last().map(|b| b.time);
            recent = false;
        }
        out.reverse();
        Ok(out)
    }

    fn follow(&self, symbol: &str, interval: Interval, _start: Start, on: OnLive) -> Following {
        let (Some(instrument), Some(name)) = (instrument(symbol), interval_name(interval)) else {
            on(Live::State(Link::Closed));
            return Following::none();
        };
        BARS.listen(&format!("candle{name} {instrument}"), move |said| match said {
            Said::State(link) => on(Live::State(link)),
            Said::Data(row) => on(Live::Bar(bar(row))),
        })
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        let follow = |symbol: &String| {
            let instrument = instrument(symbol)?;
            let (id, on) = (qualify(symbol).into_owned(), on.clone());
            Some(TICKERS.listen(&format!("tickers {instrument}"), move |said| {
                if let Said::Data(t) = said {
                    on(since(&id, figure(t.get("last")), figure(t.get("open24h")), Some(figure(t.get("vol24h")))));
                }
            }))
        };
        Following::all(symbols.iter().filter_map(follow).collect())
    }

    fn supports(&self, _symbol: &str, interval: Interval) -> bool {
        interval_name(interval).is_some()
    }
}
