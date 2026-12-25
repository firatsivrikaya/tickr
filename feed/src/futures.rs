//! What Binance tells of its perpetuals over time: funding, open interest, and how many hold long against short.

use crate::binance::{FUTURES, pair_for};
use crate::{FeedError, Trouble, figure, moment};
use tickr_base::date::{DAY, HOUR, MINUTE, Time};
use tickr_base::interval::Interval;
use tickr_base::json::Json;
use tickr_study::def::{Derivative, Point};

const BASE: &str = "https://fapi.binance.com";
/// Open interest and the shares of long and short are kept for 30 days, and older times are refused.
const KEPT: Time = 30 * DAY - HOUR;
const PERIODS: [(&str, Time); 9] = [
    ("5m", 5 * MINUTE),
    ("15m", 15 * MINUTE),
    ("30m", 30 * MINUTE),
    ("1h", HOUR),
    ("2h", 2 * HOUR),
    ("4h", 4 * HOUR),
    ("6h", 6 * HOUR),
    ("12h", 12 * HOUR),
    ("1d", DAY),
];
const PAGE: usize = 500;
const FUNDING_PAGE: usize = 1000;
const MOST_PAGES: usize = 20;

/// None for a pair that has no perpetual.
fn ask(path: &str) -> Result<Option<Json>, FeedError> {
    let response = FUTURES.ask_at(&format!("{BASE}{path}"), 1, false)?;
    if response.status == 400 {
        return Ok(None);
    }
    if !response.is_ok() {
        return Err(FeedError::new(Trouble::Unavailable, format!("Binance futures: HTTP {}", response.status)));
    }
    Ok(response.json())
}

fn funding(pair: &str, from: Time, to: Time, now: Time) -> Result<Vec<Point>, FeedError> {
    let mut out: Vec<Point> = Vec::new();
    let mut start = from;
    for _ in 0..MOST_PAGES {
        let query = format!("symbol={pair}&startTime={start}&endTime={to}&limit={FUNDING_PAGE}");
        let rows = ask(&format!("/fapi/v1/fundingRate?{query}"))?.unwrap_or_default();
        let point =
            |r: &Json| Point { time: moment(r.get("fundingTime")), value: figure(r.get("fundingRate")) * 100.0 };
        out.extend(rows.list().iter().map(point));
        match out.last() {
            Some(last) if rows.list().len() == FUNDING_PAGE => start = last.time + 1,
            _ => break,
        }
    }
    if to >= now - HOUR
        && let Some(next) = ask(&format!("/fapi/v1/premiumIndex?symbol={pair}"))?
    {
        let time = moment(next.get("time"));
        if out.last().is_none_or(|last| time > last.time) {
            out.push(Point { time, value: figure(next.get("lastFundingRate")) * 100.0 });
        }
    }
    Ok(out)
}

/// The longest period there is that isn't longer than a chart's bars.
fn period(interval: Interval) -> &'static str {
    let ms = if interval.is_ticks() { 0 } else { interval.ms() };
    PERIODS.iter().rev().find(|(_, own)| *own <= ms).unwrap_or(&PERIODS[0]).0
}

/// The newest of a range come first, so pages go back from its end.
fn kept(path: &str, field: &str, pair: &str, interval: Interval, range: (Time, Time)) -> Result<Vec<Point>, FeedError> {
    let (oldest, mut end) = range;
    let mut pages: Vec<Vec<Point>> = Vec::new();
    while pages.len() < MOST_PAGES && end > oldest {
        let query = format!("symbol={pair}&period={}&startTime={oldest}&endTime={end}&limit={PAGE}", period(interval));
        let rows = ask(&format!("/futures/data/{path}?{query}"))?.unwrap_or_default();
        let point = |r: &Json| Point { time: moment(r.get("timestamp")), value: figure(r.get(field)) };
        let page: Vec<Point> = rows.list().iter().map(point).collect();
        let Some(first) = page.first() else {
            break;
        };
        end = first.time - 1;
        let is_last = page.len() < PAGE;
        pages.push(page);
        if is_last {
            break;
        }
    }
    pages.reverse();
    Ok(pages.concat())
}

pub fn derivatives(
    symbol: &str,
    kind: Derivative,
    interval: Interval,
    (from, to): (Time, Time),
    now: Time,
) -> Result<Vec<Point>, FeedError> {
    let pair = pair_for(symbol);
    let range = (from.max(now - KEPT), to);
    match kind {
        Derivative::Funding => funding(&pair, from, to, now),
        Derivative::OpenInterest => kept("openInterestHist", "sumOpenInterest", &pair, interval, range),
        Derivative::LongShort => kept("globalLongShortAccountRatio", "longShortRatio", &pair, interval, range),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_period_is_never_longer_than_a_bar() {
        let of = |text: &str| period(Interval::exact(text).expect("an interval"));
        assert_eq!(["1m", "5m", "45m", "3h", "1d", "1w"].map(of), ["5m", "5m", "30m", "2h", "1d", "1d"]);
    }
}
