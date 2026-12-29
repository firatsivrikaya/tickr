use crate::alpaca::{BATCH_SYMBOLS, BarAsk, BarTable};
use crate::feeds::Stocks;
use crate::held_bars::unique;
use crate::line::{For, Gone};
use crate::options::Desk;
use crate::stock_facts::{Asset, dividends_json};
use crate::stock_time::TradingDay;
use crate::web::{Reply, ok, refuse, wrong_method};
use crate::wire::bars_text;
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Unit};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_net::server::{Answer, Asked, HttpError};
use tickr_net::url::Query;

const MOST_SYMBOLS: usize = 2000;

fn is_ticker(text: &str) -> bool {
    let is_part = |b: u8| b.is_ascii_uppercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-');
    (1..=10).contains(&text.len()) && text.as_bytes()[0].is_ascii_uppercase() && text.bytes().all(is_part)
}

/// The tickers a request names under `key`.
pub fn tickers(query: &Query, key: &str) -> Vec<String> {
    let all = query.get(key).unwrap_or("").to_uppercase();
    let mut all = unique(all.split(',').filter(|t| is_ticker(t)).map(str::to_string).collect());
    all.truncate(MOST_SYMBOLS);
    all
}

fn one_ticker(query: &Query) -> Result<String, HttpError> {
    let first = tickers(query, "symbol").into_iter().next();
    first.ok_or_else(|| HttpError::new(400, "Invalid symbol"))
}

fn number(query: &Query, key: &str) -> Option<f64> {
    query.get(key)?.trim().parse().ok().filter(|n: &f64| n.is_finite())
}

/// How many are asked for, within what is allowed.
pub fn limit(query: &Query, usual: usize, most: usize) -> usize {
    let asked = number(query, "limit").filter(|n| *n != 0.0).unwrap_or(usual as f64);
    asked.clamp(1.0, most as f64) as usize
}

/// The last moment asked for, if one is.
pub fn end(query: &Query) -> Result<Option<Time>, HttpError> {
    if query.get("end").is_none() {
        return Ok(None);
    }
    let end = number(query, "end").map(|n| n as Time);
    end.map(Some).ok_or_else(|| HttpError::new(400, "Invalid end"))
}

fn interval(query: &Query) -> Result<Interval, HttpError> {
    let text = query.get("interval").unwrap_or("1d");
    Interval::exact(text).ok_or_else(|| HttpError::new(400, format!("Unsupported interval {text}")))
}

fn table_text(table: &BarTable) -> String {
    let one = |(ticker, bars): (&String, &Vec<Bar>)| format!("\"{ticker}\":{}", bars_text(bars));
    format!("{{{}}}", table.iter().map(one).collect::<Vec<String>>().join(","))
}

fn list_json(assets: &[Asset]) -> Reply {
    ok(assets.iter().map(Asset::json).collect::<Vec<Json>>())
}

pub fn answer(stocks: Option<&Stocks>, asked: &mut Asked) -> Reply {
    let route = asked.path.strip_prefix("/api/us/").unwrap_or("").to_string();
    if asked.method != "GET" {
        return wrong_method();
    }
    if route == "status" {
        let Some(Stocks { alpaca, hub }) = stocks else {
            return ok(object! { "configured" => false });
        };
        let config = &alpaca.config;
        let mut status = object! {
            "configured" => true, "feed" => config.feed(), "streamLimit" => config.stream_limit as f64,
        };
        if let Some(problem) = hub.problem() {
            status.set("error", problem);
        }
        return ok(status);
    }
    let Some(Stocks { alpaca, .. }) = stocks else {
        return refuse(503, "US stocks are not connected. Add your Alpaca keys in tickr.");
    };
    let query = &asked.query;
    let presence = asked.presence();
    let who = &For { background: query.get("background") == Some("1"), gone: Gone::when(move || presence.is_gone()) };
    match route.as_str() {
        "usage" => ok(alpaca.line.usage()),
        "search" => {
            let words: String = query.get("q").unwrap_or("").chars().take(40).collect();
            list_json(&alpaca.search(&words)?)
        }
        "assets" => list_json(&alpaca.listed(&tickers(query, "symbols"))?),
        "screener" => ok(alpaca.screener()?),
        "news" => ok(alpaca.news(&one_ticker(query)?)?),
        "news/many" => {
            let wanted = tickers(query, "symbols");
            if wanted.is_empty() {
                return ok(object! { "stories" => Vec::<Json>::new(), "more" => false });
            }
            ok(alpaca.news_of(&wanted, number(query, "before").map(|t| t as Time))?)
        }
        "splits" => {
            let found = alpaca.actions_many(&tickers(query, "symbols"));
            ok(Json::Object(found.into_iter().map(|(ticker, own)| (ticker, own.splits_json())).collect()))
        }
        "dividends" => {
            let found = alpaca.dividends(&tickers(query, "symbols"))?;
            ok(Json::Object(found.into_iter().map(|(ticker, own)| (ticker, dividends_json(&own))).collect()))
        }
        "actions" => ok(alpaca.actions(&one_ticker(query)?)?.json()),
        "options/chain" | "options/outlook" => {
            let ticker = one_ticker(query)?;
            if who.background && alpaca.line.is_busy() {
                return Ok(Answer::empty(204));
            }
            let who = &For { background: who.background, ..For::SOMEONE };
            let desk = Desk { options: &alpaca.options, config: &alpaca.config, line: &alpaca.line, who };
            if route == "options/chain" {
                return ok(desk.chain(&ticker, query.get("expiry"))?);
            }
            let Some(price) = number(query, "price").filter(|p| *p > 0.0) else {
                return refuse(400, "Invalid price");
            };
            let horizon = number(query, "horizon").filter(|h| h.fract() == 0.0).map_or(-1, |h| h as i64);
            ok(desk.outlook(&ticker, horizon, price)?)
        }
        "calendar" => {
            let year = number(query, "year").filter(|y| y.fract() == 0.0 && (2000.0..=2100.0).contains(y));
            let Some(year) = year else {
                return refuse(400, "Invalid year");
            };
            ok(alpaca.calendar(year as i64)?.iter().map(TradingDay::json).collect::<Vec<Json>>())
        }
        "bars/many" => {
            let mut symbols = tickers(query, "symbols");
            symbols.truncate(BATCH_SYMBOLS);
            if symbols.is_empty() {
                return refuse(400, "Invalid symbols");
            }
            let dividends = query.get("adjust") == Some("dividends");
            let bars = alpaca.bars_many(&symbols, interval(query)?, limit(query, 250, 1000), dividends, who)?;
            Ok(bars.map_or_else(|| Answer::empty(204), |bars| Answer::json_text(200, table_text(&bars))))
        }
        "bars" => {
            let ticker = one_ticker(query)?;
            let interval = interval(query)?;
            let ask = BarAsk {
                ticker: &ticker,
                interval,
                end: end(query)?,
                limit: limit(query, 1000, 10_000),
                overnight: query.get("hours") != Some("regular") && interval.unit < Unit::Day,
                dividends: query.get("adjust") == Some("dividends"),
            };
            let bars = if who.background { alpaca.bars_for_later(&ask, who) } else { Some(alpaca.bars(&ask, who)) };
            bars.map_or_else(|| Ok(Answer::empty(204)), |bars| Ok(Answer::json_text(200, bars_text(&bars?))))
        }
        _ => refuse(404, "Not found"),
    }
}
