//! Every market's bars and prices in one place.

use crate::alpaca::{Alpaca, NATIVES as STOCK_NATIVES};
use crate::config::StockConfig;
use crate::daily::Daily;
use crate::hub::{Hub, HubNews};
use crate::prices::{OnPrice, PriceFeed, PriceFeeds, Priced};
use crate::stock_feed::{StockFeed, feed_error};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, PoisonError, RwLock, Weak};
use std::time::Duration;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Unit, Zone};
use tickr_base::session::Session;
use tickr_feed::binance::NATIVES as CRYPTO_NATIVES;
use tickr_feed::hyperliquid::{Hyperliquid, coin, prices};
use tickr_feed::index::{Indices, PERPS};
use tickr_feed::perps::Perps;
use tickr_feed::resample::{Profile, Resampling};
use tickr_feed::spread::Spreads;
use tickr_feed::time::{every, now};
use tickr_feed::{Ask, Bars, Feed, FeedError, Following, Link, Live, OnLive, OnTicker, Start, Trouble, lock, since};
use tickr_market::indices::{daily_series, index_hours, index_info};
use tickr_market::symbol::{Listing, Market, market_of, ticker_of};

const DAY: Interval = Interval::new(1, Unit::Day);
const DAILY_EVERY: Duration = Duration::from_secs(3600);

/// US stocks, once there are keys for them.
#[derive(Clone)]
pub struct Stocks {
    pub alpaca: Arc<Alpaca>,
    pub hub: Arc<Hub>,
}

impl Stocks {
    pub fn connect(config: StockConfig, data: &Path) -> Stocks {
        let alpaca = Alpaca::new(config, Some(data.join("bars")));
        alpaca.warm();
        Stocks { hub: Hub::new(alpaca.clone()), alpaca }
    }
}

/// Daily series as a feed.
pub struct DailyFeed(pub Arc<Daily>);

impl DailyFeed {
    fn series(symbol: &str) -> Result<String, FeedError> {
        let missing = || FeedError::new(Trouble::NotFound, format!("No daily series for {symbol}."));
        daily_series(symbol).ok_or_else(missing)
    }
}

impl Feed for DailyFeed {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        if interval != DAY {
            return Err(FeedError::new(Trouble::NotFound, "Only daily values are published for this rate."));
        }
        let bars = self.0.bars(&DailyFeed::series(symbol)?, false).map_err(feed_error)?;
        let end = bars.partition_point(|b| ask.end.is_none_or(|end| b.time <= end));
        Ok(bars[end.saturating_sub(ask.count())..end].to_vec())
    }

    fn follow(&self, symbol: &str, interval: Interval, _start: Start, on: OnLive) -> Following {
        on(Live::State(Link::Open));
        let Some(series) = daily_series(symbol).filter(|_| interval == DAY) else {
            return Following::none();
        };
        let (daily, last) = (self.0.clone(), std::sync::Mutex::new(None));
        every(DAILY_EVERY, move || {
            let Some(bar) = daily.bars(&series, false).ok().and_then(|bars| bars.last().copied()) else {
                return;
            };
            let before = lock(&last).replace(bar);
            if before.is_some_and(|b| (b.time, b.close) != (bar.time, bar.close)) {
                on(Live::Bar(bar));
            }
        })
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        let known = |id: &String| Some((id.clone(), daily_series(id)?));
        let all: Vec<(String, String)> = symbols.iter().filter_map(known).collect();
        let daily = self.0.clone();
        if all.is_empty() {
            return Following::none();
        }
        every(DAILY_EVERY / 2, move || {
            for (id, series) in &all {
                let bars = daily.bars(series, true).unwrap_or_default();
                if let Some(last) = bars.last() {
                    let before = bars.len().checked_sub(2).map_or(last.close, |k| bars[k].close);
                    on(since(id, last.close, before, None));
                }
            }
        })
    }

    fn supports(&self, _symbol: &str, interval: Interval) -> bool {
        interval == DAY
    }
}

/// The feeds of each market. Stocks may come and go while it runs.
struct Set {
    stocks: Option<Stocks>,
    us: Option<Arc<dyn Feed>>,
    index: Arc<dyn Feed>,
}

pub struct Markets {
    pub crypto: Arc<dyn Feed>,
    raw_crypto: Arc<dyn Feed>,
    pub perps: Arc<Perps>,
    pub daily: Arc<Daily>,
    spreads: Spreads,
    set: RwLock<Set>,
}

impl Markets {
    /// `crypto` is where coins come from.
    pub fn new(crypto: Arc<dyn Feed>, stocks: Option<Stocks>, data: &Path) -> Arc<Markets> {
        Arc::new_cyclic(|own: &Weak<Markets>| {
            let of_shares = own.clone();
            let shares = move |ticker: &str| {
                let alpaca = of_shares.upgrade()?.stocks()?.alpaca;
                let ask = crate::alpaca::BarAsk {
                    ticker,
                    interval: DAY,
                    end: None,
                    limit: 10_000,
                    overnight: false,
                    dividends: false,
                };
                Some(alpaca.bars(&ask, &crate::line::For::SOMEONE).map(|bars| bars.to_vec()))
            };
            let daily = Daily::new(data, Box::new(shares));
            let perps = Arc::new(Perps::default());
            let resampled = Resampling::new(crypto.clone(), Profile::new(&CRYPTO_NATIVES, Zone::Utc));
            Markets {
                crypto: Arc::new(resampled),
                raw_crypto: crypto,
                set: RwLock::new(Markets::set_of(stocks, &perps, &daily)),
                perps,
                daily,
                spreads: Spreads { legs: own.clone() },
            }
        })
    }

    fn set_of(stocks: Option<Stocks>, perps: &Arc<Perps>, daily: &Arc<Daily>) -> Set {
        let us = stocks.clone().map(|Stocks { alpaca, hub }| -> Arc<dyn Feed> {
            let profile = Profile { live_any_interval: true, ..Profile::new(&STOCK_NATIVES, Zone::NewYork) };
            Arc::new(Resampling::new(Arc::new(StockFeed { alpaca, hub }), profile))
        });
        let rates = Resampling::new(Arc::new(DailyFeed(daily.clone())), Profile::new(&[DAY], Zone::Utc));
        let perps = Resampling::new(Arc::new(Hyperliquid { history: perps.clone() }), PERPS);
        let index = Indices { perps: Arc::new(perps), stocks: us.clone(), rates: Arc::new(rates) };
        Set { stocks, us, index: Arc::new(index) }
    }

    pub fn stocks(&self) -> Option<Stocks> {
        self.set.read().unwrap_or_else(PoisonError::into_inner).stocks.clone()
    }

    pub fn change_stocks(&self, stocks: Option<Stocks>) {
        let next = Markets::set_of(stocks, &self.perps, &self.daily);
        let before = std::mem::replace(&mut *self.set.write().unwrap_or_else(PoisonError::into_inner), next);
        if let Some(stocks) = before.stocks {
            stocks.hub.close();
        }
    }

    fn feed(&self, market: Market) -> Option<Arc<dyn Feed>> {
        match market {
            Market::Crypto => Some(self.crypto.clone()),
            Market::Us => self.set.read().unwrap_or_else(PoisonError::into_inner).us.clone(),
            Market::Index => Some(self.set.read().unwrap_or_else(PoisonError::into_inner).index.clone()),
            Market::Spread => None,
        }
    }

    /// Does something with the feed of a symbol.
    fn with<T>(&self, symbol: &str, or: T, job: impl FnOnce(&dyn Feed) -> T) -> T {
        match market_of(symbol) {
            Market::Spread => job(&self.spreads),
            market => self.feed(market).map_or(or, |feed| job(&*feed)),
        }
    }

    /// Prices as alerts, the practice account and the portfolio follow them.
    pub fn price_feeds(&self) -> PriceFeeds {
        let hub = self.stocks().map(|s| s.hub);
        let mut feeds = vec![
            (Market::Crypto, ticker_prices(self.raw_crypto.clone())),
            (Market::Index, index_prices(hub.clone(), self.daily.clone())),
        ];
        if let Some(hub) = hub {
            feeds.push((Market::Us, stock_prices(hub)));
        }
        feeds
    }
}

fn ticker_prices(feed: Arc<dyn Feed>) -> PriceFeed {
    Arc::new(move |symbols, on| {
        let hear = move |t: tickr_market::phase::Ticker| {
            on(&t.symbol, Priced { price: t.price, change: Some(t.change), time: t.time });
        };
        feed.tickers(symbols, Arc::new(hear))
    })
}

fn stock_prices(hub: Arc<Hub>) -> PriceFeed {
    Arc::new(move |symbols, on| {
        let ids: HashMap<String, String> = symbols.iter().map(|id| (ticker_of(id).into_owned(), id.clone())).collect();
        let watch: Vec<String> = ids.keys().cloned().collect();
        hub.listen([], watch, move |news| {
            let HubNews::Quotes(quotes) = news else {
                return;
            };
            for q in quotes {
                if let Some(id) = ids.get(&q.ticker) {
                    on(id, Priced { price: q.price, change: Some(q.price - q.previous), time: q.time });
                }
            }
        })
    })
}

/// A shut market's perpetual goes on moving, but the index doesn't.
fn index_prices(hub: Option<Arc<Hub>>, daily: Arc<Daily>) -> PriceFeed {
    let stocks = hub.map(stock_prices);
    Arc::new(move |symbols, on| {
        let mut all = Vec::new();
        let mut funds: HashMap<String, (String, f64)> = HashMap::new();
        for id in symbols {
            if let Some((fund, scale)) = index_info(id).and_then(|i| i.etf) {
                funds.insert(fund.to_string(), (id.clone(), scale));
            } else if coin(id).is_some() {
                let (own, on, hours) = (id.clone(), on.clone(), index_hours(id));
                all.push(prices(id, move |price, _| {
                    if hours.is_none_or(|h| h.session_day(now()).is_some()) {
                        on(&own, Priced { price, ..Priced::default() });
                    }
                }));
            } else if let Some(series) = daily_series(id) {
                let (own, on, daily) = (id.clone(), on.clone(), daily.clone());
                all.push(every(DAILY_EVERY, move || {
                    if let Some(bar) = daily.bars(&series, false).ok().and_then(|bars| bars.last().copied()) {
                        on(&own, Priced { price: bar.close, ..Priced::default() });
                    }
                }));
            }
        }
        if let Some(stocks) = stocks.as_ref().filter(|_| !funds.is_empty()) {
            let names: Vec<String> = funds.keys().cloned().collect();
            let hear: OnPrice = Arc::new(move |fund, priced| {
                if let Some((id, scale)) = funds.get(fund) {
                    on(id, Priced { price: priced.price * scale, ..Priced::default() });
                }
            });
            all.push(stocks(&names, hear));
        }
        Following::all(all)
    })
}

fn not_connected() -> FeedError {
    FeedError::new(Trouble::Unavailable, "US stocks are not connected")
}

impl Feed for Markets {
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
        let mut found = tickr_feed::together(feeds.map(search).into());
        if query.contains(['-', '+', '*', '/', '(', ')']) {
            found.push(self.spreads.search(query));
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
        self.crypto.on_source_change(on)
    }

    fn source_change(&self, symbol: &str) -> Result<Option<(Time, Vec<String>)>, FeedError> {
        self.with(symbol, Ok(None), |feed| feed.source_change(symbol))
    }
}
