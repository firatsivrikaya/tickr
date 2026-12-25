//! Every market the app shows, and what only some of them can tell.

use crate::indices::{ServerPerps, ServerRates};
use crate::server::Server;
use crate::stocks::ServerStocks;
use crate::stream::ServerStream;
use std::sync::Arc;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Unit, Zone};
use tickr_base::json::Json;
use tickr_base::session::Session;
use tickr_feed::binance::NATIVES as CRYPTO_NATIVES;
use tickr_feed::failover::{self, Failover};
use tickr_feed::index::{Indices, PERPS};
use tickr_feed::prints::TickBars;
use tickr_feed::resample::{Profile, Resampling};
use tickr_feed::screen::{OnScreen, follow_crypto};
use tickr_feed::sources::Sources;
use tickr_feed::spread::Spreads;
use tickr_feed::stocks::{NATIVES as STOCK_NATIVES, StockFeed};
use tickr_feed::{Ask, Bars, Feed, FeedError, Following, OnLive, OnTicker, Start};
use tickr_market::symbol::{Listing, Market, market_of};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Screen {
    Coins,
    Perpetuals,
    Stocks,
}

/// One of two feeds of the same market, by what is asked.
struct Either<A: Feed, B: Feed> {
    usual: A,
    other: B,
    wants_other: fn(Interval, bool) -> bool,
}

impl<A: Feed, B: Feed> Either<A, B> {
    fn of(&self, interval: Interval, dividends: bool) -> &dyn Feed {
        if (self.wants_other)(interval, dividends) { &self.other } else { &self.usual }
    }
}

impl<A: Feed, B: Feed> Feed for Either<A, B> {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        self.of(interval, ask.dividends).bars(symbol, interval, ask)
    }

    fn follow(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following {
        self.of(interval, start.dividends).follow(symbol, interval, start, on)
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        self.usual.tickers(symbols, on)
    }

    fn supports(&self, symbol: &str, interval: Interval) -> bool {
        self.of(interval, false).supports(symbol, interval)
    }

    fn has_sessions(&self) -> bool {
        self.usual.has_sessions()
    }

    fn sessions(&self, symbol: &str, from: Time, to: Time) -> Result<Option<Vec<Session>>, FeedError> {
        self.usual.sessions(symbol, from, to)
    }

    fn zone(&self, symbol: &str) -> Zone {
        self.usual.zone(symbol)
    }

    fn search(&self, query: &str) -> Result<Vec<Listing>, FeedError> {
        self.usual.search(query)
    }

    fn source_note(&self, symbol: &str) -> Option<String> {
        self.usual.source_note(symbol)
    }

    fn on_source_change(&self, on: Arc<dyn Fn() + Send + Sync>) -> Following {
        self.usual.on_source_change(on)
    }

    fn source_change(&self, symbol: &str) -> Result<Option<(Time, Vec<String>)>, FeedError> {
        self.usual.source_change(symbol)
    }
}

/// Stocks as they would have cost with their dividends taken out of past prices.
struct Adjusted(StockFeed);

impl Feed for Adjusted {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        self.0.bars(symbol, interval, &Ask { dividends: true, ..ask.clone() })
    }

    fn follow(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following {
        self.0.follow(symbol, interval, Start { dividends: true, ..start }, on)
    }

    fn supports(&self, symbol: &str, interval: Interval) -> bool {
        self.0.supports(symbol, interval)
    }

    fn has_sessions(&self) -> bool {
        true
    }

    fn sessions(&self, symbol: &str, from: Time, to: Time) -> Result<Option<Vec<Session>>, FeedError> {
        self.0.sessions(symbol, from, to)
    }

    fn zone(&self, symbol: &str) -> Zone {
        self.0.zone(symbol)
    }
}

pub struct Markets {
    /// Chooses between Binance and its backup.
    pub crypto: Failover,
    pub stocks: Arc<ServerStocks>,
    pub stream: Arc<ServerStream>,
    pub server: Server,
    coins: Arc<dyn Feed>,
    us: Arc<dyn Feed>,
    index: Arc<dyn Feed>,
    spreads: Spreads,
}

impl Markets {
    pub fn new(server: Server, calendars: Json, save: impl Fn(&Json) + Send + Sync + 'static) -> Arc<Markets> {
        Arc::new_cyclic(|own: &std::sync::Weak<Markets>| {
            let stream = ServerStream::new(server.clone());
            let stocks = ServerStocks::new(server.clone(), stream.clone(), calendars, save);
            let crypto = failover::crypto();
            let profile =
                Profile { live_any_interval: true, page: 5000, ..Profile::new(&STOCK_NATIVES, Zone::NewYork) };
            let source = StockFeed(stocks.clone());
            let us: Arc<dyn Feed> = Arc::new(Either {
                usual: Resampling::new(Arc::new(source.clone()), profile),
                other: Resampling::new(Arc::new(Adjusted(source)), profile),
                wants_other: |_, dividends| dividends,
            });
            let perps = Arc::new(ServerPerps { server: server.clone(), stream: stream.clone() });
            const DAILY: &[Interval] = &[Interval::new(1, Unit::Day)];
            let rates =
                Resampling::new(Arc::new(ServerRates { server: server.clone() }), Profile::new(DAILY, Zone::Utc));
            let index = Indices {
                perps: Arc::new(Resampling::new(perps, PERPS)),
                stocks: Some(us.clone()),
                rates: Arc::new(rates),
            };
            let by_time = Resampling::new(Arc::new(crypto.clone()), Profile::new(&CRYPTO_NATIVES, Zone::Utc));
            Markets {
                coins: Arc::new(Either {
                    usual: by_time,
                    other: TickBars::default(),
                    wants_other: |interval, _| interval.is_ticks(),
                }),
                crypto,
                stocks,
                stream,
                server,
                us,
                index: Arc::new(index),
                spreads: Spreads { legs: own.clone() },
            }
        })
    }

    pub fn screen(&self, screen: Screen, on: OnScreen) -> Following {
        match screen {
            Screen::Coins => follow_crypto(false, on),
            Screen::Perpetuals => follow_crypto(true, on),
            Screen::Stocks => self.stocks.screen(on),
        }
    }

    pub fn is_stock(symbol: &str) -> bool {
        market_of(symbol) == Market::Us
    }
}

impl Sources for Markets {
    fn feed(&self, market: Market) -> Option<Arc<dyn Feed>> {
        match market {
            Market::Crypto => Some(self.coins.clone()),
            Market::Us => Some(self.us.clone()),
            Market::Index => Some(self.index.clone()),
            Market::Spread => None,
        }
    }

    fn spreads(&self) -> &Spreads {
        &self.spreads
    }
}
