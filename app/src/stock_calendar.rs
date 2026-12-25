//! When stocks go without their dividend and when companies reported, of those watched and held.

use crate::act::act;
use crate::app::{App, Dialog};
use crate::store::STOCK_CALENDAR;
use crate::watch::dollars;
use crate::widgets::{View, button, dialog, note, select, title};
use std::cmp::Ordering;
use std::collections::HashMap;
use tickr_base::date::{DAY, Date, Time, weekday};
use tickr_base::json::Json;
use tickr_base::number::{fixed, grouped, rounded};
use tickr_base::object;
use tickr_base::session::new_york_time;
use tickr_client::company::{day_text, new_york_date};
use tickr_client::markets::Markets;
use tickr_feed::time::now;
use tickr_feed::{Feed, Following};
use tickr_market::phase::Ticker;
use tickr_market::symbol::ticker_of;
use tickr_ui::{column, row, scroll, text};

const PAST_DAYS: i64 = 92;
const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ABOUT_EARNINGS: &str =
    "Earnings are listed once reported, from SEC filings: no official source gives upcoming dates for free.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Both,
    Dividends,
    Earnings,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Source {
    All,
    Holdings,
    List(String),
}

/// By symbol, as the server tells them.
type Told = HashMap<String, Json>;

pub struct StockCalendar {
    source: Source,
    kind: Kind,
    dividends: Told,
    earnings: Told,
    prices: HashMap<String, f64>,
    /// How many of the two answers are still to come.
    waiting: usize,
    problems: Vec<&'static str>,
    _following: Following,
}

#[derive(Debug, PartialEq)]
struct Event {
    symbol: String,
    day: Date,
    is_dividend: bool,
    words: String,
}

fn read_told(v: &Json) -> Told {
    v.entries().iter().cloned().collect()
}

fn told_json(all: &Told, symbols: &[String]) -> Json {
    Json::Object(symbols.iter().filter_map(|s| Some((s.clone(), all.get(s)?.clone()))).collect())
}

fn per_share(v: f64) -> String {
    let text = rounded(v.abs(), 4);
    let digits = text.split_once('.').map_or(0, |(_, d)| d.trim_end_matches('0').len()).max(2);
    format!("{}${}", if v < 0.0 { "−" } else { "" }, grouped(&fixed(v.abs(), digits)))
}

/// What a year of its usual dividends is of the price, in percent.
fn dividend_yield(all: &Json, price: f64, now: Time) -> Option<f64> {
    let (from, to) = (new_york_date(now - 365 * DAY), new_york_date(now));
    let paid = |d: &Json| {
        let day = Date::parse(d.get("d").text()?)?;
        let is_usual = d.get("special").bool() != Some(true) && day > from && day <= to;
        d.get("a").number().filter(|_| is_usual)
    };
    let paid: f64 = all.list().iter().filter_map(paid).sum();
    (paid > 0.0 && price > 0.0).then(|| paid / price * 100.0)
}

fn dividend_event(symbol: &str, d: &Json, all: &Json, price: Option<f64>, now: Time) -> Option<Event> {
    let day = Date::parse(d.get("d").text()?)?;
    let special = if d.get("special").bool() == Some(true) { ", special" } else { "" };
    let mut parts = vec![format!("{} per share{special}", per_share(d.get("a").number()?))];
    if let Some(pay) = d.get("pay").text().and_then(Date::parse) {
        let verb = if pay > new_york_date(now) { "pays" } else { "paid" };
        parts.push(format!("{verb} {}", day_text(pay)));
    }
    let yields = price.and_then(|price| dividend_yield(all, price, now));
    parts.extend(yields.map(|v| format!("yields {}%", fixed(v, 2))));
    Some(Event { symbol: symbol.to_string(), day, is_dividend: true, words: parts.join(" · ") })
}

fn earnings_event(symbol: &str, e: &Json) -> Option<Event> {
    let t = e.get("t").number()? as Time;
    let day = new_york_date(t);
    let at = |time: &str| new_york_time(&crate::calendar::date_words(day), time).unwrap_or(t);
    let when = if t < at("09:30") {
        "before the open"
    } else if t < at("16:00") {
        "during the session"
    } else {
        "after the close"
    };
    let verb = if e.get("early").bool() == Some(true) { "Early figures" } else { "Reported" };
    let mut parts = vec![format!("{verb} {when}")];
    let quarter = e.get("quarter");
    parts.extend(quarter.get("eps").number().map(|v| format!("EPS {}", per_share(v))));
    parts.extend(quarter.get("revenue").number().map(|v| format!("revenue {}", dollars(v))));
    Some(Event { symbol: symbol.to_string(), day, is_dividend: false, words: parts.join(" · ") })
}

/// What is ahead, soonest first, then what has been, latest first.
fn in_order(events: Vec<Event>, now: Time) -> Vec<Event> {
    let (today, first) = (new_york_date(now), new_york_date(now - PAST_DAYS * DAY));
    let mut kept: Vec<Event> = events.into_iter().filter(|e| e.day >= first).collect();
    kept.sort_by(|a, b| {
        let (is_past, other) = (a.day < today, b.day < today);
        let days = match (is_past, other) {
            (true, true) => b.day.cmp(&a.day),
            (false, false) => a.day.cmp(&b.day),
            (own, _) => {
                if own {
                    Ordering::Greater
                } else {
                    Ordering::Less
                }
            }
        };
        days.then_with(|| ticker_of(&a.symbol).cmp(&ticker_of(&b.symbol)))
    });
    kept
}

fn days_away(day: Date, today: Date) -> String {
    match day.days() - today.days() {
        0 => "today".to_string(),
        1 => "tomorrow".to_string(),
        -1 => "yesterday".to_string(),
        n if n > 0 => format!("in {n} days"),
        n => format!("{} days ago", -n),
    }
}

impl App {
    fn calendar_symbols(&self, source: &Source) -> Vec<String> {
        let held = || self.books.ledger.holdings.iter().map(|h| h.symbol.clone());
        let lists = &self.settings.watchlists;
        let from: Vec<String> = match source {
            Source::All => held().chain(lists.iter().flat_map(|l| l.symbols.iter().cloned())).collect(),
            Source::Holdings => held().collect(),
            Source::List(id) => lists.iter().filter(|l| l.id == *id).flat_map(|l| l.symbols.clone()).collect(),
        };
        let mut out: Vec<String> = Vec::new();
        for symbol in from {
            if Markets::is_stock(&symbol) && !out.contains(&symbol) {
                out.push(symbol);
            }
        }
        out
    }

    pub fn open_stock_calendar(&mut self) {
        let symbols = self.calendar_symbols(&Source::All);
        let unpriced: Vec<String> = symbols.iter().filter(|s| self.ticker(s).is_none()).cloned().collect();
        let heard = self.mail.gather(|app, all: Vec<Ticker>| {
            app.with(|own: &mut StockCalendar, _| {
                own.prices.extend(all.into_iter().map(|t| (t.symbol, t.price)));
            });
        });
        let is_whole = unpriced.is_empty();
        let following =
            if is_whole { Following::none() } else { self.markets.tickers(&unpriced, std::sync::Arc::new(heard)) };
        let saved = self.store.read(STOCK_CALENDAR);
        self.open(StockCalendar {
            source: Source::All,
            kind: Kind::Both,
            dividends: read_told(saved.get("dividends")),
            earnings: read_told(saved.get("earnings")),
            prices: HashMap::new(),
            waiting: if symbols.is_empty() { 0 } else { 2 },
            problems: Vec::new(),
            _following: following,
        });
        if symbols.is_empty() {
            return;
        }
        let (markets, mail, asked) = (self.markets.clone(), self.mail.clone(), symbols.clone());
        self.mail.ask(
            move || {
                markets.dividends(&asked, |found| {
                    mail.post(move |app| {
                        app.with(|own: &mut StockCalendar, _| own.dividends.extend(found));
                    });
                })
            },
            |app, whole| {
                app.calendar_answered(match whole {
                    None => Some("Dividends need US stocks connected."),
                    Some(true) => None,
                    Some(false) => Some("Some dividends couldn’t be loaded."),
                });
            },
        );
        let (markets, mail) = (self.markets.clone(), self.mail.clone());
        self.mail.ask(
            move || {
                markets.earnings(&symbols, |found| {
                    mail.post(move |app| {
                        app.with(|own: &mut StockCalendar, _| own.earnings.extend(found));
                    });
                })
            },
            |app, whole| app.calendar_answered((!whole).then_some("Some earnings couldn’t be loaded.")),
        );
    }

    fn calendar_answered(&mut self, problem: Option<&'static str>) {
        let symbols = self.calendar_symbols(&Source::All);
        self.with(|own: &mut StockCalendar, app| {
            own.waiting = own.waiting.saturating_sub(1);
            own.problems.extend(problem);
            let (dividends, earnings) = (told_json(&own.dividends, &symbols), told_json(&own.earnings, &symbols));
            app.store.write(STOCK_CALENDAR, &object! { "dividends" => dividends, "earnings" => earnings });
            app.save_soon();
        });
    }
}

impl StockCalendar {
    fn events(&self, app: &App, symbols: &[String], now: Time) -> Vec<Event> {
        let mut out = Vec::new();
        for symbol in symbols {
            let price = app.ticker(symbol).map(|t| t.price).or_else(|| self.prices.get(symbol).copied());
            if let Some(all) = self.dividends.get(symbol).filter(|_| self.kind != Kind::Earnings) {
                out.extend(all.list().iter().filter_map(|d| dividend_event(symbol, d, all, price, now)));
            }
            if let Some(all) = self.earnings.get(symbol).filter(|_| self.kind != Kind::Dividends) {
                out.extend(all.list().iter().filter_map(|e| earnings_event(symbol, e)));
            }
        }
        in_order(out, now)
    }
}

impl Dialog for StockCalendar {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let symbols = app.calendar_symbols(&self.source);
        let time = now();
        let today = new_york_date(time);
        let events = self.events(app, &symbols, time);
        let mut sources =
            vec![(Source::All, "Watchlists and holdings".to_string()), (Source::Holdings, "Holdings".to_string())];
        sources.extend(app.settings.watchlists.iter().map(|l| (Source::List(l.id.clone()), l.name.clone())));
        let source = select(p, "calendar:source", sources, &self.source, |app, source| {
            app.with(|own: &mut StockCalendar, _| own.source = source);
        });
        let kinds =
            [(Kind::Both, "Earnings and dividends"), (Kind::Dividends, "Dividends"), (Kind::Earnings, "Earnings")];
        let kinds = kinds.map(|(kind, name)| (kind, name.to_string())).to_vec();
        let kind = select(p, "calendar:kind", kinds, &self.kind, |app, kind| {
            app.with(|own: &mut StockCalendar, _| own.kind = kind);
        });
        let small = |view: View| view.height(28.0).size(12.0);
        let mut rows = column().figures();
        let mut day = None;
        for e in &events {
            if day != Some(e.day) {
                day = Some(e.day);
                let name = format!("{}, {}", WEEKDAYS[weekday(e.day.days()) as usize], day_text(e.day));
                let own = row().height(28.0).gap(6.0).pad_xy(16.0, 0.0).back(p.panel).size(12.0);
                let away = text(days_away(e.day, today)).color(p.muted);
                rows = rows.child(own.child(text(name).bold()).child(away));
            }
            let symbol = e.symbol.clone();
            let own = row().gap(8.0).pad_xy(16.0, 6.0).hover_back(p.hover);
            let what = if e.is_dividend { "Ex-dividend" } else { "Earnings" };
            rows = rows.child(
                own.child(text(ticker_of(&e.symbol).to_string()).bold().width(70.0))
                    .child(text(what).color(p.muted).width(76.0))
                    .child(text(e.words.clone()).flows().grow().shrink())
                    .press(act(move |app| {
                        app.close_dialog();
                        app.select_symbol(&symbol);
                    })),
            );
        }
        let mut said: Vec<&str> = Vec::new();
        if symbols.is_empty() {
            said.push("No US stocks here.");
        } else if events.is_empty() && self.waiting == 0 {
            said.push("Nothing in the last three months or ahead.");
        }
        if self.waiting > 0 {
            said.push("Loading…");
        }
        said.extend(&self.problems);
        if self.kind != Kind::Dividends {
            said.push(ABOUT_EARNINGS);
        }
        let list = (!events.is_empty()).then(|| {
            scroll("calendar:list", rows)
                .most_height((app.size.1 * 0.88 - 200.0).clamp(120.0, 560.0))
                .line_above(p.border)
        });
        let close = button(p, "Close", act(App::close_dialog)).ring(p.border);
        dialog(p, (app.size.0 - 32.0).min(640.0))
            .child(row().pads(14.0, 16.0, 8.0, 16.0).child(title("Earnings and dividends")))
            .child(row().gap(6.0).pads(0.0, 16.0, 8.0, 16.0).child(small(source)).child(small(kind)))
            .maybe(list)
            .child(column().pad_xy(16.0, 8.0).line_above(p.border).child(note(p, said.join(" "))))
            .child(row().pads(0.0, 16.0, 12.0, 16.0).child(row().grow()).child(close))
    }

    fn top(&self) -> Option<f64> {
        Some(48.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn time(text: &str) -> Time {
        tickr_base::zone::parse_date(text).expect("a moment")
    }

    fn read(text: &str) -> Json {
        Json::parse(text).expect("JSON")
    }

    #[test]
    fn what_is_ahead_comes_first_then_what_was_latest_first() {
        let now = time("2026-12-15T15:00:00Z");
        let event = |symbol: &str, day: &str| Event {
            symbol: symbol.to_string(),
            day: Date::parse(day).expect("a day"),
            is_dividend: true,
            words: String::new(),
        };
        let all = vec![
            event("NYSE:KO", "2026-08-01"),
            event("NYSE:KO", "2026-12-01"),
            event("NYSE:KO", "2027-03-12"),
            event("NASDAQ:AAPL", "2026-12-15"),
            event("NASDAQ:AAPL", "2026-10-29"),
        ];
        let found: Vec<String> =
            in_order(all, now).iter().map(|e| format!("{} {}", e.symbol, crate::calendar::date_words(e.day))).collect();
        assert_eq!(
            found,
            ["NASDAQ:AAPL 2026-12-15", "NYSE:KO 2027-03-12", "NYSE:KO 2026-12-01", "NASDAQ:AAPL 2026-10-29"]
        );
    }

    #[test]
    fn a_report_is_on_its_day_in_new_york() {
        let at = |t: &str| {
            let e = object! { "t" => time(t) as f64 };
            let found = earnings_event("NASDAQ:AAPL", &e).expect("a report");
            (found.day.day, found.words)
        };
        assert_eq!(at("2026-12-01T12:00:00Z"), (1, "Reported before the open".to_string()));
        assert_eq!(at("2026-12-01T15:00:00Z"), (1, "Reported during the session".to_string()));
        assert_eq!(at("2026-12-02T01:00:00Z"), (1, "Reported after the close".to_string()));
    }

    #[test]
    fn a_yield_counts_a_year_of_usual_dividends() {
        let all = read(
            r#"[{"d":"2025-12-01","a":9},{"d":"2026-03-01","a":1},{"d":"2026-06-01","a":5,"special":true},{"d":"2026-09-01","a":1},{"d":"2027-03-01","a":1}]"#,
        );
        let now = time("2026-12-15T15:00:00Z");
        assert_eq!(dividend_yield(&all, 50.0, now), Some(4.0));
        assert_eq!((dividend_yield(&read("[]"), 50.0, now), dividend_yield(&all, f64::NAN, now)), (None, None));
        assert_eq!(
            (per_share(0.27), per_share(-0.1234), per_share(1.5)),
            ("$0.27".into(), "−$0.1234".into(), "$1.50".into())
        );
    }
}
