use crate::hyperliquid::{self, NATIVES};
use crate::resample::Profile;
use crate::{Ask, Bars, Feed, FeedError, Following, Live, OnLive, OnTicker, Start, Trouble, together};
use std::collections::HashMap;
use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Unit, Zone};
use tickr_base::session::Session;
use tickr_market::bars::is_intraday;
use tickr_market::indices::{daily_series, index_hours, index_info, index_source, market_zone, search_indices};
use tickr_market::phase::Ticker;
use tickr_market::symbol::Listing;

pub const PERPS: Profile = Profile { page: hyperliquid::PAGE, hours: index_hours, ..Profile::new(&NATIVES, Zone::Utc) };

fn scaled(bar: Bar, k: f64) -> Bar {
    let Bar { open, high, low, close, .. } = bar;
    Bar { open: open * k, high: high * k, low: low * k, close: close * k, bought: f64::NAN, ..bar }
}

fn is_perp(symbol: &str) -> bool {
    hyperliquid::coin(symbol).is_some()
}

fn etf(symbol: &str) -> Option<(&'static str, f64)> {
    index_info(symbol)?.etf
}

fn is_daily(symbol: &str) -> bool {
    daily_series(symbol).is_some()
}

/// Indices, each from what stands for it: a perpetual, a fund times a number, or a daily series.
pub struct Indices {
    pub perps: Arc<dyn Feed>,
    /// None while US stocks aren't connected.
    pub stocks: Option<Arc<dyn Feed>>,
    pub rates: Arc<dyn Feed>,
}

impl Indices {
    fn direct(&self, symbol: &str) -> &Arc<dyn Feed> {
        if is_perp(symbol) || !is_daily(symbol) { &self.perps } else { &self.rates }
    }

    /// The perpetual's bars, with the daily series before the day it began.
    fn with_history(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        let feeds = [&self.perps, &self.rates];
        let load = feeds.map(|feed| move || feed.bars(symbol, interval, ask));
        let mut answers = together(load.into()).into_iter();
        let perp = answers.next().unwrap_or(Ok(Vec::new()))?;
        let daily = answers.next().unwrap_or(Ok(Vec::new()));
        let first = perp.first().map_or(Time::MAX, |c| c.time);
        let mut rows = if perp.is_empty() { daily? } else { daily.unwrap_or_default() };
        rows.retain(|c| c.time < first);
        rows.extend(perp);
        if let Some(limit) = ask.limit {
            rows.drain(..rows.len().saturating_sub(limit));
        }
        Ok(rows)
    }
}

impl Feed for Indices {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        if is_perp(symbol) && is_daily(symbol) && !is_intraday(interval) {
            return self.with_history(symbol, interval, ask);
        }
        let Some((fund, scale)) = etf(symbol) else {
            return self.direct(symbol).bars(symbol, interval, ask);
        };
        let missing = "This index is built from an ETF and needs US stock data.";
        let stocks = self.stocks.as_ref().ok_or_else(|| FeedError::new(Trouble::Unavailable, missing))?;
        Ok(stocks.bars(fund, interval, ask)?.into_iter().map(|c| scaled(c, scale)).collect())
    }

    fn follow(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following {
        let Some((fund, scale)) = etf(symbol) else {
            return self.direct(symbol).follow(symbol, interval, start, on);
        };
        let Some(stocks) = &self.stocks else {
            return Following::none();
        };
        let start = Start { seed: start.seed.map(|seed| scaled(seed, 1.0 / scale)), ..start };
        let hear = move |live| match live {
            Live::Bar(bar) => on(Live::Bar(scaled(bar, scale))),
            state => on(state),
        };
        stocks.follow(fund, interval, start, Arc::new(hear))
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        let mut funds: HashMap<String, (String, f64)> = HashMap::new();
        let (mut perps, mut rates) = (Vec::new(), Vec::new());
        for id in symbols {
            if let Some((fund, scale)) = etf(id) {
                funds.insert(fund.to_string(), (id.clone(), scale));
            } else if is_perp(id) || !is_daily(id) {
                perps.push(id.clone());
            } else {
                rates.push(id.clone());
            }
        }
        let mut all = vec![self.perps.tickers(&perps, on.clone()), self.rates.tickers(&rates, on.clone())];
        if let Some(stocks) = self.stocks.as_ref().filter(|_| !funds.is_empty()) {
            let names: Vec<String> = funds.keys().cloned().collect();
            let hear = move |t: Ticker| {
                if let Some((id, k)) = funds.get(&t.symbol) {
                    let regular_close = t.regular_close.map(|c| c * k);
                    on(Ticker { symbol: id.clone(), price: t.price * k, change: t.change * k, regular_close, ..t });
                }
            };
            all.push(stocks.tickers(&names, Arc::new(hear)));
        }
        Following::all(all)
    }

    fn supports(&self, symbol: &str, interval: Interval) -> bool {
        if index_info(symbol).is_some_and(|i| i.monthly) && interval.unit != Unit::Month {
            return false;
        }
        match etf(symbol) {
            Some((fund, _)) => self.stocks.as_ref().is_none_or(|s| s.supports(fund, interval)),
            None => self.direct(symbol).supports(symbol, interval),
        }
    }

    fn has_sessions(&self) -> bool {
        true
    }

    fn sessions(&self, symbol: &str, from: Time, to: Time) -> Result<Option<Vec<Session>>, FeedError> {
        match etf(symbol) {
            Some((fund, _)) => self.stocks.as_ref().map_or(Ok(None), |s| s.sessions(fund, from, to)),
            None => self.perps.sessions(symbol, from, to),
        }
    }

    fn zone(&self, symbol: &str) -> Zone {
        market_zone(symbol)
    }

    fn search(&self, query: &str) -> Result<Vec<Listing>, FeedError> {
        Ok(search_indices(query))
    }

    fn source_change(&self, symbol: &str) -> Result<Option<(Time, Vec<String>)>, FeedError> {
        if !is_perp(symbol) || !is_daily(symbol) {
            return Ok(None);
        }
        let day = Interval::new(1, Unit::Day);
        let load = |feed: &Arc<dyn Feed>, limit| feed.bars(symbol, day, &Ask::latest(limit));
        let perp = load(&self.perps, 1000)?;
        let Some(time) = perp.first().map(|c| c.time) else {
            return Ok(None);
        };
        let source = index_source(symbol);
        let lines = match load(&self.rates, 1) {
            Ok(daily) if daily.is_empty() => return Ok(None),
            Ok(_) => [
                "The data source changes here".to_string(),
                format!("{source} closes before, perp prices after. The two can differ."),
            ],
            Err(_) => [
                "Older history is missing".to_string(),
                format!("{source} isn’t answering, so this chart starts here for now."),
            ],
        };
        Ok(Some((time, lines.into())))
    }
}
