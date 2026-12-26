//! What was bought and sold in a month or a year, and what it came to.

use std::collections::HashMap;
use tickr_base::date::Time;
use tickr_base::zone::{Zone, format_time};
use tickr_shared::portfolio::Sale;
use tickr_shared::trades::Trade;

#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub trade: Trade,
    pub amount: f64,
    pub sale: Option<Sale>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Statement {
    /// Newest first.
    pub lines: Vec<Line>,
    pub realised: f64,
    pub fees: f64,
    pub net: f64,
}

/// The month a moment is in, such as `2026-03`. Its first four letters are the year.
fn month_of(t: Time, zone: &Zone) -> String {
    format_time(t, "yyyy-MM", zone)
}

/// The years there were trades in, each before its months, newest first.
pub fn periods(trades: &[Trade], zone: &Zone) -> Vec<String> {
    let mut months: Vec<String> = trades.iter().map(|t| month_of(t.time, zone)).collect();
    months.sort_unstable_by(|a, b| b.cmp(a));
    months.dedup();
    let mut out: Vec<String> = Vec::new();
    for month in months {
        if out.last().is_none_or(|last| last[..4] != month[..4]) {
            out.push(month[..4].to_string());
        }
        out.push(month);
    }
    out
}

pub fn statement(trades: &[Trade], sales: &HashMap<String, Sale>, period: &str, zone: &Zone) -> Statement {
    let is_in = |t: &&Trade| month_of(t.time, zone).starts_with(period);
    let line = |t: &Trade| Line { trade: t.clone(), amount: t.qty * t.price, sale: sales.get(&t.id).cloned() };
    let mut lines: Vec<Line> = trades.iter().filter(is_in).map(line).collect();
    lines.sort_by_key(|l| -l.trade.time);
    let realised: f64 = lines.iter().filter_map(|l| l.sale.as_ref()).map(|s| s.gain).sum();
    let fees: f64 = lines.iter().filter_map(|l| l.trade.fee).sum();
    Statement { lines, realised, fees, net: realised - fees }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tickr_base::date::{DAY, Date};
    use tickr_shared::paper::Side;
    use tickr_shared::portfolio::Ledger;

    fn trade(id: &str, side: Side, qty: f64, price: f64, day: (i64, i64, i64), fee: f64) -> Trade {
        let time = Date { year: day.0, month: day.1, day: day.2 }.start() + DAY / 2;
        let fee = Some(fee).filter(|f| *f > 0.0);
        Trade {
            id: id.into(),
            symbol: "NASDAQ:AAA".into(),
            side,
            qty,
            price,
            time,
            fee,
            portfolio: None,
            note: None,
            tags: None,
        }
    }

    #[test]
    fn a_period_counts_its_sales_against_what_was_bought_before() {
        let zone = Zone::named("UTC");
        let all = [
            trade("a", Side::Buy, 10.0, 100.0, (2025, 11, 3), 1.0),
            trade("b", Side::Buy, 10.0, 200.0, (2026, 2, 3), 2.0),
            trade("c", Side::Sell, 15.0, 300.0, (2026, 3, 3), 3.0),
            trade("d", Side::Sell, 5.0, 100.0, (2026, 10, 3), 4.0),
        ];
        let sales = Ledger::of(&all, &zone).sales;
        let of = |period: &str| statement(&all, &sales, period, &zone);
        let march = of("2026-03");
        let sold = march.lines[0].sale.as_ref().map(|s| (s.cost, s.gain));
        assert_eq!((march.lines[0].amount, sold), (4500.0, Some((2000.0, 2500.0))));
        assert_eq!((march.realised, march.fees, march.net), (2500.0, 3.0, 2497.0));
        let year = of("2026");
        assert_eq!(year.lines.iter().map(|l| l.trade.id.as_str()).collect::<Vec<_>>(), ["d", "c", "b"]);
        assert_eq!((year.realised, year.fees, year.net), (2000.0, 9.0, 1991.0));
        assert_eq!((of("2025").realised, of("2025").net), (0.0, -1.0));
        assert_eq!(periods(&all, &zone), ["2026", "2026-10", "2026-03", "2026-02", "2025", "2025-11"]);
    }
}
