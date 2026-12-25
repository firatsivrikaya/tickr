use crate::cot;
use crate::feeds::Markets;
use crate::stock_api::{end, limit};
use crate::web::{Reply, from_feed, ok, refuse, wrong_method};
use crate::wire::bars_text;
use std::collections::BTreeMap;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::interval::Interval;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::hyperliquid::{Hyperliquid, NATIVES, coin, prices};
use tickr_feed::perps::Answer as Perp;
use tickr_feed::time::after;
use tickr_feed::{Ask, Feed, Following, Live, Start, Trouble, lock};
use tickr_market::indices::INDICES;
use tickr_net::server::{Answer, Asked, Told};
use tickr_net::url::Query;

const MOST_INTERESTS: usize = 64;
const FLUSH: Duration = Duration::from_millis(100);

fn native(text: &str) -> Option<Interval> {
    Interval::exact(text).filter(|i| NATIVES.contains(i))
}

pub fn answer(markets: &Markets, asked: &mut Asked) -> Reply {
    let query = &asked.query;
    if asked.method != "GET" {
        return wrong_method();
    }
    match asked.path.strip_prefix("/api/index/").unwrap_or("") {
        "status" => ok(object! { "live" => true }),
        "rates" => {
            let series = query.get("series").unwrap_or("");
            let is_cot = series.strip_prefix("cot:").is_some_and(|ticker| cot::column(ticker).is_some());
            if !is_cot && !INDICES.iter().any(|i| i.daily == Some(series)) {
                return refuse(404, "Unknown series");
            }
            let end = end(query)?;
            let bars = markets.daily.bars(series, true)?;
            let count = bars.partition_point(|b| end.is_none_or(|end| b.time <= end));
            Ok(Answer::json_text(200, bars_text(&bars[count.saturating_sub(limit(query, 1000, 20_000))..count])))
        }
        "bars" => {
            let symbol = format!("INDEX:{}", query.get("symbol").unwrap_or(""));
            if coin(&symbol).is_none() {
                return refuse(404, "Unknown index");
            }
            let Some(interval) = query.get("interval").and_then(native) else {
                return refuse(400, "Invalid interval");
            };
            let background = query.get("background") == Some("1");
            let ask = Ask { end: end(query)?, background, ..Ask::latest(limit(query, 1000, 5000)) };
            match markets.perps.ask(&symbol, interval, &ask) {
                Ok(Perp::Bars(bars)) => Ok(Answer::json_text(200, bars_text(&bars))),
                Ok(Perp::Later(wait)) => Ok(Answer::json(202, &object! { "retryMs" => wait })),
                Err(e) if e.kind == Trouble::Busy && background => Ok(Answer::empty(204)),
                Err(e) => Err(from_feed(e)),
            }
        }
        _ => refuse(404, "Not found"),
    }
}

/// What waits to be told, by the symbol or the bar it is of.
#[derive(Default)]
struct Waiting {
    quotes: BTreeMap<String, Json>,
    bars: BTreeMap<String, Json>,
    flush: Option<Following>,
}

struct Telling {
    waiting: Mutex<Waiting>,
    to: Sender<Told>,
}

impl Telling {
    fn put(self: &Arc<Telling>, into: fn(&mut Waiting) -> &mut BTreeMap<String, Json>, key: &str, what: Json) {
        let mut waiting = lock(&self.waiting);
        into(&mut waiting).insert(key.to_string(), what);
        if waiting.flush.is_none() {
            let own = self.clone();
            waiting.flush = Some(after(FLUSH, move || own.flush()));
        }
    }

    fn flush(&self) {
        let Waiting { quotes, bars, flush } = std::mem::take(&mut *lock(&self.waiting));
        drop(flush);
        for (event, all) in [("index-quotes", quotes), ("index-candles", bars)] {
            if !all.is_empty() {
                let list = Json::List(all.into_values().collect());
                // Whoever listened may just have left.
                let _ = self.to.send((event, list.to_string().into()));
            }
        }
    }
}

/// Follows the indices a page watches: `SPX` for its price, `SPX@1m` for its bars.
pub fn follow(markets: &Markets, query: &Query, to: Sender<Told>) -> Vec<Following> {
    let telling = Arc::new(Telling { waiting: Mutex::default(), to });
    let wanted = query.get("index").unwrap_or("").split(',').map(str::to_string).collect();
    let follow = |key: String| {
        let (ticker, interval) = key.split_once('@').map_or((key.as_str(), None), |(t, i)| (t, Some(i)));
        let symbol = format!("INDEX:{ticker}");
        coin(&symbol)?;
        let (own, ticker) = (telling.clone(), ticker.to_string());
        let Some(interval) = interval else {
            return Some(prices(&symbol, move |price, before| {
                let quote = object! { "s" => ticker.as_str(), "p" => price, "pc" => before };
                own.put(|w| &mut w.quotes, &ticker, quote);
            }));
        };
        let feed = Hyperliquid { history: markets.perps.clone() };
        let (interval, name) = (native(interval)?, key.clone());
        let hear = move |live| {
            let Live::Bar(Bar { time, open, high, low, close, volume, .. }) = live else {
                return;
            };
            let bar = object! {
                "s" => ticker.as_str(), "i" => interval.to_string(), "t" => time, "o" => open, "h" => high, "l" => low,
                "c" => close, "v" => volume,
            };
            own.put(|w| &mut w.bars, &name, bar);
        };
        Some(feed.follow(&symbol, interval, Start::default(), Arc::new(hear)))
    };
    crate::held_bars::unique(wanted).into_iter().filter_map(follow).take(MOST_INTERESTS).collect()
}
