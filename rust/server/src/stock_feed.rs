//! Alpaca's stocks as a feed.

use crate::alpaca::{Alpaca, BarAsk, NATIVES, Quote};
use crate::hub::{Hub, HubNews, StockTrade};
use crate::line::{For, Gone};
use crate::stock_time::TradingDay;
use std::collections::HashMap;
use std::sync::Arc;
use tickr_base::interval::Interval;
use tickr_base::session::Session;
use tickr_feed::stocks::{Print, StockSource, Traded};
use tickr_feed::{Ask, Bars, FeedError, Following, Link, OnTicker, Trouble, since};
use tickr_market::phase::{Extended, Ticker};
use tickr_market::symbol::{Listing, Market, ticker_of};
use tickr_net::server::HttpError;

/// Alpaca as a source of stocks.
pub struct AlpacaStocks {
    pub alpaca: Arc<Alpaca>,
    pub hub: Arc<Hub>,
}

pub fn feed_error(e: HttpError) -> FeedError {
    let kind = match e.status {
        400 | 404 => Trouble::NotFound,
        429 => Trouble::Busy,
        _ => Trouble::Unavailable,
    };
    FeedError::new(kind, e.message).with_status(e.status)
}

/// A stock's quote as a ticker of the symbol it was asked for by.
pub fn ticker(id: &str, q: &Quote) -> Ticker {
    Ticker {
        volume: q.volume,
        regular_close: q.regular,
        time: q.time,
        extended: match q.part {
            Some("pre") => Some(Extended::Pre),
            Some("post") => Some(Extended::Post),
            Some("overnight") => Some(Extended::Overnight),
            _ => None,
        },
        delayed: q.is_late,
        ..since(id, q.price, q.previous, None)
    }
}

impl StockSource for AlpacaStocks {
    fn bars(&self, ticker: &str, interval: Interval, ask: &Ask) -> Bars {
        let wanted = BarAsk {
            ticker,
            interval,
            end: ask.end,
            limit: ask.count(),
            overnight: !ask.regular_hours,
            dividends: ask.dividends,
        };
        let unwanted = ask.unwanted.clone();
        let who = For { background: ask.background, gone: Gone::when(move || unwanted.is_given_up()) };
        Ok(self.alpaca.bars(&wanted, &who).map_err(feed_error)?.to_vec())
    }

    fn calendar(&self, year: i64) -> Result<Vec<Session>, FeedError> {
        Ok(self.alpaca.calendar(year).map_err(feed_error)?.iter().map(TradingDay::session).collect())
    }

    fn trades(&self, ticker: &str, on: Arc<dyn Fn(Traded) + Send + Sync>) -> Following {
        on(Traded::State(Link::Open));
        self.hub.listen([ticker.to_string()], [], move |news| {
            if let HubNews::Trades(trades) = news {
                let print = |t: &StockTrade| Print { price: t.trade.price, size: t.size, time: t.trade.time };
                on(Traded::Prints(&trades.iter().map(print).collect::<Vec<Print>>()));
            }
        })
    }

    fn quotes(&self, symbols: &[String], on: OnTicker) -> Following {
        let ids: HashMap<String, String> = symbols.iter().map(|id| (ticker_of(id).into_owned(), id.clone())).collect();
        let watch: Vec<String> = ids.keys().cloned().collect();
        self.hub.listen([], watch, move |news| {
            if let HubNews::Quotes(quotes) = news {
                quotes.iter().filter_map(|q| Some(ticker(ids.get(&q.ticker)?, q))).for_each(|t| on(t));
            }
        })
    }

    fn natives(&self) -> &[Interval] {
        &NATIVES
    }

    fn search(&self, query: &str) -> Result<Vec<Listing>, FeedError> {
        let found = self.alpaca.search(query).map_err(feed_error)?;
        let listing = |a: crate::stock_facts::Asset| Listing {
            id: format!("{}:{}", a.exchange, a.ticker),
            ticker: a.ticker,
            exchange: a.exchange,
            market: Market::Us,
            name: Some(a.name),
            alias: None,
            note: None,
        };
        Ok(found.into_iter().map(listing).collect())
    }
}
