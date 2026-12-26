use crate::paper::Side;
use crate::read::{list, number, object, optional, text};
use std::collections::HashSet;
use tickr_base::json::Json;

pub const MOST_NOTE: usize = 2000;
pub const MOST_TAGS: usize = 10;
pub const MOST_TAG: usize = 30;

/// How long a text is as browsers count it.
fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

/// As much of a text from its start as may be kept.
pub fn cut(text: &str, most: usize) -> String {
    let mut units = 0;
    let fits = |c: &char| {
        units += c.len_utf16();
        units <= most
    };
    text.chars().take_while(fits).collect()
}

fn tag(v: &Json) -> Option<String> {
    text(v).filter(|t| !t.is_empty() && length(t) <= MOST_TAG)
}

#[derive(Clone, Debug, PartialEq)]
pub struct Trade {
    pub id: String,
    pub symbol: String,
    pub side: Side,
    pub qty: f64,
    pub price: f64,
    pub time: i64,
    pub fee: Option<f64>,
    /// None for one kept before there were several portfolios, which is told apart from the main one's empty name.
    pub portfolio: Option<String>,
    /// What the person wrote about it. None where it isn't known whether anything was, as for the portfolio.
    pub note: Option<String>,
    pub tags: Option<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Portfolio {
    pub id: String,
    pub name: String,
}

/// Every trade, as the server keeps it for all devices.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct TradeCopy {
    pub store: String,
    pub version: u64,
    pub trades: Vec<Trade>,
    pub portfolios: Option<Vec<Portfolio>>,
    /// Trades deleted for good, so that a device that hasn't heard can't bring one back.
    pub removed: Vec<String>,
    /// The backup last restored, so that it isn't restored twice.
    pub restored: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Replacement {
    pub id: String,
    pub trades: Vec<Trade>,
    pub portfolios: Option<Vec<Portfolio>>,
}

/// What one device changed.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct TradeChange {
    pub set: Vec<Trade>,
    pub remove: Vec<String>,
    pub replace: Option<Replacement>,
    pub set_portfolios: Vec<Portfolio>,
    pub remove_portfolios: Vec<String>,
}

impl Trade {
    pub fn read(v: &Json) -> Option<Trade> {
        let positive = |key: &str| number(v.get(key)).filter(|n| *n > 0.0);
        Some(Trade {
            id: text(v.get("id"))?,
            symbol: text(v.get("symbol"))?,
            side: Side::read(v.get("side"))?,
            qty: positive("qty")?,
            price: number(v.get("price")).filter(|n| *n >= 0.0)?,
            time: positive("time")? as i64,
            fee: optional(v, "fee", |v| number(v).filter(|n| *n >= 0.0))?,
            portfolio: text(v.get("portfolio")),
            note: text(v.get("note")).filter(|n| length(n) <= MOST_NOTE),
            tags: list(v.get("tags"), tag).filter(|all| all.len() <= MOST_TAGS),
        })
    }

    pub fn json(&self) -> Json {
        object(vec![
            ("id", Some(self.id.as_str().into())),
            ("symbol", Some(self.symbol.as_str().into())),
            ("side", Some(self.side.text().into())),
            ("qty", Some(self.qty.into())),
            ("price", Some(self.price.into())),
            ("time", Some(self.time.into())),
            ("fee", self.fee.map(Json::from)),
            ("portfolio", self.portfolio.clone().map(Json::from)),
            ("note", self.note.clone().map(Json::from)),
            ("tags", self.tags.clone().map(Json::from)),
        ])
    }

    /// A device with an older version sends trades without what it doesn't know.
    pub fn keeping_known(self, held: Option<&Trade>) -> Trade {
        let Some(held) = held else { return self };
        let portfolio = self.portfolio.or_else(|| held.portfolio.clone());
        let (note, tags) = (self.note.or_else(|| held.note.clone()), self.tags.or_else(|| held.tags.clone()));
        Trade { portfolio, note, tags, ..self }
    }
}

impl Portfolio {
    pub fn read(v: &Json) -> Option<Portfolio> {
        Some(Portfolio { id: text(v.get("id"))?, name: text(v.get("name")).filter(|n| !n.is_empty())? })
    }

    pub fn json(&self) -> Json {
        object(vec![("id", Some(self.id.as_str().into())), ("name", Some(self.name.as_str().into()))])
    }
}

impl TradeChange {
    pub fn read(v: &Json) -> Option<TradeChange> {
        let portfolios =
            optional(v, "portfolios", |v| Some((list(v.get("set"), Portfolio::read)?, list(v.get("remove"), text)?)))?;
        let (set_portfolios, remove_portfolios) = portfolios.unwrap_or_default();
        Some(TradeChange {
            set: list(v.get("set"), Trade::read)?,
            remove: list(v.get("remove"), text)?,
            replace: optional(v, "replace", |v| {
                Some(Replacement {
                    id: text(v.get("id"))?,
                    trades: list(v.get("trades"), Trade::read)?,
                    portfolios: optional(v, "portfolios", |v| list(v, Portfolio::read))?,
                })
            })?,
            set_portfolios,
            remove_portfolios,
        })
    }
}

/// Puts one in the place of the one with its id, or at the end.
fn put<T>(all: &mut Vec<T>, one: T, id: impl Fn(&T) -> &str) {
    match all.iter().position(|x| id(x) == id(&one)) {
        Some(at) => all[at] = one,
        None => all.push(one),
    }
}

impl TradeCopy {
    pub fn read(v: &Json) -> Option<TradeCopy> {
        Some(TradeCopy {
            store: text(v.get("store"))?,
            version: number(v.get("version"))? as u64,
            trades: list(v.get("trades"), Trade::read)?,
            portfolios: optional(v, "portfolios", |v| list(v, Portfolio::read))?,
            removed: optional(v, "removed", |v| list(v, text))?.unwrap_or_default(),
            restored: optional(v, "restored", text)?,
        })
    }

    pub fn json(&self) -> Json {
        let portfolios = self.portfolios.as_ref().map(|all| Json::List(all.iter().map(Portfolio::json).collect()));
        object(vec![
            ("store", Some(self.store.as_str().into())),
            ("version", Some((self.version as f64).into())),
            ("trades", Some(Json::List(self.trades.iter().map(Trade::json).collect()))),
            ("portfolios", portfolios),
            ("removed", Some(self.removed.clone().into())),
            ("restored", self.restored.clone().map(Json::from)),
        ])
    }

    pub fn apply(&mut self, change: TradeChange) {
        let TradeChange { set, remove, replace, set_portfolios, remove_portfolios } = change;
        let restored = replace.as_ref().map(|r| r.id.clone());
        let replace = replace.filter(|r| Some(&r.id) != self.restored.as_ref());
        let replaces = replace.is_some();
        let mut portfolios = self.portfolios.clone();
        if let Some(r) = replace {
            let held = std::mem::take(&mut self.trades);
            let whole = r.portfolios.is_some();
            for t in r.trades {
                let before = held.iter().find(|h| h.id == t.id).filter(|_| !whole);
                put(&mut self.trades, t.keeping_known(before), |t| &t.id);
            }
            self.removed.extend(held.into_iter().map(|t| t.id));
            let kept: HashSet<&String> = self.trades.iter().map(|t| &t.id).collect();
            self.removed.retain(|id| !kept.contains(id));
            portfolios = r.portfolios.or(portfolios);
        }
        self.trades.retain(|t| !remove.contains(&t.id));
        self.removed.extend(remove);
        for t in set {
            if replaces {
                self.removed.retain(|id| *id != t.id);
            }
            if !self.removed.contains(&t.id) {
                let held = self.trades.iter().find(|h| h.id == t.id);
                let t = t.keeping_known(held);
                put(&mut self.trades, t, |t| &t.id);
            }
        }
        let mut seen = HashSet::new();
        self.removed.retain(|id| seen.insert(id.clone()));
        let mut all = portfolios.unwrap_or_default();
        all.retain(|p| !remove_portfolios.contains(&p.id));
        set_portfolios.into_iter().for_each(|p| put(&mut all, p, |p| &p.id));
        if !all.is_empty() || self.portfolios.is_some() {
            self.portfolios = Some(all);
        }
        self.restored = restored.or(self.restored.take());
        self.version += 1;
    }
}
