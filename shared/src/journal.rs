//! What a person's sales brought, and what they have in common.

use crate::portfolio::{Ledger, Sale};
use crate::trades::{MOST_TAG, MOST_TAGS, Trade, cut};
use std::collections::HashMap;
use tickr_base::number::fixed;
use tickr_base::zone::{Zone, format_time};
use tickr_market::symbol::ticker_of;

/// A sale, with the trades that bought what it sold.
#[derive(Clone, Debug, PartialEq)]
pub struct Exit {
    pub trade: Trade,
    pub sale: Sale,
    pub buys: Vec<Trade>,
    /// After fees.
    pub net: f64,
    pub percent: Option<f64>,
    /// Its own and those of its buys.
    pub tags: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Results {
    pub count: usize,
    pub net: f64,
    pub win_rate: f64,
    pub average: f64,
    pub average_win: f64,
    pub average_loss: f64,
    pub profit_factor: f64,
    pub days_won: f64,
    pub days_lost: f64,
}

fn mean(values: impl Iterator<Item = f64>) -> f64 {
    let (count, sum) = values.fold((0.0, 0.0), |(count, sum), v| (count + 1.0, sum + v));
    if count > 0.0 { sum / count } else { f64::NAN }
}

/// Every sale, newest first. A period is a year or a month such as `2026-03`. `ledger` is of the trades in today's shares.
pub fn exits(trades: &[Trade], ledger: &Ledger, period: Option<&str>, zone: &Zone) -> Vec<Exit> {
    let by_id: HashMap<&str, &Trade> = trades.iter().map(|t| (t.id.as_str(), t)).collect();
    let is_in = |t: &Trade| period.is_none_or(|p| format_time(t.time, "yyyy-MM", zone).starts_with(p));
    let exit = |trade: &Trade| {
        let sale = ledger.sales.get(&trade.id).filter(|s| s.qty > 0.0 && is_in(trade))?.clone();
        let buys: Vec<Trade> = sale.buys.iter().filter_map(|id| by_id.get(id.as_str()).copied().cloned()).collect();
        let mut tags: Vec<String> = Vec::new();
        for tag in buys.iter().chain([trade]).flat_map(|t| t.tags.iter().flatten()) {
            if !tags.contains(tag) {
                tags.push(tag.clone());
            }
        }
        let net = sale.gain - sale.fees;
        let percent = (sale.cost > 0.0).then(|| net / sale.cost * 100.0);
        Some(Exit { trade: trade.clone(), sale, buys, net, percent, tags })
    };
    let mut out: Vec<Exit> = trades.iter().filter_map(exit).collect();
    out.sort_by_key(|e| -e.trade.time);
    out
}

/// The buys something is still held of, newest first.
pub fn open_buys(trades: &[Trade], ledger: &Ledger) -> Vec<Trade> {
    let is_open = |t: &&Trade| ledger.lots_of(&t.symbol).iter().any(|l| l.id == t.id);
    let mut out: Vec<Trade> = trades.iter().filter(is_open).cloned().collect();
    out.sort_by_key(|t| -t.time);
    out
}

pub fn results<'a>(exits: impl IntoIterator<Item = &'a Exit>) -> Results {
    let all: Vec<&Exit> = exits.into_iter().collect();
    let won = || all.iter().filter(|e| e.net > 0.0);
    let lost = || all.iter().filter(|e| e.net < 0.0);
    let (gains, losses) = (won().map(|e| e.net).sum::<f64>(), -lost().map(|e| e.net).sum::<f64>());
    Results {
        count: all.len(),
        net: gains - losses,
        win_rate: if all.is_empty() { f64::NAN } else { won().count() as f64 / all.len() as f64 * 100.0 },
        average: mean(all.iter().map(|e| e.net)),
        average_win: mean(won().map(|e| e.net)),
        average_loss: mean(lost().map(|e| e.net)),
        profit_factor: match (gains, losses) {
            (_, losses) if losses > 0.0 => gains / losses,
            (gains, _) if gains > 0.0 => f64::INFINITY,
            _ => f64::NAN,
        },
        days_won: mean(won().map(|e| e.sale.days)),
        days_lost: mean(lost().map(|e| e.sale.days)),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum By {
    Symbol,
    Tag,
    Weekday,
    Held,
}

/// What trades can be grouped by, the name it is remembered under, and the one it is shown with.
pub const GROUPINGS: [(By, &str, &str); 4] = [
    (By::Symbol, "symbol", "Symbol"),
    (By::Tag, "tag", "Tag"),
    (By::Weekday, "weekday", "Weekday"),
    (By::Held, "held", "Time held"),
];

const WEEKDAYS: [&str; 7] = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const HELD: [(f64, &str); 5] = [
    (0.0, "Same day"),
    (7.0, "Up to a week"),
    (31.0, "Up to a month"),
    (365.0, "Up to a year"),
    (f64::INFINITY, "Longer"),
];

/// Weekdays and times held come in their own order, others with the best result first.
pub fn groups(exits: &[Exit], by: By, zone: &Zone) -> Vec<(String, Results)> {
    let names = |e: &Exit| -> Vec<(usize, String)> {
        match by {
            By::Symbol => vec![(0, ticker_of(&e.trade.symbol).to_string())],
            By::Tag if e.tags.is_empty() => vec![(0, "No tag".to_string())],
            By::Tag => e.tags.iter().map(|t| (0, t.clone())).collect(),
            By::Weekday => {
                let k = (zone.clock(e.trade.time).weekday() + 6).rem_euclid(7) as usize;
                vec![(k, WEEKDAYS[k].to_string())]
            }
            By::Held => {
                let k = HELD.iter().position(|(up_to, _)| e.sale.days <= *up_to).unwrap_or(HELD.len() - 1);
                vec![(k, HELD[k].1.to_string())]
            }
        }
    };
    let mut found: Vec<((usize, String), Vec<&Exit>)> = Vec::new();
    for e in exits {
        for name in names(e) {
            match found.iter_mut().find(|(own, _)| *own == name) {
                Some((_, all)) => all.push(e),
                None => found.push((name, vec![e])),
            }
        }
    }
    let mut out: Vec<(usize, String, Results)> =
        found.into_iter().map(|((k, name), all)| (k, name, results(all))).collect();
    out.sort_by(|a, b| a.0.cmp(&b.0).then(b.2.net.total_cmp(&a.2.net)));
    out.into_iter().map(|(_, name, own)| (name, own)).collect()
}

const ENOUGH: usize = 5;

/// What stands out, once there are enough trades to say so.
pub fn lesson(exits: &[Exit]) -> Option<String> {
    let won = exits.iter().filter(|e| e.net > 0.0).count();
    let lost = exits.iter().filter(|e| e.net < 0.0).count();
    if won < ENOUGH || lost < ENOUGH {
        return None;
    }
    let r = results(exits);
    if r.days_lost >= 1.0 && r.days_lost > r.days_won * 1.5 {
        return Some(if r.days_won > 0.0 {
            let times = fixed(r.days_lost / r.days_won, 1);
            format!("You held losing trades {times} times as long as winning ones.")
        } else {
            "You sold winning trades the same day, and held losing ones longer.".to_string()
        });
    }
    let times = -r.average_loss / r.average_win;
    (times > 1.5).then(|| format!("Your average loss is {} times your average win.", fixed(times, 1)))
}

/// Every tag in use, by name.
pub fn tags_of(trades: &[Trade]) -> Vec<String> {
    let mut all: Vec<String> = trades.iter().flat_map(|t| t.tags.iter().flatten().cloned()).collect();
    all.sort_unstable();
    all.dedup();
    all
}

/// Reads tags with commas between. One that is known already keeps the spelling it has.
pub fn read_tags(text: &str, known: &[String]) -> Vec<String> {
    let mut out: Vec<(String, String)> = Vec::new();
    for words in text.split(',') {
        let whole = words.split_whitespace().collect::<Vec<&str>>().join(" ");
        let name = cut(&whole, MOST_TAG).trim().to_string();
        if name.is_empty() {
            continue;
        }
        let plain = name.to_lowercase();
        let name = known.iter().rev().find(|t| t.to_lowercase() == plain).cloned().unwrap_or(name);
        match out.iter_mut().find(|(own, _)| *own == plain) {
            Some((_, held)) => *held = name,
            None => out.push((plain, name)),
        }
    }
    out.into_iter().map(|(_, name)| name).take(MOST_TAGS).collect()
}
