//! Watchlists as text files, the way other charting programs write them.

use crate::act::act;
use crate::app::{App, Dialog};
use crate::prompt::user_folder;
use crate::settings::Watchlist;
use crate::widgets::{View, dialog, foot, note, primary, title};
use std::collections::{HashMap, HashSet};
use tickr_chart::drawing::new_id;
use tickr_client::markets::Markets;
use tickr_client::server::query;
use tickr_feed::sources::Sources;
use tickr_feed::together;
use tickr_market::formula::Formula;
use tickr_market::pine_symbol::pine_symbol;
use tickr_market::symbol::{Market, SPREAD, Symbol, market_of, ticker_of};
use tickr_ui::{column, scroll, text};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Section {
    pub name: Option<String>,
    pub symbols: Vec<String>,
}

pub fn read_sections(text: &str) -> Vec<Section> {
    let mut out = vec![Section::default()];
    for part in text.trim_start_matches('\u{feff}').split([',', ';', '\t', '\r', '\n']) {
        let entry = part.trim();
        if let Some(name) = entry.strip_prefix("###") {
            let name = Some(name.trim().to_string()).filter(|n| !n.is_empty());
            out.push(Section { name, symbols: Vec::new() });
            continue;
        }
        let Some(own) = out.last_mut() else { continue };
        for symbol in entry.to_uppercase().split_whitespace() {
            if !own.symbols.iter().any(|s| s == symbol) {
                own.symbols.push(symbol.to_string());
            }
        }
    }
    out.retain(|s| !s.symbols.is_empty());
    out
}

pub fn write_sections(lists: &[&Watchlist]) -> String {
    let line = |l: &&&Watchlist| {
        let name = l.name.split([',', ';', ' ', '\t', '\n']).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
        let head = (lists.len() > 1).then(|| format!("###{name}"));
        head.into_iter().chain(l.symbols.iter().cloned()).collect::<Vec<String>>().join(",")
    };
    lists.iter().filter(|l| !l.symbols.is_empty()).map(|l| line(&l)).collect::<Vec<String>>().join("\n")
}

/// What became of looking up what a file names.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Resolved {
    pub ids: HashMap<String, String>,
    pub unknown: Vec<String>,
    /// Those that nobody could be asked about.
    pub unchecked: Vec<String>,
}

/// Where symbols are looked up. None when it can't be asked.
pub trait Lookup: Sync {
    /// The exchange of each stock that is listed.
    fn stocks(&self, tickers: &[String]) -> Option<HashMap<String, String>>;
    fn is_coin(&self, pair: &str) -> Option<bool>;
}

fn is_ticker(text: &str) -> bool {
    let first = text.chars().next().is_some_and(|c| c.is_ascii_uppercase());
    first && text.len() <= 10 && text.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || ".-".contains(c))
}

/// The symbols an entry may mean, the likeliest first.
fn readings(entry: &str) -> Vec<String> {
    let bare = entry.strip_prefix(SPREAD).and_then(|rest| rest.strip_prefix(':')).unwrap_or(entry);
    let Some(id) = pine_symbol(bare) else { return Vec::new() };
    if market_of(&id) == Market::Spread || entry.contains(':') {
        let is_wrong = market_of(&id) == Market::Us && !is_ticker(&ticker_of(&id));
        return if is_wrong { Vec::new() } else { vec![id] };
    }
    let mut out = Vec::new();
    if is_ticker(entry) {
        out.push(format!("NASDAQ:{entry}"));
    }
    if market_of(&id) == Market::Index {
        out.push(id);
    }
    if ["USD", "BTC", "ETH", "BNB"].iter().any(|quote| entry.contains(quote)) {
        out.extend(pine_symbol(&format!("BINANCE:{entry}")));
    }
    out
}

/// Whether something is there, isn't, or can't be told.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Found {
    Id(String),
    Not,
    Unknown,
}

pub fn resolve(entries: &[String], lookup: &dyn Lookup) -> Resolved {
    let all: Vec<(&String, Vec<String>)> = entries.iter().map(|e| (e, readings(e))).collect();
    let legs = |id: &String| Formula::of(id).map_or_else(|| vec![id.clone()], |f| f.legs);
    let parts: HashSet<String> = all.iter().flat_map(|(_, ids)| ids).flat_map(legs).collect();
    let of = |market: Market| {
        let own = parts.iter().filter(|id| market_of(id) == market).map(|id| ticker_of(id).to_string());
        own.collect::<HashSet<String>>().into_iter().collect::<Vec<String>>()
    };
    let (tickers, pairs) = (of(Market::Us), of(Market::Crypto));
    let stocks = if tickers.is_empty() { None } else { lookup.stocks(&tickers) };
    let coins: Vec<Option<bool>> = pairs
        .chunks(8)
        .flat_map(|some| together(some.iter().map(|pair| move || lookup.is_coin(pair)).collect()))
        .collect();
    let coins: HashMap<String, Option<bool>> = pairs.into_iter().zip(coins).collect();
    let listed = |id: &String| {
        let Symbol { ticker, market, .. } = Symbol::read(id);
        match market {
            Market::Us => match &stocks {
                None => Found::Unknown,
                Some(all) => all.get(ticker.as_ref()).map_or(Found::Not, |x| Found::Id(format!("{x}:{ticker}"))),
            },
            Market::Crypto => match coins.get(ticker.as_ref()).copied().flatten() {
                None => Found::Unknown,
                Some(true) => Found::Id(id.clone()),
                Some(false) => Found::Not,
            },
            _ => Found::Id(id.clone()),
        }
    };
    let whole = |id: &String| {
        let Some(formula) = Formula::of(id) else { return listed(id) };
        let legs: Vec<Found> = formula.legs.iter().map(listed).collect();
        if legs.contains(&Found::Not) {
            return Found::Not;
        }
        let ids: Option<Vec<String>> =
            legs.into_iter().map(|l| if let Found::Id(id) = l { Some(id) } else { None }).collect();
        ids.map_or(Found::Unknown, |legs| Found::Id(Formula { legs, ..formula }.id()))
    };
    let mut out = Resolved::default();
    for (entry, ids) in &all {
        let answers: Vec<Found> = ids.iter().map(whole).collect();
        let found = answers.iter().find_map(|a| if let Found::Id(id) = a { Some(id.clone()) } else { None });
        let is_named = answers == [Found::Unknown] && entry.contains(':');
        match found.or_else(|| is_named.then(|| ids[0].clone())) {
            Some(id) => _ = out.ids.insert(entry.to_string(), id),
            None if answers.contains(&Found::Unknown) => out.unchecked.push(entry.to_string()),
            None => out.unknown.push(entry.to_string()),
        }
    }
    out
}

impl Lookup for Markets {
    fn stocks(&self, tickers: &[String]) -> Option<HashMap<String, String>> {
        if self.stocks.problem().is_some() {
            return None;
        }
        let mut out = HashMap::new();
        for some in tickers.chunks(500) {
            let found = self.server.json(&format!("/api/us/assets?{}", query(&[("symbols", &some.join(","))]))).ok()?;
            let pair = |a: &tickr_base::json::Json| Some((a.get("s").text()?.into(), a.get("x").text()?.into()));
            out.extend(found.list().iter().filter_map(pair));
        }
        Some(out)
    }

    fn is_coin(&self, pair: &str) -> Option<bool> {
        let found = self.feed(Market::Crypto)?.search(pair).ok()?;
        Some(found.iter().any(|s| s.market == Market::Crypto && s.ticker == pair))
    }
}

/// Tells which symbols of a file were left out.
struct LeftOut {
    title: String,
    why: String,
    symbols: String,
}

impl Dialog for LeftOut {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let words = text(self.symbols.clone()).flows().code().size(12.0);
        let list = column().pad(8.0).round(6.0).ring(p.border).most_height(160.0).child(scroll("left-out", words));
        dialog(p, 420.0)
            .pad(16.0)
            .gap(10.0)
            .child(title(self.title.clone()))
            .child(note(p, self.why.clone()))
            .child(list)
            .child(foot(None, vec![primary(p, "Close", act(App::close_dialog))]))
    }
}

impl App {
    pub fn export_lists(&mut self, id: Option<&str>) {
        let own: Vec<&Watchlist> = self.settings.watchlists.iter().filter(|l| id.is_none_or(|id| l.id == id)).collect();
        let name = match &own[..] {
            [one] => one.name.replace(['\\', '/', ':', '*', '?', '"', '<', '>', '|'], "-").trim().to_string(),
            _ => "Watchlists".to_string(),
        };
        let content = format!("{}\n", write_sections(&own)).into_bytes();
        self.save_file(&format!("{}.txt", if name.is_empty() { "Watchlist" } else { &name }), content);
    }

    pub fn import_lists(&mut self) {
        let folder = user_folder("XDG_DOWNLOAD_DIR", "Downloads");
        self.ask_file("Import watchlists", &["txt", "csv"], folder, |app, path| {
            let (path, markets) = (path.to_path_buf(), app.markets.clone());
            let name = path.file_stem().map_or("Imported".to_string(), |n| n.to_string_lossy().to_string());
            app.mail.ask(
                move || {
                    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
                    let sections = read_sections(&text);
                    let mut entries: Vec<String> = Vec::new();
                    for symbol in sections.iter().flat_map(|s| &s.symbols) {
                        if !entries.contains(symbol) {
                            entries.push(symbol.clone());
                        }
                    }
                    let resolved = resolve(&entries, &*markets);
                    Ok((sections, resolved))
                },
                move |app, found: Result<(Vec<Section>, Resolved), String>| match found {
                    Ok((sections, resolved)) => app.add_lists(&name, sections, &resolved),
                    Err(e) => app.toast("Couldn’t import", &e),
                },
            );
        });
    }

    fn add_lists(&mut self, file: &str, sections: Vec<Section>, resolved: &Resolved) {
        let mut added: Vec<Watchlist> = Vec::new();
        for s in sections {
            let mut symbols: Vec<String> = Vec::new();
            for id in s.symbols.iter().filter_map(|entry| resolved.ids.get(entry)) {
                if !symbols.contains(id) {
                    symbols.push(id.clone());
                }
            }
            if !symbols.is_empty() {
                let name = s.name.unwrap_or_else(|| file.to_string());
                added.push(Watchlist { id: new_id(), name, symbols, is_folded: false });
            }
        }
        let left = resolved.unknown.len() + resolved.unchecked.len();
        if let Some(first) = added.first() {
            self.settings.active_list = first.id.clone();
            let ids: Vec<String> = added.iter().map(|l| l.id.clone()).collect();
            let names: Vec<String> = added.iter().map(|l| format!("{} ({})", l.name, l.symbols.len())).collect();
            self.settings.watchlists.extend(added);
            self.persist();
            self.follow_quotes();
            self.wants.push(crate::app::Want::ScrollTo("watch", f64::MAX));
            self.undo_toast(&format!("Imported {}", names.join(", ")), move |app| {
                let all = &mut app.settings.watchlists;
                all.retain(|l| !ids.contains(&l.id));
                if !all.iter().any(|l| l.id == app.settings.active_list) {
                    app.settings.active_list = all[0].id.clone();
                }
                app.persist();
                app.follow_quotes();
            });
        } else if left == 0 {
            self.toast("Nothing to import", &format!("{file} has no symbols in it."));
        }
        if left == 0 {
            return;
        }
        let mut why = Vec::new();
        if !resolved.unknown.is_empty() {
            why.push("tickr has no symbol by these names.".to_string());
        }
        if !resolved.unchecked.is_empty() {
            let which = if resolved.unchecked.len() == left { "These".into() } else { resolved.unchecked.join(", ") };
            const WHY: &str = "couldn’t be checked: their market can’t be reached, or US stocks aren’t connected.";
            why.push(format!("{which} {WHY}"));
        }
        let title = format!("{left} of {} symbols left out", resolved.ids.len() + left);
        let symbols = [&resolved.unknown[..], &resolved.unchecked[..]].concat().join(", ");
        self.open(LeftOut { title, why: why.join(" "), symbols });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Known(bool);

    impl Lookup for Known {
        fn stocks(&self, tickers: &[String]) -> Option<HashMap<String, String>> {
            const ALL: [(&str, &str); 5] =
                [("AAPL", "NASDAQ"), ("SPY", "ARCA"), ("F", "NYSE"), ("BRK.B", "NYSE"), ("GOLD", "NYSE")];
            let found = ALL.iter().filter(|(t, _)| tickers.iter().any(|own| own == t));
            self.0.then(|| found.map(|(t, x)| (t.to_string(), x.to_string())).collect())
        }

        fn is_coin(&self, pair: &str) -> Option<bool> {
            self.0.then(|| ["BTCUSDT", "ETHUSDT", "ETHUSDT.P", "ETHBTC"].contains(&pair))
        }
    }

    fn looked_up(entries: &[&str], is_online: bool) -> Resolved {
        resolve(&entries.iter().map(|e| e.to_string()).collect::<Vec<String>>(), &Known(is_online))
    }

    fn expect(all: &[(&str, &str)]) {
        let entries: Vec<&str> = all.iter().map(|(e, _)| *e).collect();
        let found = looked_up(&entries, true);
        for (entry, id) in all {
            assert_eq!(found.ids.get(*entry).map(String::as_str), Some(*id), "{entry}");
        }
    }

    #[test]
    fn a_file_is_read_back_as_it_was_written() {
        let read = read_sections(
            "\u{feff}nasdaq:aapl, NYSE:F\r\nSPY MSFT\n###Big coins,BINANCE:BTCUSDT,BINANCE:BTCUSDT,###Empty,",
        );
        let names: Vec<Option<&str>> = read.iter().map(|s| s.name.as_deref()).collect();
        assert_eq!(names, [None, Some("Big coins")]);
        assert_eq!(read[0].symbols, ["NASDAQ:AAPL", "NYSE:F", "SPY", "MSFT"]);
        assert_eq!(read[1].symbols, ["BINANCE:BTCUSDT"]);
        let list = |name: &str, symbols: &[&str]| Watchlist {
            id: String::new(),
            name: name.to_string(),
            symbols: symbols.iter().map(|s| s.to_string()).collect(),
            is_folded: false,
        };
        let (a, b) = (list("Big tech, US", &["NASDAQ:AAPL", "ARCA:SPY"]), list("Coins", &["INDEX:SPX"]));
        assert_eq!(write_sections(&[&a]), "NASDAQ:AAPL,ARCA:SPY");
        let back = read_sections(&write_sections(&[&a, &list("Empty", &[]), &b]));
        assert_eq!(back[0], Section { name: Some("Big tech US".into()), symbols: a.symbols });
        assert_eq!((back.len(), &back[1].symbols), (2, &b.symbols));
    }

    #[test]
    fn entries_are_taken_for_what_they_most_likely_are() {
        expect(&[
            ("AAPL", "NASDAQ:AAPL"),
            ("AMEX:SPY", "ARCA:SPY"),
            ("NASDAQ:F", "NYSE:F"),
            ("NYSE:BRK.B", "NYSE:BRK.B"),
        ]);
        expect(&[
            ("GOLD", "NYSE:GOLD"),
            ("SPX", "INDEX:SPX"),
            ("BTCUSD", "BINANCE:BTCUSDT"),
            ("ETHBTC", "BINANCE:ETHBTC"),
            ("ETHUSDT.P", "BINANCE:ETHUSDT.P"),
        ]);
        expect(&[
            ("INDEX:SPX", "INDEX:SPX"),
            ("SPREAD:NASDAQ:AAPL/ARCA:SPY", "SPREAD:NASDAQ:AAPL/ARCA:SPY"),
            ("COINBASE:ETHUSD", "BINANCE:ETHUSDT"),
        ]);
    }

    #[test]
    fn what_no_market_has_is_told_apart_from_what_cannot_be_asked() {
        let bad = ["ZZZZ", "LSE:VOD", "BINANCE:NOPEUSDT", "SPREAD:NASDAQ:AAPL/NASDAQ:ZZZZ"];
        let found = looked_up(&[&["AAPL"], &bad[..]].concat(), true);
        assert_eq!((found.ids.len(), found.unknown), (1, bad.map(str::to_string).to_vec()));
        let offline = looked_up(&["NASDAQ:AAPL", "BINANCE:BTCUSDT", "SPX", "MSFT", "LSE:VOD"], false);
        assert_eq!(offline.ids.len(), 3);
        assert_eq!((offline.unchecked, offline.unknown), (vec!["MSFT".to_string()], vec!["LSE:VOD".to_string()]));
    }
}
