//! Options and shares put together, and what they come to.

use crate::black_scholes::{YEAR, cumulative, greeks, implied, price};
use tickr_base::date::Time;
use tickr_base::json::Json;
use tickr_base::object;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Call,
    Put,
    Stock,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Call => "call",
            Kind::Put => "put",
            Kind::Stock => "stock",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Leg {
    pub kind: Kind,
    /// Contracts, or shares of the stock. Below zero is sold.
    pub qty: i64,
    /// Empty for the stock.
    pub expiry: String,
    pub strike: f64,
    /// What was paid. None follows the middle of the quote.
    pub price: Option<f64>,
}

/// A leg with all that values it.
#[derive(Clone, Debug, PartialEq)]
pub struct Priced {
    pub kind: Kind,
    pub qty: i64,
    pub strike: f64,
    pub price: f64,
    pub iv: f64,
    /// When it expires. Never, for the stock.
    pub ends: Time,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Summary {
    /// What it costs to open. Below zero is what one is paid.
    pub cost: f64,
    /// None where it has no limit.
    pub most: Option<f64>,
    pub least: Option<f64>,
    pub breakevens: Vec<f64>,
    pub chance: f64,
    pub delta: f64,
    pub gamma: f64,
    pub theta: f64,
    pub vega: f64,
}

const SHARES: f64 = 100.0;
const STEPS: usize = 400;
pub const MOST_LEGS: usize = 8;
pub const MOST_QTY: i64 = 10_000;

/// How long an option that expires at a moment has left at another, as volatilities count it.
pub type Left<'a> = &'a dyn Fn(Time, Time) -> Time;

impl Priced {
    fn shares(&self) -> f64 {
        self.qty as f64 * if self.kind == Kind::Stock { 1.0 } else { SHARES }
    }

    fn worth(&self, spot: f64, left: Time) -> f64 {
        let is_call = self.kind == Kind::Call;
        match self.kind {
            Kind::Stock => spot,
            _ if left <= 0 || spot <= 0.0 => (if is_call { spot - self.strike } else { self.strike - spot }).max(0.0),
            _ => price(is_call, spot, self.strike, left as f64 / YEAR, self.iv),
        }
    }
}

/// The volatility that makes an option worth its quote now, so that a strategy starts from no profit and no loss.
pub fn volatility(
    is_call: bool,
    worth: Option<f64>,
    iv: Option<f64>,
    spot: f64,
    strike: f64,
    left: Time,
) -> Option<f64> {
    worth.and_then(|worth| implied(is_call, spot, strike, left, worth)).map(|g| g.iv).or(iv)
}

pub fn profit(legs: &[Priced], spot: f64, at: Time, left: Left) -> f64 {
    let of = |l: &Priced| {
        let time = if l.kind == Kind::Stock { 0 } else { left(l.ends, at) };
        l.shares() * (l.worth(spot, time) - l.price)
    };
    legs.iter().map(of).sum()
}

/// When the first option expires, which is as far as it can be followed without another trade.
pub fn first_end(legs: &[Priced]) -> Time {
    legs.iter().filter(|l| l.kind != Kind::Stock).map(|l| l.ends).min().unwrap_or(Time::MAX)
}

/// The profit at prices from one to another.
pub fn curve(legs: &[Priced], (low, high): (f64, f64), at: Time, left: Left, steps: Option<usize>) -> Vec<(f64, f64)> {
    let steps = steps.unwrap_or(STEPS);
    let mut prices: Vec<f64> = (0..=steps).map(|i| low + (high - low) * i as f64 / steps as f64).collect();
    let options = legs.iter().filter(|l| l.kind != Kind::Stock);
    prices.extend(options.map(|l| l.strike).filter(|k| *k > low && *k < high));
    prices.sort_by(f64::total_cmp);
    prices.dedup();
    prices.into_iter().map(|p| (p, profit(legs, p, at, left))).collect()
}

fn sign(v: f64) -> i8 {
    i8::from(v > 0.0) - i8::from(v < 0.0)
}

fn crossings(points: &[(f64, f64)], profit: impl Fn(f64) -> f64) -> Vec<f64> {
    let changes = points.windows(2).filter(|w| sign(w[0].1) != sign(w[1].1) && w[0].1 != 0.0);
    let find = |w: &[(f64, f64)]| {
        let (mut low, mut high) = (w[0].0, w[1].0);
        for _ in 0..50 {
            let half = (low + high) / 2.0;
            if sign(profit(half)) == sign(w[0].1) {
                low = half;
            } else {
                high = half;
            }
        }
        (low + high) / 2.0
    };
    changes.map(find).collect()
}

/// How likely a price is to end below another, if it moves as much as the volatility says and drifts nowhere.
fn chance_below(price: f64, spot: f64, iv: f64, left: Time) -> f64 {
    let spread = iv * (left as f64 / YEAR).sqrt();
    if price <= 0.0 {
        0.0
    } else if spread > 0.0 {
        cumulative((price / spot).ln() / spread + spread / 2.0)
    } else {
        f64::from(u8::from(price > spot))
    }
}

fn cents(v: f64) -> f64 {
    tickr_base::number::round(v * 100.0) / 100.0
}

/// What legs come to when the first of them expires. None without an option.
pub fn summary(legs: &[Priced], spot: f64, now: Time, left: Left) -> Option<Summary> {
    let options = || legs.iter().filter(|l| l.kind != Kind::Stock);
    let nearest = options().reduce(|a, b| if (b.strike - spot).abs() < (a.strike - spot).abs() { b } else { a })?;
    let end = first_end(legs);
    let at_end = |price: f64| profit(legs, price, end, left);
    let top = legs.iter().map(|l| l.strike).fold(spot, f64::max) * 3.0;
    let points = curve(legs, (0.0, top), end, left, Some(STEPS * 5));
    // Past every strike a call moves with the stock and a put is worth nothing.
    let slope: f64 = legs.iter().filter(|l| l.kind != Kind::Put).map(Priced::shares).sum();
    let most = points.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max);
    let least = points.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
    let breakevens = crossings(&points, at_end);
    let time = left(end, now);
    let below = |price: f64| chance_below(price, spot, nearest.iv, time);
    let mut chance = 0.0;
    let mut low = 0.0_f64;
    for high in breakevens.iter().copied().map(Some).chain([None]) {
        let between = high.map_or_else(|| (low * 1.01).max(top), |high| (low + high) / 2.0);
        if at_end(between) > 0.0 {
            chance += high.map_or(1.0, below) - below(low);
        }
        low = high.unwrap_or(low);
    }
    let mut out = Summary {
        cost: legs.iter().map(|l| l.shares() * l.price).sum(),
        most: (slope <= 0.0).then(|| cents(most)),
        least: (slope >= 0.0).then(|| cents(least)),
        breakevens,
        chance,
        delta: 0.0,
        gamma: 0.0,
        theta: 0.0,
        vega: 0.0,
    };
    for l in legs {
        if l.kind == Kind::Stock {
            out.delta += l.qty as f64;
            continue;
        }
        let time = left(l.ends, now);
        if time > 0 {
            let own = greeks(l.kind == Kind::Call, spot, l.strike, time as f64 / YEAR, l.iv);
            out.delta += own.delta * l.shares();
            out.gamma += own.gamma * l.shares();
            out.theta += own.theta * l.shares();
            out.vega += own.vega * l.shares();
        }
    }
    Some(out)
}

/// A kind, whether it is sold, and how far its strike is from the price, in moves of the size the options expect.
type Part = (Kind, bool, f64);

pub struct Preset {
    pub id: &'static str,
    pub name: &'static str,
    pub view: &'static str,
    parts: &'static [Part],
}

const fn preset(id: &'static str, name: &'static str, view: &'static str, parts: &'static [Part]) -> Preset {
    Preset { id, name, view, parts }
}

const SHARES_HELD: Part = (Kind::Stock, false, 0.0);

pub const PRESETS: [Preset; 14] = [
    preset("long-call", "Long call", "Price rises", &[(Kind::Call, false, 0.0)]),
    preset("long-put", "Long put", "Price falls", &[(Kind::Put, false, 0.0)]),
    preset("covered-call", "Covered call", "Earn on shares you hold", &[SHARES_HELD, (Kind::Call, true, 0.7)]),
    preset("protective-put", "Protective put", "Insure shares you hold", &[SHARES_HELD, (Kind::Put, false, -0.7)]),
    preset(
        "collar",
        "Collar",
        "Cheap insurance, capped gain",
        &[SHARES_HELD, (Kind::Put, false, -0.7), (Kind::Call, true, 0.7)],
    ),
    preset("cash-put", "Short put", "Get paid to buy lower", &[(Kind::Put, true, -0.7)]),
    preset(
        "bull-call",
        "Bull call spread",
        "Price rises a little",
        &[(Kind::Call, false, 0.0), (Kind::Call, true, 1.0)],
    ),
    preset("bear-put", "Bear put spread", "Price falls a little", &[(Kind::Put, false, 0.0), (Kind::Put, true, -1.0)]),
    preset("bull-put", "Bull put spread", "Price doesn’t fall", &[(Kind::Put, true, -0.5), (Kind::Put, false, -1.3)]),
    preset("bear-call", "Bear call spread", "Price doesn’t rise", &[(Kind::Call, true, 0.5), (Kind::Call, false, 1.3)]),
    preset("straddle", "Straddle", "A big move either way", &[(Kind::Put, false, 0.0), (Kind::Call, false, 0.0)]),
    preset("strangle", "Strangle", "A bigger move, for less", &[(Kind::Put, false, -0.7), (Kind::Call, false, 0.7)]),
    preset(
        "iron-condor",
        "Iron condor",
        "Price stays in a range",
        &[(Kind::Put, false, -1.5), (Kind::Put, true, -0.8), (Kind::Call, true, 0.8), (Kind::Call, false, 1.5)],
    ),
    preset(
        "iron-butterfly",
        "Iron butterfly",
        "Price stays put",
        &[(Kind::Put, false, -1.0), (Kind::Put, true, 0.0), (Kind::Call, true, 0.0), (Kind::Call, false, 1.0)],
    ),
];

/// Which of them is nearest to a price, the first of two that are as near.
pub fn nearest_to(strikes: &[f64], price: f64) -> usize {
    let nearer =
        |best: usize, k: usize| if (strikes[k] - price).abs() < (strikes[best] - price).abs() { k } else { best };
    (0..strikes.len()).fold(0, nearer)
}

/// Its legs at the strikes nearest to where it wants them, each at least one strike from the last.
pub fn preset_legs(own: &Preset, strikes: &[f64], expiry: &str, spot: f64, swing: f64) -> Vec<Leg> {
    if strikes.is_empty() {
        return Vec::new();
    }
    let middle = nearest_to(strikes, spot) as i64;
    let mut places: Vec<f64> = own.parts.iter().filter(|p| p.0 != Kind::Stock).map(|p| p.2).collect();
    places.sort_by(|a, b| a.abs().total_cmp(&b.abs()));
    let mut at: Vec<(f64, i64)> = Vec::new();
    for away in places {
        if at.iter().any(|(own, _)| *own == away) {
            continue;
        }
        let inner = at.iter().filter(|(own, _)| own * away > 0.0).map(|(_, k)| *k);
        let wanted = nearest_to(strikes, spot + away * swing) as i64;
        let k = if away > 0.0 {
            wanted.max(inner.fold(middle, i64::max) + 1)
        } else if away < 0.0 {
            wanted.min(inner.fold(middle, i64::min) - 1)
        } else {
            middle
        };
        at.push((away, k.clamp(0, strikes.len() as i64 - 1)));
    }
    let leg = |(kind, is_sold, away): &Part| {
        if *kind == Kind::Stock {
            return Leg { kind: *kind, qty: SHARES as i64, expiry: String::new(), strike: 0.0, price: None };
        }
        let k = at.iter().find(|(own, _)| own == away).map_or(0, |(_, k)| *k as usize);
        let qty = if *is_sold { -1 } else { 1 };
        Leg { kind: *kind, qty, expiry: expiry.to_string(), strike: strikes[k], price: None }
    };
    own.parts.iter().map(leg).collect()
}

impl Leg {
    pub fn read(v: &Json) -> Option<Leg> {
        let kind = [Kind::Call, Kind::Put, Kind::Stock].into_iter().find(|k| v.get("kind").text() == Some(k.name()))?;
        let qty = v.get("qty").number().filter(|n| n.fract() == 0.0 && *n != 0.0 && n.abs() <= MOST_QTY as f64)?;
        let price = v.get("price");
        let price = if price.is_null() { None } else { Some(price.number().filter(|p| *p >= 0.0)?) };
        let (expiry, strike) = (v.get("expiry").text().unwrap_or(""), v.get("strike").number().unwrap_or(0.0));
        let is_day = |t: &str| {
            t.len() == 10
                && t.bytes().enumerate().all(|(k, b)| if k == 4 || k == 7 { b == b'-' } else { b.is_ascii_digit() })
        };
        (kind == Kind::Stock || strike > 0.0 && is_day(expiry)).then(|| Leg {
            kind,
            qty: qty as i64,
            expiry: expiry.to_string(),
            strike,
            price,
        })
    }

    pub fn json(&self) -> Json {
        object! {
            "kind" => self.kind.name(), "qty" => self.qty as f64, "expiry" => self.expiry.as_str(),
            "strike" => self.strike, "price" => self.price,
        }
    }
}

pub fn read_legs(v: &Json) -> Vec<Leg> {
    v.list().iter().filter_map(Leg::read).take(MOST_LEGS).collect()
}
