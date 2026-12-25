use tickr_base::date::{Time, weekday};
use tickr_base::session::{Session, new_york_day};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Pre,
    Open,
    Post,
    Closed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MarketState {
    pub phase: Phase,
    pub changes_at: Option<Time>,
    pub next_open: Option<Time>,
    pub holiday: bool,
}

/// Which hours outside the regular ones a price is from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Extended {
    Pre,
    Post,
    Overnight,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Ticker {
    pub symbol: String,
    pub price: f64,
    pub change: f64,
    pub change_percent: f64,
    pub volume: Option<f64>,
    pub regular_close: Option<f64>,
    pub time: Option<Time>,
    pub extended: Option<Extended>,
    pub delayed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ExtendedQuote {
    pub label: &'static str,
    pub price: f64,
    pub change: f64,
    pub change_percent: f64,
    pub delayed: bool,
}

fn is_skipped_weekday(sessions: &[Session], now: Time) -> bool {
    let today = new_york_day(now);
    !matches!(weekday(today), 0 | 6) && !sessions.iter().any(|s| new_york_day(s.close) == today)
}

pub fn market_state(sessions: &[Session], now: Time) -> MarketState {
    let Some(next) = sessions.iter().find(|s| s.post_close > now) else {
        return MarketState { phase: Phase::Closed, changes_at: None, next_open: None, holiday: false };
    };
    let state = |phase: Phase, changes_at: Time, next_open: Option<Time>| MarketState {
        phase,
        changes_at: Some(changes_at),
        next_open,
        holiday: false,
    };
    let following = sessions.iter().find(|s| s.pre_open > next.pre_open).map(|s| s.open);
    if now < next.pre_open {
        let closed = state(Phase::Closed, next.pre_open, Some(next.open));
        MarketState { holiday: is_skipped_weekday(sessions, now), ..closed }
    } else if now < next.open {
        state(Phase::Pre, next.open, Some(next.open))
    } else if now < next.close {
        state(Phase::Open, next.close, following)
    } else {
        state(Phase::Post, next.post_close, following)
    }
}

/// The price outside regular hours, when there is one to show beside the close.
pub fn extended_quote(sessions: &[Session], ticker: &Ticker, now: Time) -> Option<ExtendedQuote> {
    let phase = market_state(sessions, now).phase;
    if phase == Phase::Open {
        return None;
    }
    if ticker.extended == Some(Extended::Overnight) {
        return since_close("Overnight", ticker);
    }
    if phase == Phase::Closed {
        return None;
    }
    let at = ticker.time.unwrap_or(now);
    let session = sessions.iter().find(|s| s.pre_open <= at && at < s.post_close)?;
    if at < session.open {
        let Ticker { price, change, change_percent, delayed, .. } = *ticker;
        return Some(ExtendedQuote { label: "Pre-market", price, change, change_percent, delayed });
    }
    if at < session.close { None } else { since_close("After hours", ticker) }
}

fn since_close(label: &'static str, ticker: &Ticker) -> Option<ExtendedQuote> {
    let close = ticker.regular_close.filter(|close| *close > 0.0)?;
    let change = ticker.price - close;
    let change_percent = (change / close) * 100.0;
    Some(ExtendedQuote { label, price: ticker.price, change, change_percent, delayed: ticker.delayed })
}

/// The price in the title and its change in percent. A pre-market or overnight price already counts towards the next
/// day, so its change isn't the last bar's.
pub fn headline(close: f64, ticker: Option<&Ticker>) -> (f64, f64) {
    match ticker {
        Some(t) if matches!(t.extended, Some(Extended::Pre | Extended::Overnight)) => (t.price, t.change_percent),
        Some(t) if t.price - t.change > 0.0 => (close, (close / (t.price - t.change) - 1.0) * 100.0),
        _ => (close, f64::NAN),
    }
}
