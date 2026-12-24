//! What a strategy's trades come to beyond its own figures: by side, by month and by how much they returned.

use tickr_base::date::Time;
use tickr_study::report::Trade;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SideStats {
    pub trades: usize,
    pub wins: usize,
    pub losses: usize,
    pub win_rate: f64,
    pub net_profit: f64,
    pub gross_profit: f64,
    pub gross_loss: f64,
    pub profit_factor: f64,
    pub average_trade: f64,
    pub average_win: f64,
    pub average_loss: f64,
    pub largest_win: f64,
    pub largest_loss: f64,
    pub average_bars: f64,
    pub average_bars_won: f64,
    pub average_bars_lost: f64,
    pub commission: f64,
}

fn mean(all: impl Iterator<Item = f64>) -> f64 {
    let (total, count) = all.fold((0.0, 0), |(total, count), v| (total + v, count + 1));
    if count > 0 { total / f64::from(count) } else { f64::NAN }
}

pub fn side_stats(trades: &[&Trade]) -> SideStats {
    let bars = |t: &&&Trade| t.exit.as_ref().map_or(0, |e| e.bar - t.entry_bar) as f64;
    let wins = || trades.iter().filter(|t| t.profit() > 0.0);
    let losses = || trades.iter().filter(|t| t.profit() < 0.0);
    let gross_profit: f64 = wins().map(|t| t.profit()).sum();
    let gross_loss = -losses().map(|t| t.profit()).sum::<f64>();
    let share = |part: f64, whole: f64| if whole > 0.0 { part / whole } else { f64::NAN };
    let factor = if gross_loss == 0.0 && gross_profit > 0.0 { f64::INFINITY } else { share(gross_profit, gross_loss) };
    SideStats {
        trades: trades.len(),
        wins: wins().count(),
        losses: losses().count(),
        win_rate: 100.0 * share(wins().count() as f64, trades.len() as f64),
        net_profit: trades.iter().map(|t| t.profit()).sum(),
        gross_profit,
        gross_loss: gross_loss + 0.0,
        profit_factor: factor,
        average_trade: mean(trades.iter().map(|t| t.profit())),
        average_win: mean(wins().map(|t| t.profit())),
        average_loss: mean(losses().map(|t| -t.profit())),
        largest_win: wins().map(|t| t.profit()).fold(f64::NAN, f64::max),
        largest_loss: losses().map(|t| t.profit()).fold(f64::NAN, f64::min),
        average_bars: mean(trades.iter().map(|t| bars(&t))),
        average_bars_won: mean(wins().map(|t| bars(&t))),
        average_bars_lost: mean(losses().map(|t| bars(&t))),
        commission: trades.iter().map(|t| t.commission).sum(),
    }
}

/// What the equity made in each month, in percent, by the month's number since year nothing.
pub fn monthly(equity: &[(Time, f64)], initial: f64, month_of: impl Fn(Time) -> i64) -> Vec<(i64, f64)> {
    let mut out: Vec<(i64, f64)> = Vec::new();
    let (mut start, mut last) = (initial, initial);
    for (t, v) in equity {
        let month = month_of(*t);
        if out.last().is_none_or(|m| m.0 != month) {
            start = last;
            out.push((month, f64::NAN));
        }
        if let Some(own) = out.last_mut().filter(|_| start > 0.0) {
            own.1 = (v / start - 1.0) * 100.0;
        }
        last = *v;
    }
    out
}

/// The Sharpe and Sortino ratios of monthly returns, less what money without risk pays in a year. Two months at least.
pub fn risk_ratios(months: &[(i64, f64)], risk_free: f64) -> (f64, f64) {
    let all: Vec<f64> = months.iter().map(|m| m.1 / 100.0).filter(|v| v.is_finite()).collect();
    if all.len() < 2 {
        return (f64::NAN, f64::NAN);
    }
    let free = risk_free / 100.0 / 12.0;
    let own = mean(all.iter().copied());
    let excess = own - free;
    let ratio = |d: f64| match d {
        d if d > 0.0 => excess / d,
        _ if excess > 0.0 => f64::INFINITY,
        _ => f64::NAN,
    };
    let spread = mean(all.iter().map(|v| (v - own).powi(2))).sqrt();
    let downside = mean(all.iter().map(|v| (v - free).min(0.0).powi(2))).sqrt();
    (ratio(spread), ratio(downside))
}

/// How far each point is under the highest before it, in percent.
pub fn drawdowns(equity: &[(Time, f64)], initial: f64) -> Vec<f64> {
    let mut peak = initial;
    let under = |(_, v): &(Time, f64)| {
        peak = peak.max(*v);
        if peak > 0.0 { (v / peak - 1.0) * 100.0 } else { 0.0 }
    };
    equity.iter().map(under).collect()
}

/// The lowest and highest of the values that share a pixel, in their order, so that a long line is drawn quickly.
pub fn outline(values: &[f64], slots: usize) -> Vec<(usize, f64)> {
    let step = values.len() as f64 / slots.max(1) as f64;
    if step <= 2.0 {
        return values.iter().copied().enumerate().collect();
    }
    let mut out = Vec::with_capacity(slots * 2);
    for slot in 0..slots {
        let from = (slot as f64 * step) as usize;
        let end = (((slot + 1) as f64 * step) as usize).min(values.len());
        let (mut low, mut high) = (from, from);
        for k in from..end {
            low = if values[k] < values[low] { k } else { low };
            high = if values[k] > values[high] { k } else { high };
        }
        out.extend([low.min(high), low.max(high)].map(|k| (k, values[k])));
    }
    out
}

/// Trades that returned from so many percent of their entry's value up to so many.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bin {
    pub from: f64,
    pub to: f64,
    pub count: usize,
}

pub fn return_of(t: &Trade) -> Option<f64> {
    let value = t.entry_price * t.qty;
    t.exit.as_ref().filter(|_| value > 0.0).map(|e| 100.0 * e.profit / value)
}

pub fn distribution(trades: &[Trade], most: usize) -> Vec<Bin> {
    const STEPS: [f64; 13] = [0.1, 0.2, 0.25, 0.5, 1.0, 2.0, 2.5, 5.0, 10.0, 20.0, 25.0, 50.0, 100.0];
    let all: Vec<f64> = trades.iter().filter_map(return_of).collect();
    if all.is_empty() {
        return Vec::new();
    }
    let (low, high) = (all.iter().copied().fold(0.0, f64::min), all.iter().copied().fold(0.0, f64::max));
    let fits = |s: &f64| (high / s).ceil() - (low / s).floor() <= most as f64;
    let width = STEPS.into_iter().find(fits).unwrap_or_else(|| ((high - low) / most as f64).ceil());
    let first = (low / width).floor();
    let count = ((high / width).ceil() - first).max(1.0) as usize;
    let edge = |k: usize| (first + k as f64) * width;
    let mut bins: Vec<Bin> = (0..count).map(|k| Bin { from: edge(k), to: edge(k + 1), count: 0 }).collect();
    for v in all {
        let k = ((v / width).floor() - first) as usize;
        bins[k.min(count - 1)].count += 1;
    }
    bins
}

#[cfg(test)]
mod tests {
    use super::*;
    use tickr_base::date::Date;
    use tickr_study::report::{Closing, Side};

    fn trade(side: Side, profit: f64, bars: usize, price: f64) -> Trade {
        let closing = Closing { id: "x".into(), comment: "".into(), bar: 10 + bars, time: 1, price, profit };
        Trade {
            entry_id: "e".into(),
            entry_comment: "".into(),
            side,
            qty: 1.0,
            entry_bar: 10,
            entry_time: 0,
            entry_price: price,
            commission: 1.0,
            exit: Some(closing),
        }
    }

    fn is_near(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    #[test]
    fn a_side_adds_up_its_wins_losses_and_times() {
        let all =
            [trade(Side::Long, 30.0, 4, 100.0), trade(Side::Long, -10.0, 2, 100.0), trade(Side::Short, 20.0, 6, 100.0)];
        let s = side_stats(&all.iter().collect::<Vec<_>>());
        assert_eq!(
            (s.trades, s.wins, s.losses, s.net_profit, s.gross_profit, s.gross_loss),
            (3, 2, 1, 40.0, 50.0, 10.0)
        );
        assert_eq!(
            (s.profit_factor, s.average_win, s.average_loss, s.largest_win, s.largest_loss),
            (5.0, 25.0, 10.0, 30.0, -10.0)
        );
        assert_eq!((s.average_bars, s.average_bars_won, s.average_bars_lost, s.commission), (4.0, 5.0, 2.0, 3.0));
        assert!(is_near(s.win_rate, 200.0 / 3.0) && is_near(s.average_trade, 40.0 / 3.0));
        let none = side_stats(&[]);
        assert!(none.trades == 0 && none.win_rate.is_nan() && none.profit_factor.is_nan() && none.largest_win.is_nan());
        assert_eq!(side_stats(&[&all[0]]).profit_factor, f64::INFINITY);
    }

    #[test]
    fn a_month_is_measured_from_where_the_one_before_ended() {
        let at = |day: &str, v: f64| (Date::parse(day).expect("a day").start(), v);
        let all = [
            at("2026-01-05", 1010.0),
            at("2026-01-30", 1100.0),
            at("2026-02-10", 1050.0),
            at("2026-02-27", 990.0),
            at("2026-04-01", 1089.0),
        ];
        let found = monthly(&all, 1000.0, |t| Date::of(t).year * 12 + Date::of(t).month - 1);
        assert_eq!(found.iter().map(|m| m.0 - 2026 * 12).collect::<Vec<_>>(), [0, 1, 3]);
        assert!(found.iter().zip([10.0, -10.0, 10.0]).all(|(m, v)| is_near(m.1, v)));
    }

    #[test]
    fn ratios_need_two_months() {
        let months = [(0, 10.0), (1, -10.0), (2, 10.0)];
        let (sharpe, sortino) = risk_ratios(&months, 12.0);
        let excess = 0.1 / 3.0 - 0.01;
        let spread = (((0.2_f64 / 3.0).powi(2) * 2.0 + (0.4_f64 / 3.0).powi(2)) / 3.0).sqrt();
        assert!(is_near(sharpe, excess / spread) && is_near(sortino, excess / (0.11_f64.powi(2) / 3.0).sqrt()));
        assert!(risk_ratios(&months[..1], 2.0).0.is_nan());
        let falls = drawdowns(&[(0, 900.0), (1, 1200.0), (2, 900.0), (3, 1300.0)], 1000.0);
        assert!(falls.iter().zip([-10.0, 0.0, -25.0, 0.0]).all(|(a, b)| is_near(*a, b)));
    }

    #[test]
    fn returns_are_binned_with_an_edge_at_nothing() {
        let of = |profit: f64, price: f64| trade(Side::Long, profit, 1, price);
        let bins = distribution(&[of(3.0, 100.0), of(1.0, 100.0), of(-2.0, 100.0), of(1.5, 50.0)], 6);
        let found: Vec<_> = bins.iter().map(|b| (b.from, b.to, b.count)).collect();
        assert_eq!(found, [(-2.0, -1.0, 1), (-1.0, 0.0, 0), (0.0, 1.0, 0), (1.0, 2.0, 1), (2.0, 3.0, 2)]);
        let bins = distribution(&[of(3.0, 100.0), of(-2.0, 100.0)], 20);
        assert_eq!((bins.len(), bins[0]), (20, Bin { from: -2.0, to: -1.75, count: 1 }));
        assert!(distribution(&[], 20).is_empty());
        let values: Vec<f64> = (0..1000).map(|k| f64::from(k % 7)).collect();
        let shown = outline(&values, 100);
        assert!(shown.len() == 200 && shown.windows(2).all(|w| w[0].0 <= w[1].0));
    }
}
