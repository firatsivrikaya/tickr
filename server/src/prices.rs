use std::collections::HashMap;
use std::sync::Arc;
use tickr_base::date::Time;
use tickr_feed::Following;
use tickr_market::symbol::{Market, market_of};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Priced {
    pub price: f64,
    /// Since the day before.
    pub change: Option<f64>,
    pub time: Option<Time>,
}

pub type OnPrice = Arc<dyn Fn(&str, Priced) + Send + Sync>;
/// Follows the prices of some symbols of one market.
pub type PriceFeed = Arc<dyn Fn(&[String], OnPrice) -> Following + Send + Sync>;
pub type PriceFeeds = Vec<(Market, PriceFeed)>;

/// Follows the prices something needs, whichever markets they are of.
pub struct Prices {
    feeds: PriceFeeds,
    on: OnPrice,
    followed: HashMap<Market, (Vec<String>, Following)>,
}

impl Prices {
    pub fn new(feeds: PriceFeeds, on: OnPrice) -> Prices {
        Prices { feeds, on, followed: HashMap::new() }
    }

    /// Follows these and nothing else.
    pub fn follow<'a>(&mut self, symbols: impl IntoIterator<Item = &'a String>) {
        let mut wanted: HashMap<Market, Vec<String>> = HashMap::new();
        symbols.into_iter().for_each(|s| wanted.entry(market_of(s)).or_default().push(s.clone()));
        for (market, feed) in &self.feeds {
            let mut symbols = wanted.remove(market).unwrap_or_default();
            symbols.sort_unstable();
            symbols.dedup();
            if self.followed.get(market).is_some_and(|(now, _)| *now == symbols) {
                continue;
            }
            self.followed.remove(market);
            if !symbols.is_empty() {
                let following = feed(&symbols, self.on.clone());
                self.followed.insert(*market, (symbols, following));
            }
        }
    }

    /// Reads from other sources from now on, once `follow` is called again.
    pub fn change_feeds(&mut self, feeds: PriceFeeds) {
        self.followed.clear();
        self.feeds = feeds;
    }
}
