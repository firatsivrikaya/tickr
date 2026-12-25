use crate::time::apart;
use crate::{
    Ask, Bars, Feed, FeedError, Following, Link, Live, OnLive, OnTicker, Start, Trouble, Unwanted, lock, since,
    together,
};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Zone};
use tickr_base::session::Session;
use tickr_market::formula::{Formula, Node};
use tickr_market::phase::Ticker;
use tickr_market::symbol::{Listing, Market, SPREAD, Symbol, market_of};

const MOST_READINGS: usize = 8;

/// Several bars worked into one by a formula. None where it has no answer, as when it divides by nothing.
fn combine(root: &Node, parts: &[Bar], time: Time) -> Option<Bar> {
    let worth = |f: fn(&Bar) -> f64| root.worth(&parts.iter().map(f).collect::<Vec<f64>>());
    let (open, close) = (worth(|c| c.open), worth(|c| c.close));
    let points = [open, close, worth(|c| c.high), worth(|c| c.low)];
    let high = points.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let low = points.iter().copied().fold(f64::INFINITY, f64::min);
    let is_whole = points.iter().all(|p| p.is_finite());
    is_whole.then_some(Bar { time, open, high, low, close, volume: 0.0, bought: f64::NAN })
}

fn period(bar: &Bar, interval: Interval) -> Time {
    interval.start(bar.time, Zone::Utc)
}

/// Bars for the periods every leg has one in.
pub fn combine_all(formula: &Formula, series: &[Vec<Bar>], interval: Interval) -> Vec<Bar> {
    let by_period = |list: &Vec<Bar>| list.iter().map(|c| (period(c, interval), *c)).collect::<HashMap<Time, Bar>>();
    let by_period: Vec<HashMap<Time, Bar>> = series.iter().map(by_period).collect();
    let bar = |first: &Bar| {
        let key = period(first, interval);
        let parts: Option<Vec<Bar>> = by_period.iter().map(|m| m.get(&key).copied()).collect();
        combine(&formula.root, &parts?, first.time)
    };
    series.first().map_or_else(Vec::new, |first| first.iter().filter_map(bar).collect())
}

/// Charts of formulas, each symbol in them read from `legs`.
pub struct Spreads {
    pub legs: Weak<dyn Feed>,
}

struct Legs {
    latest: Vec<Option<Bar>>,
    links: Vec<Link>,
}

impl Legs {
    /// The formula's bar now. A leg with nothing in the newest period yet counts at its last price.
    fn bar(&self, root: &Node, interval: Interval) -> Option<Bar> {
        let latest: Vec<Bar> = self.latest.iter().copied().collect::<Option<_>>()?;
        let newest = latest.iter().map(|c| period(c, interval)).max()?;
        let time = latest.iter().find(|c| period(c, interval) == newest)?.time;
        let flat = |c: &Bar| Bar { open: c.close, high: c.close, low: c.close, ..*c };
        let part = |c: &Bar| if period(c, interval) == newest { *c } else { flat(c) };
        combine(root, &latest.iter().map(part).collect::<Vec<Bar>>(), time)
    }

    fn link(&self) -> Link {
        [Link::Closed, Link::Connecting].into_iter().find(|l| self.links.contains(l)).unwrap_or(Link::Open)
    }
}

impl Spreads {
    fn legs(&self) -> Result<Arc<dyn Feed>, FeedError> {
        self.legs.upgrade().ok_or_else(|| FeedError::new(Trouble::Unavailable, "The feeds are closed."))
    }

    /// One leg that speaks for the whole formula, when all are of one market.
    fn only_market(symbol: &str) -> Option<String> {
        let legs = Formula::of(symbol)?.legs;
        let first = market_of(legs.first()?);
        legs.iter().all(|leg| market_of(leg) == first).then(|| legs[0].clone())
    }

    /// What a name in a formula being typed may mean.
    fn readings(feed: &Arc<dyn Feed>, leg: &str) -> Vec<Listing> {
        if leg.contains(':') {
            let symbol = Symbol::read(leg);
            let (ticker, exchange, market) = (symbol.ticker.to_string(), symbol.exchange.to_string(), symbol.market);
            return vec![Listing {
                id: leg.to_string(),
                ticker,
                exchange,
                market,
                name: None,
                alias: None,
                note: None,
            }];
        }
        let mut found = feed.search(leg).unwrap_or_default();
        found.retain(|s| s.market != Market::Spread);
        let is_exact = |s: &Listing| s.ticker == leg || s.alias.as_deref() == Some(leg);
        if found.iter().any(is_exact) {
            found.retain(is_exact);
        } else {
            found.truncate(1);
        }
        found
    }
}

impl Feed for Spreads {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        let formula = Formula::of(symbol)
            .ok_or_else(|| FeedError::new(Trouble::NotFound, format!("{symbol} isn’t a formula tickr can chart.")))?;
        let feed = self.legs()?;
        let series = together(formula.legs.iter().map(|leg| || feed.bars(leg, interval, ask)).collect());
        Ok(combine_all(&formula, &series.into_iter().collect::<Result<Vec<_>, _>>()?, interval))
    }

    fn follow(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following {
        let (Some(formula), Ok(feed)) = (Formula::of(symbol), self.legs()) else {
            return Following::none();
        };
        let count = formula.legs.len();
        let legs = Legs { latest: vec![None; count], links: vec![Link::Connecting; count] };
        let legs = Arc::new(Mutex::new(legs));
        let formula = Arc::new(formula);
        let stopped = Unwanted::default();
        let mut all = Vec::new();
        for (i, leg) in formula.legs.iter().enumerate() {
            let (own, root, tell) = (legs.clone(), formula.clone(), on.clone());
            let hear = move |live| {
                let mut legs = lock(&own);
                match live {
                    Live::Bar(bar) => {
                        legs.latest[i] = Some(bar);
                        if let Some(bar) = legs.bar(&root.root, interval) {
                            tell(Live::Bar(bar));
                        }
                    }
                    Live::Gap => tell(Live::Gap),
                    Live::State(link) => {
                        legs.links[i] = link;
                        tell(Live::State(legs.link()));
                    }
                }
            };
            let begin = Start { seed: None, ..start };
            all.push(feed.follow(leg, interval, begin, Arc::new(hear)));
            let (own, root, tell, stopped) = (legs.clone(), formula.clone(), on.clone(), stopped.clone());
            let (feed, leg) = (feed.clone(), leg.clone());
            apart(move || {
                let ask = Ask { regular_hours: start.regular_hours, ..Ask::latest(1) };
                // Without it the leg waits for its first live bar.
                let last = feed.bars(&leg, interval, &ask).ok().and_then(|bars| bars.last().copied());
                let mut legs = lock(&own);
                if stopped.is_given_up() || legs.latest[i].is_some() || last.is_none() {
                    return;
                }
                legs.latest[i] = last;
                if let Some(bar) = legs.bar(&root.root, interval) {
                    tell(Live::Bar(bar));
                }
            });
        }
        Following::until(move || {
            stopped.give_up();
            drop(all);
        })
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        let formulas: Vec<(String, Formula)> =
            symbols.iter().filter_map(|id| Some((id.clone(), Formula::of(id)?))).collect();
        let mut legs: Vec<String> = formulas.iter().flat_map(|(_, f)| f.legs.clone()).collect();
        legs.sort_unstable();
        legs.dedup();
        let Ok(feed) = self.legs() else {
            return Following::none();
        };
        if legs.is_empty() {
            return Following::none();
        }
        let last: Mutex<HashMap<String, (f64, f64)>> = Mutex::default();
        let hear = move |t: Ticker| {
            let mut last = lock(&last);
            last.insert(t.symbol.clone(), (t.price, t.price - t.change));
            for (id, formula) in formulas.iter().filter(|(_, f)| f.legs.contains(&t.symbol)) {
                let known: Option<Vec<(f64, f64)>> = formula.legs.iter().map(|leg| last.get(leg).copied()).collect();
                let Some(known) = known else {
                    continue;
                };
                let (now, before): (Vec<f64>, Vec<f64>) = known.into_iter().unzip();
                let (now, before) = (formula.root.worth(&now), formula.root.worth(&before));
                if now.is_finite() && before.is_finite() {
                    let ticker = since(id, now, before, None);
                    // A difference may be below nothing, and up is still up there.
                    on(Ticker { change_percent: ticker.change_percent * before.signum(), ..ticker });
                }
            }
        };
        feed.tickers(&legs, Arc::new(hear))
    }

    fn supports(&self, symbol: &str, interval: Interval) -> bool {
        let (Some(formula), Ok(feed)) = (Formula::of(symbol), self.legs()) else {
            return false;
        };
        !interval.is_ticks() && formula.legs.iter().all(|leg| feed.supports(leg, interval))
    }

    fn has_sessions(&self) -> bool {
        true
    }

    fn sessions(&self, symbol: &str, from: Time, to: Time) -> Result<Option<Vec<Session>>, FeedError> {
        Spreads::only_market(symbol).map_or(Ok(None), |leg| self.legs()?.sessions(&leg, from, to))
    }

    fn zone(&self, symbol: &str) -> Zone {
        let feed = self.legs();
        Spreads::only_market(symbol).and_then(|leg| Some(feed.ok()?.zone(&leg))).unwrap_or(Zone::Utc)
    }

    fn search(&self, query: &str) -> Result<Vec<Listing>, FeedError> {
        let formula = Some(query).filter(|q| q.contains(['-', '+', '*', '/', '(', ')'])).and_then(Formula::read);
        let Some(formula) = formula else {
            return Ok(Vec::new());
        };
        let feed = self.legs()?;
        let readings = together(formula.legs.iter().map(|leg| || Spreads::readings(&feed, leg)).collect());
        let mut choices: Vec<Vec<Listing>> = vec![Vec::new()];
        for options in &readings {
            let longer = |c: &Vec<Listing>| {
                let with = |o: &Listing| c.iter().chain([o]).cloned().collect::<Vec<Listing>>();
                options.iter().map(with).collect::<Vec<_>>()
            };
            choices = choices.iter().flat_map(longer).take(MOST_READINGS).collect();
        }
        // Those that keep to one market are likelier meant.
        choices.sort_by_key(|legs| {
            let mut markets: Vec<Market> = Vec::new();
            legs.iter().for_each(|l| {
                if !markets.contains(&l.market) {
                    markets.push(l.market)
                }
            });
            markets.len()
        });
        let is_unclear = choices.len() > 1;
        let listing = |legs: Vec<Listing>| {
            let own = Formula { legs: legs.iter().map(|l| l.id.clone()).collect(), root: formula.root.clone() };
            let id = own.id();
            let describe = |l: &Listing| {
                let name = l.name.as_deref().and_then(|n| n.split(" · ").next()).unwrap_or(&l.ticker);
                format!("{name} ({})", l.exchange)
            };
            let name = if is_unclear {
                Formula { legs: legs.iter().map(describe).collect(), root: formula.root.clone() }.text()
            } else {
                "Formula of symbols".to_string()
            };
            let ticker = Symbol::read(&id).ticker.to_string();
            let exchange = SPREAD.to_string();
            Listing { id, ticker, exchange, market: Market::Spread, name: Some(name), alias: None, note: None }
        };
        Ok(choices.into_iter().map(listing).collect())
    }
}
