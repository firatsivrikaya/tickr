//! The S&P 500 by sector. No free list of it exists, but funds tell the SEC what they hold.

use crate::alpaca::Alpaca;
use crate::companies::Companies;
use crate::file::JsonFile;
use crate::funds::{Funds, Holding, company_key};
use crate::market::is_share;
use crate::stock_facts::Asset;
use crate::stock_time::previous_close;
use crate::web::{Reply, ok, refuse, wrong_method};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tickr_base::date::{DAY, Date, SECOND, Time};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::cache::Cache;
use tickr_feed::lock;
use tickr_feed::time::{apart, now};
use tickr_net::server::{Asked, HttpError};
use tickr_shared::spans::{SPANS, since};

/// The funds report each quarter, two months after it.
const MEMBERS_KEPT: Time = 7 * DAY;
const REPORTS_AT_ONCE: usize = 3;
/// Eleven funds hold it between them, one for each of its sectors, and another holds all of it by weight.
const SECTORS: [(&str, &str); 11] = [
    ("XLK", "Technology"),
    ("XLF", "Financials"),
    ("XLV", "Health care"),
    ("XLY", "Consumer discretionary"),
    ("XLC", "Communication services"),
    ("XLI", "Industrials"),
    ("XLP", "Consumer staples"),
    ("XLE", "Energy"),
    ("XLU", "Utilities"),
    ("XLB", "Materials"),
    ("XLRE", "Real estate"),
];
const WHOLE: &str = "VOO";

#[derive(Clone, Debug, PartialEq)]
struct Member {
    ticker: String,
    exchange: String,
    name: String,
    sector: String,
    /// What the fund held of it on the day of its report.
    value: f64,
}

struct Members {
    at: Time,
    as_of: String,
    all: Vec<Member>,
}

/// Where one of some words begins in a name, whole and whatever its case.
fn place_of(name: &str, words: &[&str]) -> Option<usize> {
    let upper = name.to_ascii_uppercase();
    let is_apart = |c: Option<char>| c.is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_');
    let place = |word: &&str| {
        upper
            .match_indices(*word)
            .map(|(at, _)| at)
            .find(|at| is_apart(upper[..*at].chars().next_back()) && is_apart(upper[at + word.len()..].chars().next()))
    };
    words.iter().filter_map(place).min()
}

/// Where a name says `Class A`, and which it is.
fn class_place(name: &str) -> Option<(usize, char)> {
    let upper = name.to_ascii_uppercase();
    upper.match_indices("CLASS ").map(|(at, _)| at).find_map(|at| {
        let mut rest = upper[at + 6..].chars();
        let letter = rest.next().filter(char::is_ascii_uppercase)?;
        let is_whole = rest.next().is_none_or(|c| !c.is_ascii_alphanumeric());
        let begins = upper[..at].chars().next_back().is_none_or(|c| !c.is_ascii_alphanumeric());
        (is_whole && begins).then_some((at, letter))
    })
}

fn class_of(name: &str) -> Option<char> {
    let ending = || {
        let mut from_end = name.chars().rev();
        let letter = from_end.next().filter(char::is_ascii_uppercase)?;
        matches!(from_end.next(), Some('-' | ' ')).then_some(letter)
    };
    class_place(name).map(|c| c.1).or_else(ending)
}

/// A stock's name without what kind of stock it is.
fn stock_name(name: &str) -> &str {
    const KINDS: [&str; 6] =
        ["COMMON STOCK", "COMMON SHARE", "COMMON SHARES", "ORDINARY SHARE", "ORDINARY SHARES", "CAPITAL STOCK"];
    let at = [place_of(name, &KINDS), class_place(name).map(|c| c.0)].into_iter().flatten().min();
    at.map_or(name, |at| name[..at].trim_end())
}

/// "D.R. Horton Inc." and "DR Horton Inc" are one company.
fn name_key(name: &str) -> String {
    const LONG: &str = "PUBLIC LIMITED COMPANY";
    let name = name.replace('.', "");
    let name = match place_of(&name, &[LONG]) {
        Some(at) => format!("{}{}", &name[..at], &name[at + LONG.len()..]),
        None => name,
    };
    company_key(&name).replace(' ', "")
}

/// The reports name companies, not tickers. The SEC knows them by their legal names and Alpaca some by newer ones.
fn matched(
    sectors: &[(&str, Vec<Holding>)],
    whole: &[Holding],
    assets: &[Asset],
    legal: &[(String, String)],
) -> Vec<Member> {
    let shares: Vec<&Asset> = assets.iter().filter(|a| is_share(&a.ticker)).collect();
    let by_ticker: HashMap<&str, &Asset> = shares.iter().map(|a| (a.ticker.as_str(), *a)).collect();
    let mut by_name: HashMap<String, Vec<&Asset>> = HashMap::new();
    let lawful = legal.iter().filter_map(|(ticker, name)| Some((name.as_str(), *by_ticker.get(ticker.as_str())?)));
    for (name, asset) in lawful.chain(shares.iter().map(|a| (stock_name(&a.name), *a))) {
        let known = by_name.entry(name_key(name)).or_default();
        if !known.iter().any(|a| a.ticker == asset.ticker) {
            known.push(asset);
        }
    }
    let held: HashMap<&str, &Holding> =
        whole.iter().filter(|h| h.is_stock && !h.isin.is_empty()).map(|h| (h.isin.as_str(), h)).collect();
    let mut out: Vec<Member> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for (sector, holdings) in sectors {
        for h in holdings.iter().filter(|h| h.is_stock) {
            let Some(own) = held.get(h.isin.as_str()) else { continue };
            let Some(found) = by_name.get(&name_key(&h.name)) else { continue };
            let letter = class_of(&own.title).filter(|_| found.len() > 1);
            let of_class = letter.and_then(|letter| found.iter().find(|a| class_of(&a.name) == Some(letter)));
            let asset = of_class.unwrap_or(&found[0]);
            if seen.insert(&asset.ticker) {
                out.push(Member {
                    ticker: asset.ticker.clone(),
                    exchange: asset.exchange.clone(),
                    name: stock_name(&asset.name).to_string(),
                    sector: (*sector).to_string(),
                    value: own.value,
                });
            }
        }
    }
    out
}

impl Member {
    fn read(v: &Json) -> Option<Member> {
        let word = |key: &str| v.get(key).text().map(str::to_string);
        Some(Member {
            ticker: word("s")?,
            exchange: word("x")?,
            name: word("n")?,
            sector: word("sector")?,
            value: v.get("value").number()?,
        })
    }

    fn json(&self) -> Json {
        object! {
            "s" => self.ticker.as_str(), "x" => self.exchange.as_str(), "n" => self.name.as_str(),
            "sector" => self.sector.as_str(), "value" => self.value,
        }
    }
}

impl Members {
    fn read(v: &Json) -> Option<Members> {
        let all: Vec<Member> = v.get("all").list().iter().filter_map(Member::read).collect();
        let as_of = v.get("asOf").text()?.to_string();
        (!all.is_empty()).then_some(Members { at: v.get("at").number()? as Time, as_of, all })
    }

    fn json(&self) -> Json {
        let all: Vec<Json> = self.all.iter().map(Member::json).collect();
        object! { "at" => self.at, "asOf" => self.as_of.as_str(), "all" => all }
    }
}

pub struct Sp500 {
    funds: Arc<Funds>,
    companies: Arc<Companies>,
    file: JsonFile,
    members: Mutex<Option<Arc<Members>>>,
    /// Held by whoever loads them.
    loading: Mutex<()>,
    answers: Cache<Json, HttpError>,
}

impl Sp500 {
    pub fn new(data: &Path, funds: Arc<Funds>, companies: Arc<Companies>) -> Arc<Sp500> {
        let file = JsonFile::new(data, "sp500.json");
        let members = file.read().as_ref().and_then(Members::read).map(Arc::new);
        let (members, loading) = (Mutex::new(members), Mutex::default());
        Arc::new(Sp500 { funds, companies, file, members, loading, answers: Cache::new(10) })
    }

    fn known(&self) -> Option<(Arc<Members>, bool)> {
        lock(&self.members).as_ref().map(|m| (m.clone(), now() - m.at < MEMBERS_KEPT))
    }

    /// Those of a while ago will do while newer ones load.
    fn members(self: &Arc<Sp500>, alpaca: &Arc<Alpaca>) -> Result<Arc<Members>, HttpError> {
        match self.known() {
            Some((members, true)) => Ok(members),
            Some((members, false)) => {
                let (own, alpaca) = (self.clone(), alpaca.clone());
                apart(move || drop(own.load(&alpaca)));
                Ok(members)
            }
            None => self.load(alpaca),
        }
    }

    fn load(&self, alpaca: &Alpaca) -> Result<Arc<Members>, HttpError> {
        let _loading = lock(&self.loading);
        if let Some((members, true)) = self.known() {
            return Ok(members);
        }
        let (assets, legal) = (alpaca.assets()?, self.companies.legal_names()?);
        let tickers: Vec<&str> = std::iter::once(WHOLE).chain(SECTORS.map(|s| s.0)).collect();
        let mut reports = Vec::new();
        for some in tickers.chunks(REPORTS_AT_ONCE) {
            let load = |ticker: &str| {
                let missing = || HttpError::new(502, format!("The SEC has no report of {ticker} right now."));
                self.funds.report(ticker)?.ok_or_else(missing)
            };
            reports.extend(tickr_feed::together(some.iter().map(|t| move || load(t)).collect()));
        }
        let mut reports = reports.into_iter().collect::<Result<Vec<_>, HttpError>>()?.into_iter().map(|r| r.1);
        let whole = reports.next().ok_or_else(|| HttpError::new(502, "The SEC has no report right now."))?;
        let sectors: Vec<(&str, Vec<Holding>)> =
            SECTORS.iter().zip(reports).map(|(s, report)| (s.1, report.holdings)).collect();
        let all = matched(&sectors, &whole.holdings, &assets, &legal);
        let members = Arc::new(Members { at: now(), as_of: whole.as_of, all });
        self.file.write(&members.json());
        *lock(&self.members) = Some(members.clone());
        Ok(members)
    }

    fn rows(self: &Arc<Sp500>, alpaca: &Arc<Alpaca>, span: &str) -> Result<Json, HttpError> {
        let members = self.members(alpaca)?;
        let tickers: Vec<&str> = members.all.iter().map(|m| m.ticker.as_str()).collect();
        let from = SPANS.iter().position(|s| *s == span).map(|k| since(Date::of(now()))[k]);
        let reported = Date::parse(&members.as_of).unwrap_or_else(|| Date::of(now()));
        let (snapshots, then, before) = std::thread::scope(|s| {
            let then = s.spawn(|| alpaca.closes_on(&tickers, reported));
            let before = from.map(|day| {
                s.spawn({
                    let tickers = &tickers;
                    move || alpaca.closes_on(tickers, day)
                })
            });
            let snapshots = alpaca.market_snapshots(&tickers);
            let failed = || refuse(500, "Something went wrong");
            let before = before.map(|t| t.join().unwrap_or_else(|_| failed()));
            (snapshots, then.join().unwrap_or_else(|_| failed()), before)
        });
        let (snapshots, then, before) = (snapshots?, then?, before.transpose()?);
        let mut as_of = 0;
        let mut row = |m: &Member| {
            let snap = snapshots.get(&m.ticker)?;
            let price = snap.trade.map(|t| t.price).or(snap.day.map(|d| d.bar.close)).filter(|p| *p != 0.0)?;
            let traded = snap.trade.map(|t| t.time).or(snap.day.map(|d| d.bar.time))?;
            as_of = as_of.max(traded);
            let base = match &before {
                Some(before) => before.get(&m.ticker).copied(),
                None => Some(previous_close(snap, traded)),
            };
            let base = base.filter(|b| *b != 0.0 && !b.is_nan());
            let size = m.value * (price / then.get(&m.ticker).copied().unwrap_or(price));
            Some(object! {
                "s" => m.ticker.as_str(), "x" => m.exchange.as_str(), "n" => m.name.as_str(),
                "sector" => m.sector.as_str(), "size" => size, "p" => price,
                "ch" => base.map(|base| (price / base - 1.0) * 100.0),
            })
        };
        let rows: Vec<Json> = members.all.iter().filter_map(&mut row).collect();
        let delay = if alpaca.config.is_sip { 0.0 } else { 15.0 };
        Ok(object! { "asOf" => as_of, "delayedMinutes" => delay, "rows" => rows })
    }

    pub fn answer(self: &Arc<Sp500>, alpaca: Option<&Arc<Alpaca>>, asked: &Asked) -> Reply {
        if asked.method != "GET" {
            return wrong_method();
        }
        let span = asked.query.get("span").unwrap_or("1D");
        if span != "1D" && !SPANS.contains(&span) {
            return refuse(400, "Unknown span");
        }
        let Some(alpaca) = alpaca else {
            return refuse(503, "US stocks are not connected. Add your Alpaca keys in tickr.");
        };
        ok(self.answers.get(span, 30 * SECOND, || self.rows(alpaca, span))?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn held(name: &str, isin: &str, value: f64, title: &str) -> Holding {
        Holding { name: name.into(), title: title.into(), isin: isin.into(), value, balance: 1.0, is_stock: true }
    }

    fn asset(ticker: &str, name: &str) -> Asset {
        Asset { ticker: ticker.into(), name: name.into(), exchange: "NYSE".into() }
    }

    #[test]
    fn tickers_are_found_by_name_and_share_classes_told_apart() {
        let assets = [
            asset("GOOG", "Alphabet Inc. Class C Capital Stock"),
            asset("GOOGL", "Alphabet Inc. Class A Common Stock"),
            asset("DHI", "D.R. Horton Inc."),
            asset("GE", "GE Aerospace"),
            asset("CRH", "CRH Public Limited Company"),
            asset("GEW.WS", "General Electric Warrants"),
        ];
        let sectors = [
            ("Communication", vec![held("Alphabet Inc", "A", 1.0, ""), held("Alphabet Inc", "C", 1.0, "")]),
            (
                "Industrials",
                vec![
                    held("General Electric Co", "G", 1.0, ""),
                    held("CRH PLC", "R", 1.0, ""),
                    held("Bought Up Inc", "B", 1.0, ""),
                ],
            ),
            ("Consumer", vec![held("DR Horton Inc", "D", 1.0, "")]),
        ];
        let whole = [
            held("Alphabet Inc", "C", 40.0, "ALPHABET INC-C"),
            held("Alphabet Inc", "A", 50.0, "ALPHABET INC-A"),
            held("General Electric Co", "G", 8.0, "GENERAL ELECTRIC"),
            held("CRH PLC", "R", 2.0, "CRH PLC"),
            held("Bought Up Inc", "B", 1.0, "BOUGHT UP"),
            held("DR Horton Inc", "D", 3.0, "DR HORTON"),
        ];
        let legal = [("GE".to_string(), "GENERAL ELECTRIC CO".to_string())];
        let found = matched(&sectors, &whole, &assets, &legal);
        let told: Vec<(&str, f64)> = found.iter().map(|m| (m.ticker.as_str(), m.value)).collect();
        assert_eq!(told, [("GOOGL", 50.0), ("GOOG", 40.0), ("GE", 8.0), ("CRH", 2.0), ("DHI", 3.0)]);
        assert_eq!(found[0].name, "Alphabet Inc.");
    }

    #[test]
    fn a_class_is_read_however_it_is_written() {
        let names = ["FOX CORP - A", "NEWS CORP-CL B", "BROWN-FORMAN -B", "Meta Platforms, Inc. Class A Common Stock"];
        assert_eq!(names.map(class_of), [Some('A'), Some('B'), Some('B'), Some('A')]);
        assert_eq!(["BROWN & BROWN", "Classic Co", "Visa Inc"].map(class_of), [None; 3]);
    }
}
