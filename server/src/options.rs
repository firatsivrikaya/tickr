//! Option chains, and what options expect of a stock.

use crate::alpaca::query;
use crate::black_scholes::implied;
use crate::config::{DATA_URL, StockConfig};
use crate::line::{For, Line};
use crate::web::refuse;
use crate::wire::read_time;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use tickr_base::date::{DAY, Date, HOUR, SECOND, Time};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_base::session::{from_new_york, new_york_day};
use tickr_feed::cache::Cache;
use tickr_feed::figure;
use tickr_feed::time::now;
use tickr_net::server::HttpError;
use tickr_net::url::escape;

const CONTRACTS_KEPT: Time = 3 * HOUR;
const QUOTES_KEPT: Time = 30 * SECOND;
const KEPT: usize = 200;
const STRIKES_EACH_SIDE: usize = 20;
/// How many days ahead an outlook may look.
pub const HORIZONS: [i64; 10] = [0, 7, 14, 30, 60, 90, 180, 270, 365, 10_000];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Call,
    Put,
}

/// Strikes in thousandths of a dollar, as contracts count them, with how many contracts are held.
type Strikes = BTreeMap<i64, Option<f64>>;

#[derive(Default)]
struct Listed {
    call: Strikes,
    put: Strikes,
}

impl Listed {
    fn of(&self, side: Side) -> &Strikes {
        if side == Side::Call { &self.call } else { &self.put }
    }
}

struct Contracts {
    expiries: BTreeMap<String, Listed>,
    interest_day: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Greeks {
    pub iv: f64,
    pub delta: f64,
    pub gamma: f64,
    pub theta: f64,
    pub vega: f64,
}

/// A contract's prices.
#[derive(Clone, Debug)]
struct Quoted {
    expiry: String,
    side: Side,
    strike: i64,
    bid: f64,
    ask: f64,
    last: Option<(f64, Option<Time>)>,
    /// What was traded, and on which day.
    volume: Option<(Time, f64)>,
    iv: Option<f64>,
    greeks: [Option<f64>; 4],
    is_computed: bool,
}

/// Reads `AAPL261218C00330000`: the root, the day, call or put, and the strike in thousandths.
pub fn read_contract(symbol: &str) -> Option<(&str, String, Side, i64)> {
    let at = symbol.len().checked_sub(15).filter(|at| *at > 0 && symbol.is_ascii())?;
    let (root, rest) = symbol.split_at(at);
    let (day, side, strike) = (&rest[..6], &rest[6..7], &rest[7..]);
    let letters = root.strip_suffix(|c: char| c.is_ascii_digit()).unwrap_or(root);
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    let is_sound = !letters.is_empty() && letters.bytes().all(|b| b.is_ascii_uppercase());
    let side = match side {
        "C" => Side::Call,
        "P" => Side::Put,
        _ => return None,
    };
    let expiry = format!("20{}-{}-{}", &day[..2], &day[2..4], &day[4..]);
    (is_sound && digits(day) && digits(strike)).then_some((root, expiry, side, strike.parse().ok()?))
}

/// A split or merger leaves contracts that deliver something other than 100 shares, under the ticker with a digit.
fn root_of(ticker: &str) -> String {
    ticker.chars().filter(char::is_ascii_uppercase).collect()
}

fn dollars(strike: i64) -> f64 {
    strike as f64 / 1000.0
}

fn day_of(t: Time) -> String {
    Date::from_days(new_york_day(t)).to_string()
}

/// Four in the afternoon of its day.
fn expires_at(expiry: &str) -> Time {
    Date::parse(expiry).map_or(0, |d| from_new_york(d.start() + 16 * HOUR))
}

impl Quoted {
    fn read(root: &str, symbol: &str, v: &Json) -> Option<Quoted> {
        let (own, expiry, side, strike) = read_contract(symbol)?;
        if own != root {
            return None;
        }
        let (quote, trade, day) = (v.get("latestQuote"), v.get("latestTrade"), v.get("dailyBar"));
        let time = |v: &Json| v.get("t").text().and_then(read_time);
        let greeks = v.get("greeks");
        Some(Quoted {
            expiry,
            side,
            strike,
            bid: quote.get("bp").number().unwrap_or(0.0),
            ask: quote.get("ap").number().unwrap_or(0.0),
            last: trade.get("p").number().map(|p| (p, time(trade))),
            volume: time(day).zip(day.get("v").number()),
            iv: v.get("impliedVolatility").number().filter(|iv| *iv != 0.0),
            greeks: ["delta", "gamma", "theta", "vega"].map(|key| greeks.get(key).number()),
            is_computed: false,
        })
    }

    fn middle(&self) -> Option<f64> {
        (self.bid > 0.0 && self.ask >= self.bid).then_some((self.bid + self.ask) / 2.0)
    }

    fn volume_in(&self, session: Option<&str>) -> f64 {
        self.volume.filter(|(t, _)| Some(day_of(*t).as_str()) == session).map_or(0.0, |(_, v)| v)
    }

    fn json(&self, session: Option<&str>, interest: Option<f64>) -> Json {
        let mut out = object! { "bid" => self.bid, "ask" => self.ask, "volume" => self.volume_in(session) };
        let [delta, gamma, theta, vega] = self.greeks;
        let numbers = [
            ("last", self.last.map(|(p, _)| p)),
            ("lastAt", self.last.and_then(|(_, t)| t).map(|t| t as f64)),
            ("openInterest", interest),
            ("iv", self.iv),
            ("delta", delta),
            ("gamma", gamma),
            ("theta", theta),
            ("vega", vega),
        ];
        for (key, value) in numbers {
            if let Some(value) = value {
                out.set(key, value);
            }
        }
        if self.is_computed {
            out.set("computed", true);
        }
        out
    }
}

/// The last day anything of these was traded.
fn session_of(quoted: &[Quoted]) -> Option<String> {
    quoted.iter().filter_map(|q| q.volume).map(|(t, _)| t).max().map(day_of)
}

/// Where the stock is, going by where calls and puts of one strike cost the same.
fn implied_price(quoted: &[&Quoted]) -> Option<f64> {
    let puts: BTreeMap<i64, f64> =
        quoted.iter().filter(|q| q.side == Side::Put).filter_map(|q| Some((q.strike, q.middle()?))).collect();
    let gap = |q: &&Quoted| {
        let (call, put) = (q.middle().filter(|_| q.side == Side::Call)?, puts.get(&q.strike)?);
        Some(((call - put).abs(), dollars(q.strike) + call - put))
    };
    let first_least = |best: (f64, f64), own: (f64, f64)| if own.0 < best.0 { own } else { best };
    quoted.iter().filter_map(gap).reduce(first_least).map(|(_, price)| price)
}

/// Alpaca gives no volatility for options on the day they expire, so theirs is worked out from the quotes.
fn work_out_last_day(quoted: &mut [Quoted], now: Time) {
    let today = day_of(now);
    let last: Vec<&Quoted> = quoted.iter().filter(|q| q.expiry == today).collect();
    let Some(price) = implied_price(&last) else {
        return;
    };
    for q in quoted.iter_mut().filter(|q| q.expiry == today && q.iv.is_none()) {
        let left = expires_at(&today) - now;
        let worked = q.middle().and_then(|paid| implied(q.side == Side::Call, price, dollars(q.strike), left, paid));
        if let Some(g) = worked {
            q.iv = Some(g.iv);
            q.greeks = [g.delta, g.gamma, g.theta, g.vega].map(Some);
            q.is_computed = true;
        }
    }
}

/// The average volatility at the strike nearest the price.
fn at_the_money(quoted: &[&Quoted], price: f64) -> Option<f64> {
    let known: Vec<(i64, f64)> = quoted.iter().filter_map(|q| Some((q.strike, q.iv?))).collect();
    let strikes: Vec<i64> = known.iter().map(|(strike, _)| *strike).collect();
    let strike = strikes[nearest(&strikes, price)?];
    let same: Vec<f64> = known.iter().filter(|(own, _)| *own == strike).map(|(_, iv)| *iv).collect();
    Some(same.iter().sum::<f64>() / same.len() as f64)
}

fn nearest(strikes: &[i64], price: f64) -> Option<usize> {
    let away = |k: &usize| (dollars(strikes[*k]) - price).abs();
    (0..strikes.len()).min_by(|a, b| away(a).total_cmp(&away(b)))
}

pub struct Options {
    contracts: Cache<Arc<Contracts>, HttpError>,
    chains: Cache<Json, HttpError>,
    outlooks: Cache<Json, HttpError>,
}

impl Default for Options {
    fn default() -> Options {
        Options { contracts: Cache::new(KEPT), chains: Cache::new(KEPT), outlooks: Cache::new(KEPT) }
    }
}

/// How to ask for options: by way of whom, and for whom.
#[derive(Clone, Copy)]
pub struct Desk<'a> {
    pub options: &'a Options,
    pub config: &'a StockConfig,
    pub line: &'a Line,
    pub who: &'a For,
}

impl Desk<'_> {
    fn pages(&self, url: &str, pairs: &[(&str, &str)], mut read: impl FnMut(&Json)) -> Result<(), HttpError> {
        let base = format!("{url}?{}", query(pairs));
        let mut url = base.clone();
        loop {
            let page = self.line.get(&url, self.who)?;
            read(&page);
            let Some(token) = page.get("next_page_token").text() else {
                return Ok(());
            };
            url = format!("{base}&{}", query(&[("page_token", token)]));
        }
    }

    fn contracts(&self, ticker: &str) -> Result<Arc<Contracts>, HttpError> {
        let today = day_of(now());
        self.options.contracts.get(&format!("{ticker}|{today}"), CONTRACTS_KEPT, || {
            // Without an end Alpaca lists only the contracts that expire by the coming weekend.
            let end = day_of(now() + 3650 * DAY);
            let pairs = [
                ("underlying_symbols", ticker),
                ("status", "active"),
                ("expiration_date_gte", &today),
                ("expiration_date_lte", &end),
                ("limit", "10000"),
            ];
            let root = root_of(ticker);
            let mut out = Contracts { expiries: BTreeMap::new(), interest_day: None };
            self.pages(&format!("{}/v2/options/contracts", self.config.trading_url), &pairs, |page| {
                for c in page.get("option_contracts").list() {
                    let strike = figure(c.get("strike_price"));
                    let expiry = c.get("expiration_date").text();
                    let (Some(expiry), true) = (expiry, strike.is_finite()) else {
                        continue;
                    };
                    if c.get("root_symbol").text() != Some(&root) {
                        continue;
                    }
                    let listed = out.expiries.entry(expiry.to_string()).or_default();
                    let own = if c.get("type").text() == Some("call") { &mut listed.call } else { &mut listed.put };
                    let interest = Some(figure(c.get("open_interest"))).filter(|n| n.is_finite());
                    own.insert((strike * 1000.0).round() as i64, interest);
                    let day = c.get("open_interest_date").text().filter(|d| !d.is_empty()).map(str::to_string);
                    out.interest_day = out.interest_day.take().max(day);
                }
            })?;
            Ok(Arc::new(out))
        })
    }

    fn quotes(&self, ticker: &str, filter: &[(&str, &str)]) -> Result<Vec<Quoted>, HttpError> {
        let pairs = [&[("feed", "indicative"), ("limit", "1000")][..], filter].concat();
        let root = root_of(ticker);
        let mut out = Vec::new();
        let url = format!("{DATA_URL}/v1beta1/options/snapshots/{}", escape(ticker));
        self.pages(&url, &pairs, |page| {
            let quoted = |(symbol, v): &(String, Json)| Quoted::read(&root, symbol, v);
            out.extend(page.get("snapshots").entries().iter().filter_map(quoted));
        })?;
        work_out_last_day(&mut out, now());
        Ok(out)
    }

    /// Every contract that expires on a day, or on the next one when none is named.
    pub fn chain(&self, ticker: &str, wanted: Option<&str>) -> Result<Json, HttpError> {
        let contracts = self.contracts(ticker)?;
        let today = day_of(now());
        let open: Vec<&String> = contracts.expiries.keys().filter(|d| **d >= today).collect();
        let next = open.iter().find(|d| expires_at(d) > now()).or(open.first()).map(|d| d.as_str());
        let Some(expiry) = wanted.or(next) else {
            return Ok(object! {
                "expiries" => Vec::<Json>::new(), "expiry" => Json::Null, "rows" => Vec::<Json>::new(),
                "session" => Json::Null, "openInterestDay" => Json::Null,
            });
        };
        let Some(listed) = contracts.expiries.get(expiry).filter(|_| expiry >= today.as_str()) else {
            return refuse(404, "No options expire that day");
        };
        self.options.chains.get(&format!("{ticker}|{expiry}"), QUOTES_KEPT, || {
            let quoted = self.quotes(ticker, &[("expiration_date", expiry)])?;
            let session = session_of(&quoted);
            let mut rows: BTreeMap<i64, Json> = BTreeMap::new();
            for q in &quoted {
                let row = rows.entry(q.strike).or_insert_with(|| object! { "strike" => dollars(q.strike) });
                let interest = listed.of(q.side).get(&q.strike).copied().flatten();
                let side = if q.side == Side::Call { "call" } else { "put" };
                row.set(side, q.json(session.as_deref(), interest));
            }
            Ok(object! {
                "expiries" => open.iter().map(|d| d.as_str().into()).collect::<Vec<Json>>(), "expiry" => expiry,
                "rows" => rows.into_values().collect::<Vec<Json>>(), "session" => session,
                "openInterestDay" => contracts.interest_day.clone(),
            })
        })
    }

    /// How much options expect the price to move by each day up to a horizon, and where they are held.
    pub fn outlook(&self, ticker: &str, horizon: i64, price: f64) -> Result<Json, HttpError> {
        if !HORIZONS.contains(&horizon) {
            return refuse(400, "Invalid horizon");
        }
        let contracts = self.contracts(ticker)?;
        let now = now();
        let mut within: Vec<&String> = contracts.expiries.keys().filter(|d| expires_at(d) > now).collect();
        if horizon == 0 {
            within.truncate(1);
        } else {
            within.retain(|d| new_york_day(expires_at(d)) - new_york_day(now) <= horizon);
        }
        let interest_day = contracts.interest_day.clone();
        let listed = within.iter().filter_map(|d| contracts.expiries.get(*d));
        let all: BTreeSet<i64> = listed.flat_map(|l| l.call.keys().chain(l.put.keys())).copied().collect();
        let all: Vec<i64> = all.into_iter().collect();
        let (Some(first), Some(last), Some(middle)) = (within.first(), within.last(), nearest(&all, price)) else {
            return Ok(object! {
                "points" => Vec::<Json>::new(), "strikes" => Vec::<Json>::new(), "session" => Json::Null,
                "openInterestDay" => interest_day,
            });
        };
        let end = (middle + STRIKES_EACH_SIDE + 1).min(all.len());
        let strikes = &all[middle.saturating_sub(STRIKES_EACH_SIDE)..end];
        self.options.outlooks.get(&format!("{ticker}|{first}|{last}|{}", all[middle]), QUOTES_KEPT, || {
            let text = |strike: i64| tickr_base::number::number_text(dollars(strike));
            let (low, high) = (text(strikes[0]), text(strikes[strikes.len() - 1]));
            let filter = [
                ("expiration_date_gte", first.as_str()),
                ("expiration_date_lte", last.as_str()),
                ("strike_price_gte", &low),
                ("strike_price_lte", &high),
            ];
            let quoted = self.quotes(ticker, &filter)?;
            let session = session_of(&quoted);
            let total = |strike: &i64| {
                let volume = |side| {
                    let own = quoted.iter().filter(|q| q.strike == *strike && q.side == side);
                    own.map(|q| q.volume_in(session.as_deref())).sum::<f64>()
                };
                let interest = |side| {
                    let own =
                        within.iter().filter_map(|d| contracts.expiries.get(*d)?.of(side).get(strike).copied()?);
                    own.sum::<f64>()
                };
                object! {
                    "strike" => dollars(*strike), "callVolume" => volume(Side::Call), "putVolume" => volume(Side::Put),
                    "callInterest" => interest(Side::Call), "putInterest" => interest(Side::Put),
                }
            };
            let point = |expiry: &&String| {
                let same: Vec<&Quoted> = quoted.iter().filter(|q| q.expiry == **expiry).collect();
                let mut out = object! { "expiry" => expiry.as_str(), "iv" => at_the_money(&same, price)? };
                if same.iter().any(|q| q.is_computed) {
                    out.set("computed", true);
                }
                Some(out)
            };
            Ok(object! {
                "points" => within.iter().filter_map(point).collect::<Vec<Json>>(),
                "strikes" => strikes.iter().map(total).collect::<Vec<Json>>(), "session" => session.clone(),
                "openInterestDay" => interest_day.clone(),
            })
        })
    }
}
