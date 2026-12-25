//! Every market in one feed, each symbol asked of the one it belongs to.

use crate::spread::Spreads;
use crate::{Ask, Bars, Feed, FeedError, Following, OnLive, OnTicker, Start, Trouble, together};
use std::collections::HashMap;
use std::sync::Arc;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Zone};
use tickr_base::session::Session;
use tickr_market::symbol::{Listing, Market, market_of};

/// Something with a feed for each market. That makes it a feed of all of them.
pub trait Sources: Send + Sync {
    /// None for a market that isn't connected, and for formulas, which `spreads` answers.
    fn feed(&self, market: Market) -> Option<Arc<dyn Feed>>;

    fn spreads(&self) -> &Spreads;

    /// Does something with the feed of a symbol.
    fn with<T>(&self, symbol: &str, or: T, job: impl FnOnce(&dyn Feed) -> T) -> T
    where
        Self: Sized,
    {
        match market_of(symbol) {
            Market::Spread => job(self.spreads()),
            market => self.feed(market).map_or(or, |feed| job(&*feed)),
        }
    }
}

fn not_connected() -> FeedError {
    FeedError::new(Trouble::Unavailable, "US stocks are not connected")
}

impl<T: Sources> Feed for T {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        self.with(symbol, Err(not_connected()), |feed| feed.bars(symbol, interval, ask))
    }

    fn follow(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following {
        self.with(symbol, Following::none(), |feed| feed.follow(symbol, interval, start, on))
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        let mut by_market: HashMap<Market, Vec<String>> = HashMap::new();
        symbols.iter().for_each(|s| by_market.entry(market_of(s)).or_default().push(s.clone()));
        let follow = |(_, symbols): (Market, Vec<String>)| {
            self.with(&symbols[0], Following::none(), |feed| feed.tickers(&symbols, on.clone()))
        };
        Following::all(by_market.into_iter().map(follow).collect())
    }

    fn supports(&self, symbol: &str, interval: Interval) -> bool {
        self.with(symbol, true, |feed| feed.supports(symbol, interval))
    }

    fn has_sessions(&self) -> bool {
        true
    }

    fn sessions(&self, symbol: &str, from: Time, to: Time) -> Result<Option<Vec<Session>>, FeedError> {
        self.with(symbol, Err(not_connected()), |feed| feed.sessions(symbol, from, to))
    }

    fn zone(&self, symbol: &str) -> Zone {
        self.with(symbol, tickr_market::indices::market_zone(symbol), |feed| feed.zone(symbol))
    }

    fn search(&self, query: &str) -> Result<Vec<Listing>, FeedError> {
        let feeds = [Market::Index, Market::Us, Market::Crypto].map(|market| self.feed(market));
        let search = |feed: Option<Arc<dyn Feed>>| move || feed.map_or(Ok(Vec::new()), |feed| feed.search(query));
        let mut found = together(feeds.map(search).into());
        if query.contains(['-', '+', '*', '/', '(', ')']) {
            found.push(self.spreads().search(query));
        }
        let mut out: Vec<Listing> = found.into_iter().flatten().flatten().collect();
        let words = query.trim().to_uppercase();
        let rank = |s: &Listing| {
            let is_index = s.market == Market::Index;
            if s.ticker == words || s.alias.as_deref() == Some(&words) {
                if is_index { 0 } else { 1 }
            } else if is_index {
                2
            } else {
                if s.ticker.starts_with(&words) { 3 } else { 4 }
            }
        };
        out.sort_by_key(rank);
        Ok(out)
    }

    fn source_note(&self, symbol: &str) -> Option<String> {
        self.with(symbol, None, |feed| feed.source_note(symbol))
    }

    fn on_source_change(&self, on: Arc<dyn Fn() + Send + Sync>) -> Following {
        self.feed(Market::Crypto).map_or(Following::none(), |feed| feed.on_source_change(on))
    }

    fn source_change(&self, symbol: &str) -> Result<Option<(Time, Vec<String>)>, FeedError> {
        self.with(symbol, Ok(None), |feed| feed.source_change(symbol))
    }
}
