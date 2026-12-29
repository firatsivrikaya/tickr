//! What the server knows of companies and funds: their figures, news, dividends, splits and options.

use crate::markets::Markets;
use crate::server::{query, read};
use std::collections::HashMap;
use tickr_base::date::{DAY, Date, Time};
use tickr_base::json::Json;
use tickr_base::number::fixed;
use tickr_base::session::{new_york_offset, new_york_time};
use tickr_chart::chart::{CompanyEvent, EventKind};
use tickr_feed::FeedError;
use tickr_market::symbol::{Market, market_of, news_ticker, ticker_of};
use tickr_study::def::Fundamentals;

const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/// A day as `Feb 3, 2026`.
pub fn day_text(date: Date) -> String {
    format!("{} {}, {}", MONTHS[date.month as usize - 1], date.day, date.year)
}

pub fn new_york_date(t: Time) -> Date {
    Date::of(t + new_york_offset(t))
}

fn written_day(text: &str) -> String {
    Date::parse(text).map_or_else(|| text.to_string(), day_text)
}

/// `$1.20B`, `−$3.40M`, `$0.56`.
pub fn money(v: f64) -> String {
    let (n, unit) = match v.abs() {
        size if size >= 1e9 => (v / 1e9, "B"),
        size if size >= 1e6 => (v / 1e6, "M"),
        _ => (v, ""),
    };
    format!("{}${}{unit}", if n < 0.0 { "−" } else { "" }, fixed(n.abs(), 2))
}

fn earnings(e: &Json) -> Option<CompanyEvent> {
    let time = e.get("t").number()? as Time;
    let is_early = e.get("early").bool() == Some(true);
    let day = day_text(new_york_date(time));
    let mut lines = vec![format!("{} {day}", if is_early { "Early figures" } else { "Earnings reported" })];
    let quarter = e.get("quarter");
    if let Some(end) = quarter.get("end").text().and_then(Date::parse) {
        lines.push(format!("Quarter ending {} {}", MONTHS[end.month as usize - 1], end.year));
        let n = |key: &str| quarter.get(key).number();
        lines.extend(n("eps").map(|v| format!("EPS {}${}", if v < 0.0 { "−" } else { "" }, fixed(v.abs(), 2))));
        lines.extend(n("revenue").map(|v| format!("Revenue {}", money(v))));
        lines.extend(n("netIncome").map(|v| format!("Net income {}", money(v))));
    }
    lines.push("From SEC filings".to_string());
    Some(CompanyEvent { time, kind: EventKind::Earnings, lines })
}

fn dividend(d: &Json) -> Option<CompanyEvent> {
    let (day, amount) = (d.get("d").text()?, d.get("a").number()?);
    let name = if d.get("special").bool() == Some(true) { "Special dividend" } else { "Dividend" };
    let digits = if amount < 0.1 { 4 } else { 2 };
    let mut lines =
        vec![format!("{name} ${} per share", fixed(amount, digits)), format!("Ex-date {}", written_day(day))];
    lines.extend(d.get("pay").text().map(|pay| format!("Paid {}", written_day(pay))));
    Some(CompanyEvent { time: new_york_time(day, "09:30")?, kind: EventKind::Dividend, lines })
}

fn split(s: &Json) -> Option<CompanyEvent> {
    let (day, from, to) = (s.get("d").text()?, s.get("from").number()?, s.get("to").number()?);
    let what = if to >= from { format!("Split {to}-for-{from}") } else { format!("Reverse split {to}-for-{from}") };
    let lines = vec![what, format!("Ex-date {}", written_day(day))];
    Some(CompanyEvent { time: new_york_time(day, "09:30")?, kind: EventKind::Split, lines })
}

/// A story about a symbol.
#[derive(Clone, Debug, PartialEq)]
pub struct Story {
    pub id: i64,
    pub time: Time,
    pub headline: String,
    pub summary: String,
    pub source: String,
    pub address: String,
    /// What else it is about, by its tickers.
    pub symbols: Vec<String>,
}

impl Story {
    fn read(s: &Json) -> Option<Story> {
        let word = |key: &str| s.get(key).text().unwrap_or("").to_string();
        Some(Story {
            id: s.get("id").number()? as i64,
            time: s.get("t").number()? as Time,
            headline: word("headline"),
            summary: word("summary"),
            source: word("source"),
            address: word("url"),
            symbols: s.get("symbols").list().iter().filter_map(|s| Some(s.text()?.to_string())).collect(),
        })
    }
}

/// By how much a share was split, and when.
#[derive(Clone, Debug, PartialEq)]
pub struct Split {
    pub date: String,
    pub ratio: f64,
}

impl Markets {
    /// Earnings, dividends and splits to mark on a chart, in order. A part that can't be had is left out.
    pub fn events(&self, symbol: &str) -> Vec<CompanyEvent> {
        if market_of(symbol) != Market::Us {
            return Vec::new();
        }
        let ticker = ticker_of(symbol);
        let figures = self.server.json(&format!("/api/fundamentals?{}", query(&[("symbol", symbol)])));
        let mut out: Vec<CompanyEvent> =
            figures.unwrap_or_default().get("earnings").list().iter().filter_map(earnings).collect();
        if self.stocks.status(false).is_configured {
            let actions = self.server.json(&format!("/api/us/actions?{}", query(&[("symbol", &ticker)])));
            let actions = actions.unwrap_or_default();
            out.extend(actions.get("dividends").list().iter().filter_map(dividend));
            out.extend(actions.get("splits").list().iter().filter_map(split));
        }
        out.sort_by_key(|e| e.time);
        out
    }

    /// A company's figures as they were known over time, for studies.
    pub fn fundamentals(&self, symbol: &str) -> Result<Vec<Fundamentals>, FeedError> {
        if market_of(symbol) != Market::Us {
            return Ok(Vec::new());
        }
        let found = self.server.json(&format!("/api/fundamentals?{}", query(&[("symbol", symbol)])))?;
        let known = |k: &Json| {
            let n = |key: &str| k.get(key).number().unwrap_or(f64::NAN);
            Some(Fundamentals {
                time: new_york_time(k.get("filed").text()?, "20:00")?,
                revenue: n("revenue"),
                net_income: n("netIncome"),
                eps: n("eps"),
                shares: n("shares"),
                equity: n("equity"),
            })
        };
        Ok(found.get("known").list().iter().filter_map(known).collect())
    }

    /// The latest stories. Alpaca knows coins by their price in dollars.
    pub fn news(&self, symbol: &str) -> Result<Vec<Story>, FeedError> {
        let Some(name) = news_ticker(symbol) else { return Ok(Vec::new()) };
        let found = self.server.json(&format!("/api/us/news?{}", query(&[("symbol", &name)])))?;
        Ok(found.list().iter().filter_map(Story::read).collect())
    }

    /// The newest stories on symbols, by the names the news has for them, and whether there are older ones.
    pub fn news_of(&self, names: &[String], before: Option<Time>) -> Result<(Vec<Story>, bool), FeedError> {
        let (names, before) = (names.join(","), before.map(|t| t.to_string()));
        let mut pairs = vec![("symbols", names.as_str())];
        pairs.extend(before.as_deref().map(|t| ("before", t)));
        let found = self.server.json(&format!("/api/us/news/many?{}", query(&pairs)))?;
        let stories = found.get("stories").list().iter().filter_map(Story::read).collect();
        Ok((stories, found.get("more").bool() == Some(true)))
    }

    /// Splits of each of these symbols that is a stock.
    pub fn splits(&self, symbols: &[String]) -> HashMap<String, Vec<Split>> {
        let stocks: Vec<&String> = symbols.iter().filter(|s| market_of(s) == Market::Us).collect();
        if stocks.is_empty() {
            return HashMap::new();
        }
        let tickers: Vec<String> = stocks.iter().map(|s| ticker_of(s).into_owned()).collect();
        let found = self.server.json(&format!("/api/us/splits?{}", query(&[("symbols", &tickers.join(","))])));
        let found = found.unwrap_or_default();
        let read = |s: &Json| {
            let ratio = s.get("to").number()? / s.get("from").number()?;
            Some(Split { date: s.get("d").text()?.to_string(), ratio })
        };
        let of = |(symbol, ticker): (&&String, &String)| {
            let own = found.get(ticker);
            (!own.is_null()).then(|| ((*symbol).clone(), own.list().iter().filter_map(read).collect()))
        };
        stocks.iter().zip(&tickers).filter_map(of).collect()
    }

    /// Asks for symbols a batch at a time, and tells of each. False when any batch failed.
    fn in_batches(&self, symbols: &[String], size: usize, path: &str, mut on: impl FnMut(&[String], &Json)) -> bool {
        let mut is_whole = true;
        for batch in symbols.chunks(size) {
            match self.server.json(&format!("{path}?{}", query(&[("symbols", &batch.join(","))]))) {
                Ok(found) => on(batch, &found),
                Err(_) => is_whole = false,
            }
        }
        is_whole
    }

    /// What companies say they earned, by symbol, told as it comes.
    pub fn earnings(&self, symbols: &[String], mut on: impl FnMut(HashMap<String, Json>)) -> bool {
        self.in_batches(symbols, 12, "/api/fundamentals/earnings", |_, found| {
            if let Json::Object(all) = found {
                on(all.iter().cloned().collect());
            }
        })
    }

    /// Dividends by symbol, told as they come. None when stocks aren't connected.
    pub fn dividends(&self, symbols: &[String], mut on: impl FnMut(HashMap<String, Json>)) -> Option<bool> {
        if !self.stocks.status(false).is_configured {
            return None;
        }
        let ids: HashMap<String, String> = symbols.iter().map(|s| (ticker_of(s).into_owned(), s.clone())).collect();
        let tickers: Vec<String> = symbols.iter().map(|s| ticker_of(s).into_owned()).collect();
        Some(self.in_batches(&tickers, 500, "/api/us/dividends", |_, found| {
            if let Json::Object(all) = found {
                let of = |(ticker, list): &(String, Json)| Some((ids.get(ticker)?.clone(), list.clone()));
                on(all.iter().filter_map(of).collect());
            }
        }))
    }

    /// Shares, earnings and dividends of stocks, for a watchlist's columns.
    pub fn summaries(&self, symbols: &[String]) -> Result<Json, FeedError> {
        self.server.json(&format!("/api/fundamentals/summary?{}", query(&[("symbols", &symbols.join(","))])))
    }

    /// Options as the server gives them. None while it is busy.
    pub fn options(&self, route: &str, pairs: &[(&str, &str)]) -> Result<Option<Json>, FeedError> {
        let response = self.server.get(&format!("/api/us/options/{route}?{}", query(pairs)))?;
        if response.status == 204 { Ok(None) } else { read(Ok(response)).map(Some) }
    }
}

/// A day before, for ranges that are told in days.
pub fn days_ago(days: i64, now: Time) -> Time {
    now - days * DAY
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_say_what_happened() {
        let read = |text: &str| Json::parse(text).unwrap_or_default();
        let own = read(
            r#"{"t":1777500000000,"quarter":{"end":"2026-03-28","revenue":95.36e9,"netIncome":-2.5e6,"eps":1.65}}"#,
        );
        let e = earnings(&own).expect("earnings");
        let want = [
            "Earnings reported Apr 29, 2026",
            "Quarter ending Mar 2026",
            "EPS $1.65",
            "Revenue $95.36B",
            "Net income −$2.50M",
            "From SEC filings",
        ];
        assert_eq!(e.lines, want);
        let d = dividend(&read(r#"{"d":"2026-05-11","a":0.0275,"pay":"2026-05-14"}"#)).expect("a dividend");
        assert_eq!(d.lines, ["Dividend $0.0275 per share", "Ex-date May 11, 2026", "Paid May 14, 2026"]);
        let s = split(&read(r#"{"d":"2026-06-01","from":10,"to":1}"#)).expect("a split");
        assert_eq!(s.lines[0], "Reverse split 1-for-10");
    }
}
