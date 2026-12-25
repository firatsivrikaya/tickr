//! What a strategy's trades came to.

use std::sync::Arc;
use tickr_base::date::Time;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Long,
    Short,
}

impl Side {
    pub fn sign(self) -> f64 {
        if self == Side::Long { 1.0 } else { -1.0 }
    }

    pub fn other(self) -> Side {
        if self == Side::Long { Side::Short } else { Side::Long }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Closing {
    pub id: Arc<str>,
    pub comment: Arc<str>,
    pub bar: usize,
    pub time: Time,
    pub price: f64,
    pub profit: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Trade {
    pub entry_id: Arc<str>,
    pub entry_comment: Arc<str>,
    pub side: Side,
    pub qty: f64,
    pub entry_bar: usize,
    pub entry_time: Time,
    pub entry_price: f64,
    pub commission: f64,
    /// None while it is open.
    pub exit: Option<Closing>,
}

impl Trade {
    pub fn profit(&self) -> f64 {
        self.exit.as_ref().map_or(0.0, |e| e.profit)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Metrics {
    pub initial_capital: f64,
    pub net_profit: f64,
    pub net_profit_percent: f64,
    pub open_profit: f64,
    pub gross_profit: f64,
    pub gross_loss: f64,
    pub profit_factor: f64,
    pub trades: usize,
    pub wins: usize,
    pub losses: usize,
    pub win_rate: f64,
    pub average_trade: f64,
    pub average_win: f64,
    pub average_loss: f64,
    pub largest_win: f64,
    pub largest_loss: f64,
    pub max_drawdown: f64,
    pub max_drawdown_percent: f64,
    pub commission: f64,
    pub average_bars: f64,
    pub buy_and_hold_percent: f64,
    pub risk_free_rate: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Report {
    pub trades: Vec<Trade>,
    pub open: Vec<Trade>,
    pub equity: Vec<(Time, f64)>,
    pub metrics: Metrics,
    /// From when on smaller bars said in what order prices were met.
    pub magnified_from: Option<Time>,
}
