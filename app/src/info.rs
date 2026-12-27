//! What the symbol is: how it did, a company's figures from its filings, a fund's holdings, and the news.

use crate::act::act;
use crate::app::App;
use crate::books::price_text;
use crate::panels::Tab;
use crate::store::{INFO_VIEW, Store, note_key};
use crate::watch::dollars;
use crate::widgets::{View, button, icons, input, note, pic, tabs};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::color::Color;
use tickr_base::date::{DAY, Date, MINUTE, Time, iso_text};
use tickr_base::interval::{Interval, Unit};
use tickr_base::json::Json;
use tickr_base::number::{fixed, format_price, grouped, number_text, price_precision, rounded};
use tickr_base::zone::{Zone, format_time};
use tickr_client::company::{Story, day_text};
use tickr_feed::time::now;
use tickr_feed::{Ask, Feed};
use tickr_market::symbol::{Market, Symbol, market_of, ticker_of};
use tickr_marks::{Align, Canvas, Font};
use tickr_shared::spans::{SPANS, since};
use tickr_study::kernels::Pair;
use tickr_ui::{Across, Rect, Span, column, drawing, row, scroll, spans, text};

const NOTE: &str = "info:note";
const BENCHMARK: &str = "ARCA:SPY";
const DAYS_LOADED: usize = 370;
const YEAR: usize = 252;
const NEWS_KEEPS: Time = 120_000;
const INSIDERS_KEPT: Time = 30 * MINUTE;
const INSIDERS_AGAIN: Duration = Duration::from_millis(300);

enum Filed {
    Loading,
    Failed(String),
    Company(Arc<Json>),
    Fund(Arc<Json>),
}

enum News {
    Loading,
    Failed(String),
    Stories(Arc<Vec<Story>>),
}

/// What insiders did, and when it was asked. Without a time it is still being read.
enum Insiders {
    Loading,
    Failed(String),
    Known(Option<Time>, Arc<Json>),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Shows {
    #[default]
    Overview,
    News,
    Insiders,
}

const VIEWS: [(Shows, &str, &str); 3] = [
    (Shows::Overview, "Overview", "overview"),
    (Shows::News, "News", "news"),
    (Shows::Insiders, "Insiders", "insiders"),
];

struct Days {
    beta: Option<f64>,
    bars: Vec<Bar>,
}

#[derive(Default)]
pub struct Info {
    shows: Shows,
    is_explained: bool,
    filed: HashMap<String, Filed>,
    news: HashMap<String, (Time, News)>,
    insiders: HashMap<String, Insiders>,
    /// None while they are being loaded.
    days: HashMap<String, Option<Days>>,
}

impl Info {
    pub fn load(store: &Store) -> Info {
        let saved = store.read(INFO_VIEW);
        let shows = VIEWS.iter().find(|v| Some(v.2) == saved.text()).map_or(Shows::Overview, |v| v.0);
        Info { shows, ..Info::default() }
    }
}

/// The last close up to the end of a day.
fn close_on(bars: &[Bar], day: Date) -> Option<f64> {
    let end = day.start() + DAY;
    bars[..bars.partition_point(|b| b.time < end)].last().map(|b| b.close)
}

/// What the usual spans are measured from: the close each began at.
pub fn bases_of(bars: &[Bar], now: Time) -> [Option<f64>; 6] {
    since(Date::of(now)).map(|from| close_on(bars, from).filter(|base| *base != 0.0))
}

/// How far the price moved over the usual spans, as a part of one.
fn spans_of(bars: &[Bar], price: f64, now: Time) -> [(&'static str, Option<f64>); 6] {
    let bases = bases_of(bars, now);
    std::array::from_fn(|k| (SPANS[k], bases[k].map(|base| price / base - 1.0)))
}

/// The lowest and highest price of the last year.
pub fn year_range(bars: &[Bar], price: f64, now: Time) -> (f64, f64) {
    let own = bars.iter().filter(|b| b.time >= now - 365 * DAY);
    own.fold((price, price), |(low, high), b| (low.min(b.low), high.max(b.high)))
}

/// How far a stock moves for each move of an index, over the last year of days both were traded.
fn beta_of(stock: &[Bar], index: &[Bar]) -> Option<f64> {
    let closes: HashMap<Time, f64> = index.iter().map(|b| (b.time, b.close)).collect();
    let moves = |w: &[Bar]| {
        let (a, b) = (closes.get(&w[0].time)?, closes.get(&w[1].time)?);
        Some((w[1].close / w[0].close - 1.0, b / a - 1.0))
    };
    let all: Vec<(f64, f64)> = stock.windows(2).filter_map(moves).collect();
    let count = all.len().min(YEAR);
    if count < YEAR / 2 {
        return None;
    }
    let mut pair = Pair::beta(count);
    let last = all[all.len() - count..].iter().map(|(a, b)| pair.step(*a, *b, true)).last();
    last.filter(|v| v.is_finite())
}

fn ago(t: Time, now: Time) -> String {
    let minutes = ((now - t + 30_000) / 60_000).max(0);
    if minutes < 60 {
        format!("{minutes}m ago")
    } else if minutes < 48 * 60 {
        format!("{}h ago", (minutes + 30) / 60)
    } else {
        format_time(t, "MMM d", &Zone::local())
    }
}

fn shown(v: Option<f64>, words: impl Fn(f64) -> String) -> String {
    v.filter(|v| v.is_finite()).map_or("—".to_string(), words)
}

fn usd(v: Option<f64>) -> String {
    shown(v, dollars)
}

fn share(v: Option<f64>) -> String {
    shown(v, |v| format!("{}%", fixed(v * 100.0, 1)))
}

fn tally(v: Option<f64>) -> String {
    shown(v, |v| match v {
        v if v >= 1e9 => format!("{}B", fixed(v / 1e9, 2)),
        v if v >= 1e6 => format!("{}M", fixed(v / 1e6, 1)),
        v => grouped(&number_text(rounded(v, 3).parse().unwrap_or(v))),
    })
}

fn ratio(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    Some(a? / b.filter(|b| *b != 0.0)?)
}

fn growth(now: Option<f64>, before: Option<f64>) -> Option<f64> {
    Some(now? / before.filter(|b| *b > 0.0)? - 1.0)
}

/// The latest figures and those known a year before them.
fn year_apart(known: &[Json]) -> (Option<&Json>, Option<&Json>) {
    let filed = |k: &Json| k.get("filed").text().and_then(Date::parse).map(Date::days);
    let Some(last) = known.last() else { return (None, None) };
    let cutoff = filed(last).unwrap_or(i64::MIN).saturating_sub(340);
    (Some(last), known.iter().rfind(|k| filed(k).is_some_and(|d| d <= cutoff)))
}

fn day_of(text: &str) -> Option<Time> {
    Date::parse(text).map(Date::start)
}

/// Such as "Dec 14, 2026".
fn date_text(day: &str) -> String {
    let month_day = |d: Date| month_day(&format!("{:02}{:02}", d.month, d.day));
    Date::parse(day).map_or(String::new(), |d| format!("{}, {}", month_day(d), d.year))
}

struct Side {
    value: f64,
    count: usize,
    /// The part of the value arranged ahead of time.
    planned: f64,
}

fn side_since(trades: &[Json], is_buy: bool, since: &str) -> Side {
    let is_its = |t: &&Json| t.get("isBuy").bool() == Some(is_buy) && t.get("date").text().is_some_and(|d| d >= since);
    let worth = |t: &Json| t.get("shares").number().unwrap_or(0.0) * t.get("price").number().unwrap_or(0.0);
    let own = trades.iter().filter(is_its);
    Side {
        value: own.clone().map(worth).sum(),
        count: own.clone().count(),
        planned: own.filter(|t| t.get("isPlanned").bool() == Some(true)).map(worth).sum(),
    }
}

fn quarter_name(end: &str) -> String {
    day_of(end).map_or(String::new(), |t| format_time(t, "MMM ’yy", &UTC))
}

const UTC: Zone = Zone::Fixed(0);

fn month_day(text: &str) -> String {
    let day = text.get(..2).zip(text.get(2..4)).and_then(|(m, d)| day_of(&format!("2001-{m}-{d}")));
    day.map_or("—".to_string(), |t| format_time(t, "MMM d", &UTC))
}

/// A score with what it says, and whether that is good or bad.
struct Score {
    name: &'static str,
    meaning: &'static str,
    value: String,
    verdict: &'static str,
    good: Option<bool>,
}

fn scores_of(s: &Json, cap: Option<f64>) -> [Score; 3] {
    let (rest, liabilities) = (s.get("z").get("rest").number(), s.get("z").get("liabilities").number());
    let z = rest.zip(liabilities).zip(cap).map(|((rest, owed), cap)| rest + 0.6 * cap / owed);
    let known: Vec<bool> = s.get("f").list().iter().filter_map(|t| t.get("pass").bool()).collect();
    let passed = known.iter().filter(|p| **p).count();
    let m = s.get("m").number();
    let part = (!known.is_empty()).then(|| passed as f64 / known.len() as f64);
    let judged =
        |v: Option<f64>, is_good: &dyn Fn(f64) -> bool, is_bad: &dyn Fn(f64) -> bool, words: [&'static str; 3]| match v
        {
            None => ("", None),
            Some(v) if is_good(v) => (words[0], Some(true)),
            Some(v) if is_bad(v) => (words[1], Some(false)),
            Some(_) => (words[2], None),
        };
    let (z_says, z_good) = judged(z, &|v| v > 2.99, &|v| v < 1.81, ["Safe", "Distress", "In between"]);
    let (f_says, f_good) = judged(part, &|v| v >= 8.0 / 9.0, &|v| v <= 2.0 / 9.0, ["Strong", "Weak", "Average"]);
    let (m_says, m_good) = judged(m, &|v| v <= -1.78, &|v| v > -1.78, ["Nothing unusual", "Worth a look", ""]);
    [
        Score {
            name: "Altman Z-Score",
            meaning: "Risk of bankruptcy within two years. Above 2.99 is safe, below 1.81 is distress. Made for manufacturers, so it can be harsh on others.",
            value: shown(z, |v| fixed(v, 1)),
            verdict: z_says,
            good: z_good,
        },
        Score {
            name: "Piotroski F-Score",
            meaning: "Nine tests of whether the business got stronger over the last year. 8 or 9 is strong, 2 or less is weak.",
            value: if known.is_empty() { "—".to_string() } else { format!("{passed} of {}", known.len()) },
            verdict: f_says,
            good: f_good,
        },
        Score {
            name: "Beneish M-Score",
            meaning: "Compares the last two annual reports for patterns seen where earnings were manipulated. Above −1.78 they are there, which fast growth alone can also cause.",
            value: shown(m, |v| fixed(v, 2)),
            verdict: m_says,
            good: m_good,
        },
    ]
}

impl App {
    /// Loads what the panel shows of the symbol on the chart, while it is open.
    pub fn follow_info(&mut self) {
        if !self.is_tab_open(Tab::Info) {
            return;
        }
        let symbol = self.active().settings.symbol.clone();
        if market_of(&symbol) == Market::Us && !self.info.filed.contains_key(&symbol) {
            self.load_filed(symbol.clone());
        }
        if !self.info.days.contains_key(&symbol) {
            self.load_days(symbol.clone());
        }
        match self.info.shows {
            Shows::Overview => {}
            Shows::News => self.load_news(symbol),
            Shows::Insiders if market_of(&symbol) == Market::Us => {
                let is_fresh = match self.info.insiders.get(&symbol) {
                    None | Some(Insiders::Failed(_)) => false,
                    Some(Insiders::Loading | Insiders::Known(None, _)) => true,
                    Some(Insiders::Known(Some(at), _)) => now() - at <= INSIDERS_KEPT,
                };
                if !is_fresh {
                    self.info.insiders.entry(symbol.clone()).or_insert(Insiders::Loading);
                    self.load_insiders(symbol);
                }
            }
            Shows::Insiders => {}
        }
    }

    fn load_filed(&mut self, symbol: String) {
        self.info.filed.insert(symbol.clone(), Filed::Loading);
        let server = self.markets.server.clone();
        let asked = tickr_client::server::query(&[("symbol", &symbol)]);
        let find = move || {
            const AWAY: &str = "Fundamentals need the tickr server, which isn’t reachable.";
            let ask = |path: &str| server.get(&format!("{path}?{asked}")).map_err(|_| AWAY.to_string());
            let company = ask("/api/fundamentals")?;
            let is_company = company.status != 204;
            let answer = if is_company { company } else { ask("/api/funds")? };
            if answer.status == 204 {
                return Err("SEC EDGAR has no company filings or fund holdings for this symbol.".to_string());
            }
            let status = answer.status;
            let found = tickr_client::server::read(Ok(answer)).map_err(|e| e.message)?;
            if found.get("symbol").text().is_none() {
                return Err(format!("The server answered {status}."));
            }
            Ok((is_company, Arc::new(found)))
        };
        self.mail.ask(find, move |app, found: Result<(bool, Arc<Json>), String>| {
            let own = match found {
                Ok((true, all)) => Filed::Company(all),
                Ok((false, all)) => Filed::Fund(all),
                Err(e) => Filed::Failed(e),
            };
            app.info.filed.insert(symbol, own);
        });
    }

    fn load_days(&mut self, symbol: String) {
        self.info.days.insert(symbol.clone(), None);
        let (markets, asked) = (self.markets.clone(), symbol.clone());
        self.mail.ask(
            move || {
                let ask = Ask { batch: true, ..Ask::latest(DAYS_LOADED) };
                let of = |symbol: &str| markets.bars(symbol, Interval::new(1, Unit::Day), &ask).unwrap_or_default();
                let is_stock = market_of(&asked) == Market::Us;
                let (bars, index) = std::thread::scope(|s| {
                    let index = is_stock.then(|| s.spawn(|| of(BENCHMARK)));
                    (of(&asked), index.and_then(|t| t.join().ok()).unwrap_or_default())
                });
                Days { beta: beta_of(&bars, &index), bars }
            },
            |app, found| {
                app.info.days.insert(symbol, Some(found));
            },
        );
    }

    fn load_news(&mut self, symbol: String) {
        let is_fresh = |(at, own): &(Time, News)| matches!(own, News::Loading) || now() - at <= NEWS_KEEPS;
        if self.info.news.get(&symbol).is_some_and(is_fresh) {
            return;
        }
        let own = self.info.news.entry(symbol.clone()).or_insert((0, News::Loading));
        own.0 = now();
        if matches!(own.1, News::Failed(_)) {
            own.1 = News::Loading;
        }
        let (markets, asked) = (self.markets.clone(), symbol.clone());
        self.mail.ask(
            move || markets.news(&asked),
            |app, found| {
                let own = app.info.news.entry(symbol).or_insert((0, News::Loading));
                own.0 = now();
                match found {
                    Ok(all) => own.1 = News::Stories(Arc::new(all)),
                    // Older stories are better than none.
                    Err(e) if !matches!(own.1, News::Stories(_)) => own.1 = News::Failed(e.message),
                    Err(_) => {}
                }
            },
        );
    }

    /// The server tells what it has read so far, so this asks again until that is all.
    fn load_insiders(&mut self, symbol: String) {
        let server = self.markets.server.clone();
        let asked = tickr_client::server::query(&[("symbol", &symbol)]);
        let find = move || {
            const AWAY: &str = "Insider trades need the tickr server, which isn’t reachable.";
            let answer = server.get(&format!("/api/insiders?{asked}")).map_err(|_| AWAY.to_string())?;
            if answer.status == 204 {
                return Err("SEC EDGAR has no company under this symbol.".to_string());
            }
            tickr_client::server::read(Ok(answer)).map_err(|e| e.message)
        };
        self.mail.ask(find, move |app, found: Result<Json, String>| {
            let found = match found {
                Ok(found) => found,
                Err(e) => {
                    app.info.insiders.insert(symbol, Insiders::Failed(e));
                    return;
                }
            };
            let is_whole = found.get("left").number() == Some(0.0) || found.get("failed").bool() == Some(true);
            let is_shown = app.info.shows == Shows::Insiders && app.active().settings.symbol == symbol;
            let is_done = is_whole || !is_shown;
            app.info.insiders.insert(symbol.clone(), Insiders::Known(is_done.then(now), Arc::new(found)));
            if !is_done {
                app.later(INSIDERS_AGAIN, move |app| app.load_insiders(symbol));
            }
        });
    }

    fn heading(&self, words: &'static str) -> View {
        row().pads(8.0, 0.0, 0.0, 0.0).child(text(words).size(12.0).bold().color(self.palette.muted))
    }

    fn signed(&self, v: f64) -> Color {
        if v == 0.0 { self.palette.text } else { self.palette.change(v) }
    }

    fn performance(&self, bars: &[Bar], price: f64) -> View {
        let p = &self.palette;
        let span = |(name, change): (&'static str, Option<f64>)| {
            let words = shown(change, |v| {
                let sign = if v > 0.0 {
                    "+"
                } else if v < 0.0 {
                    "−"
                } else {
                    ""
                };
                format!("{sign}{}%", fixed((v * 100.0).abs(), 1))
            });
            let color = change.map_or(p.text, |v| self.signed(v));
            column().grow().child(text(name).color(p.muted).to_middle()).child(text(words).color(color).to_middle())
        };
        let (low, high) = year_range(bars, price, now());
        let digits = price_precision(price);
        let at = if high > low { (price - low) / (high - low) } else { 0.5 };
        let (track, knob) = (p.border, p.text);
        let bar = drawing(move |c: &mut Canvas, area: Rect, _| {
            let middle = area.y + area.h / 2.0;
            c.fill_with(track);
            c.begin();
            c.round_rect(area.x, middle - 2.0, area.w, 4.0, 2.0);
            c.fill();
            c.fill_with(knob);
            c.begin();
            c.round_rect(area.x + area.w * at - 2.0, middle - 5.0, 4.0, 10.0, 2.0);
            c.fill();
        });
        column()
            .gap(10.0)
            .size(12.0)
            .figures()
            .child(self.heading("Performance"))
            .child(row().gap(4.0).children(spans_of(bars, price, now()).map(span)))
            .child(self.heading("52-week range"))
            .child(
                row()
                    .gap(8.0)
                    .child(text(format_price(low, digits)))
                    .child(bar.height(10.0).grow())
                    .child(text(format_price(high, digits))),
            )
    }

    fn figures_of(&self, all: Vec<(&'static str, String)>) -> View {
        let muted = self.palette.muted;
        let line = |(name, value): (&'static str, String)| {
            row().gap(12.0).child(text(name).color(muted).grow().shrink()).child(text(value))
        };
        column().gap(4.0).figures().children(all.into_iter().map(line))
    }

    fn named(&self, name: &str, kind: String) -> View {
        let kind = text(kind).size(12.0).color(self.palette.muted).flows();
        column().child(text(name.to_string()).bold().flows()).child(kind)
    }

    fn company_view(&self, f: &Json, price: Option<f64>, beta: String) -> View {
        let n = |group: &str, key: &str| f.get(group).get(key).number();
        let t = |key: &str| n("ttm", key);
        let cap = price.zip(f.get("shares").number()).filter(|(_, n)| *n > 0.0).map(|(p, n)| p * n);
        let equity = n("balance", "equity").filter(|v| *v > 0.0);
        let free = t("operatingCashFlow").zip(t("capex")).map(|(a, b)| a - b);
        let (last, before) = year_apart(f.get("known").list());
        let grown =
            |key: &str| growth(last.and_then(|k| k.get(key).number()), before.and_then(|k| k.get(key).number()));
        let multiple = |v: Option<f64>| shown(v, |v| fixed(v, 1));
        let positive = |v: Option<f64>| v.filter(|v| *v > 0.0);
        let yielded = t("dividendPerShare").filter(|v| *v != 0.0);
        let stats = vec![
            ("Market cap", usd(cap)),
            ("P/E (TTM)", multiple(ratio(price, positive(t("eps"))))),
            ("P/S (TTM)", multiple(ratio(cap, positive(t("revenue"))))),
            ("P/B", multiple(ratio(cap, equity))),
            ("EPS (TTM)", shown(t("eps"), |v| format!("${}", fixed(v, 2)))),
            ("Revenue (TTM)", usd(t("revenue"))),
            ("Revenue growth (YoY)", share(grown("revenue"))),
            ("EPS growth (YoY)", share(grown("eps"))),
            ("Net income (TTM)", usd(t("netIncome"))),
            ("Net margin", share(ratio(t("netIncome"), t("revenue")))),
            ("Gross margin", share(ratio(t("grossProfit"), t("revenue")))),
            ("Operating margin", share(ratio(t("operatingIncome"), t("revenue")))),
            ("Return on equity", share(ratio(t("netIncome"), equity))),
            ("Operating cash flow (TTM)", usd(t("operatingCashFlow"))),
            ("Free cash flow (TTM)", usd(free)),
            ("Dividend yield", share(ratio(yielded, price))),
            ("Beta (1Y, vs SPY)", beta),
            ("Shares out", tally(f.get("shares").number())),
            ("Cash", usd(n("balance", "cash"))),
            ("Long-term debt", usd(n("balance", "debt"))),
            ("Debt to equity", shown(ratio(n("balance", "debt"), equity), |v| fixed(v, 2))),
            ("Equity", usd(n("balance", "equity"))),
            ("Fiscal year ends", month_day(f.get("fiscalYearEnd").text().unwrap_or(""))),
        ];
        let word = |v: &Json| v.text().unwrap_or("").to_string();
        let sheet = f.get("balance").get("asOf").text().map_or(String::new(), |d| format!(", balance sheet as of {d}"));
        column()
            .gap(10.0)
            .child(self.named(&word(f.get("name")), word(f.get("industry"))))
            .child(self.figures_of(stats))
            .child(self.scores_view(f.get("scores"), cap))
            .maybe(self.quarters_view(f.get("quarters").list()))
            .maybe(self.years_view(f.get("years").list()))
            .maybe(self.filings_view(f.get("filings").list()))
            .child(note(
                &self.palette,
                format!("From SEC EDGAR filings{sheet}. TTM is the last annual report plus the quarters filed since."),
            ))
    }

    fn fund_view(&self, f: &Json, price: Option<f64>, bars: &[Bar], beta: String) -> View {
        let p = &self.palette;
        let day = f.get("asOf").text().and_then(Date::parse);
        let then = day.and_then(|day| close_on(bars, day));
        let filed = f.get("pe").number();
        let moved = filed.zip(price).zip(then).map(|((pe, price), then)| pe * price / then);
        let as_of = day.map_or(String::new(), day_text);
        let stats = vec![
            ("P/E (TTM)", shown(moved.or(filed), |v| fixed(v, 1))),
            ("P/E covers", format!("{} of the fund", share(f.get("covered").number()))),
            ("Holdings", tally(f.get("count").number())),
            ("Beta (1Y, vs SPY)", beta),
            ("Holdings as of", as_of.clone()),
        ];
        let holding = |h: &Json| {
            let name = text(h.get("name").text().unwrap_or("").to_string()).grow().shrink();
            let weight = shown(h.get("weight").number(), |v| format!("{}%", fixed(v * 100.0, 2)));
            row().gap(8.0).child(name).child(text(weight).color(p.muted))
        };
        let report = f.get("url").text().map(|address| {
            let address = address.to_string();
            let own = text("Open the fund’s N-PORT report").size(12.0).color(p.accent);
            row().child(own.press(act(move |_| tickr_base::system::open(&address))))
        });
        let moved = if moved.is_some() { ", moved with the fund since" } else { "" };
        let words = format!(
            "From the fund’s N-PORT report to SEC as of {as_of}. P/E is its stocks’ price over their last four quarters’ earnings per share, at the report’s prices{moved}; funds and foreign companies filing no US figures are left out."
        );
        column()
            .gap(10.0)
            .child(self.named(f.get("name").text().unwrap_or(""), "Fund".to_string()))
            .child(self.figures_of(stats))
            .child(self.heading("Top holdings"))
            .child(column().gap(2.0).size(12.0).figures().children(f.get("top").list().iter().map(holding)))
            .child(note(p, words))
            .maybe(report)
    }

    fn scores_view(&self, s: &Json, cap: Option<f64>) -> View {
        let p = &self.palette;
        let own = column().gap(6.0).child(self.heading("Financial health"));
        if s.is_null() {
            return own.child(note(p, "The health scores aren’t made for banks, insurers and property companies."));
        }
        let all = scores_of(s, cap);
        let color = |good: Option<bool>| match good {
            Some(true) => p.up_text,
            Some(false) => p.down_text,
            None => p.text,
        };
        let line = |s: &Score| {
            let name = text(s.name).color(p.muted).grow().shrink();
            let value = text(s.value.clone()).bold().to_right().least_width(44.0);
            row().gap(8.0).child(name).child(text(s.verdict).color(color(s.good))).child(value)
        };
        let is_open = self.info.is_explained;
        let chevron = pic(if is_open { icons::FOLD } else { icons::RIGHT }).height(12.0);
        let toggle = row().gap(4.0).color(p.muted).hover_color(p.text).size(12.0).child(chevron);
        let toggle = toggle.child(text("What these mean")).press(act(|app| {
            app.info.is_explained = !app.info.is_explained;
        }));
        let meanings = is_open.then(|| {
            let meaning = |s: &Score| {
                let words = vec![Span::new(format!("{} ", s.name)).bold(), Span::new(s.meaning)];
                spans(words).flows().line_height(17.0)
            };
            let tests = s.get("f").list();
            let year = s.get("year").text().and_then(day_of);
            let year = year.map_or(String::new(), |t| format_time(t, "MMM yyyy", &UTC));
            let about = (!tests.is_empty()).then(|| {
                let rest = format!(" for the year to {year}, against the year before:");
                spans(vec![Span::new("The nine tests").bold(), Span::new(rest)]).flows().line_height(17.0)
            });
            let test = |t: &Json| {
                let pass = t.get("pass").bool();
                let says = pass.map_or("No data", |pass| if pass { "Yes" } else { "No" });
                let name = text(t.get("name").text().unwrap_or("").to_string()).flows().grow().shrink();
                row().gap(8.0).child(name).child(text(says).color(color(pass)))
            };
            column().gap(6.0).size(12.0).children(all.iter().map(meaning)).maybe(about).children(tests.iter().map(test))
        });
        own.child(column().gap(4.0).figures().children(all.iter().map(line))).child(row().child(toggle)).maybe(meanings)
    }

    fn quarters_view(&self, quarters: &[Json]) -> Option<View> {
        let p = &self.palette;
        let read = |q: &Json| {
            (quarter_name(q.get("end").text().unwrap_or("")), q.get("revenue").number(), q.get("netIncome").number())
        };
        let shown: Vec<_> = quarters.iter().map(read).filter(|q| q.1.is_some() || q.2.is_some()).collect();
        if shown.len() < 2 {
            return None;
        }
        let revenue = p.accent.faded(0.45);
        let (muted, border, up, down, panel) = (p.muted, p.border, p.up, p.down, *p);
        let draw = move |c: &mut Canvas, area: Rect, pointer: Option<(f64, f64)>| {
            let values = || shown.iter().flat_map(|q| [q.1.unwrap_or(0.0), q.2.unwrap_or(0.0)]);
            let (most, least) = (values().fold(0.0, f64::max), values().fold(0.0, f64::min));
            let span = if most > least { most - least } else { 1.0 };
            let y = |v: f64| area.y + 6.0 + (most - v) / span * (area.h - 28.0);
            let step = area.w / shown.len() as f64;
            let width = (step / 3.0).min(14.0);
            c.save();
            (c.pen.font, c.pen.align) = (Font::new(11.0), Align::Center);
            c.fill_with(border);
            c.rect(area.x, y(0.0).round(), area.w, 1.0);
            for (k, (name, sold, earned)) in shown.iter().enumerate() {
                let middle = area.x + step * (k as f64 + 0.5);
                let income = if earned.is_some_and(|v| v < 0.0) { down } else { up };
                for (v, x, color) in [(sold, middle - width - 1.0, revenue), (earned, middle + 1.0, income)] {
                    let Some(v) = v else { continue };
                    let (top, bottom) = (y(v.max(0.0)), y(v.min(0.0)));
                    c.fill_with(color);
                    c.rect(x, top, width, (bottom - top).max(1.0));
                }
                if (shown.len() - k) % 2 == 1 {
                    c.fill_with(muted);
                    c.write(name, middle, area.bottom() - 6.0);
                }
            }
            if let Some((x, _)) = pointer.filter(|(x, _)| *x >= area.x && *x < area.right()) {
                let (name, sold, earned) = &shown[(((x - area.x) / step) as usize).min(shown.len() - 1)];
                let words = format!("{name}: revenue {}, net income {}", usd(*sold), usd(*earned));
                let width = c.width_of(&words) + 12.0;
                let left = (x - width / 2.0).clamp(area.x, (area.right() - width).max(area.x));
                c.fill_with(panel.active);
                c.begin();
                c.round_rect(left, area.y, width, 18.0, 4.0);
                c.fill();
                c.fill_with(panel.text);
                c.write(&words, left + width / 2.0, area.y + 13.0);
            }
            c.restore();
        };
        let key = |color: Color, name: &'static str| {
            row().gap(4.0).child(row().width(9.0).height(9.0).back(color)).child(text(name))
        };
        let legend =
            row().gap(10.0).size(12.0).color(p.muted).child(key(revenue, "Revenue")).child(key(p.up, "Net income"));
        let own = column().gap(6.0).child(self.heading("Quarterly revenue and net income"));
        Some(own.child(drawing(draw).height(126.0)).child(legend))
    }

    fn years_view(&self, years: &[Json]) -> Option<View> {
        let p = &self.palette;
        let line = |cells: [String; 4], is_head: bool| {
            let [first, rest @ ..] = cells;
            let own = row().gap(6.0).child(text(first).width(76.0));
            let own = own.children(rest.map(|words| text(words).to_right().grow()));
            if is_head { own.color(p.muted) } else { own.pad_xy(0.0, 3.0).line_above(p.border) }
        };
        let year = |y: &Json| {
            let n = |key: &str| y.get(key).number();
            let end = y.get("end").text().unwrap_or("").to_string();
            line([end, usd(n("revenue")), usd(n("netIncome")), shown(n("eps"), |v| fixed(v, 2))], false)
        };
        let head = line(["Year ending", "Revenue", "Net income", "EPS"].map(str::to_string), true);
        let table = column().size(12.0).figures().child(head).children(years.iter().rev().map(year));
        let compare = button(p, "Compare with other companies…", act(App::compare_company)).ring(p.border);
        let own = column().gap(6.0).child(self.heading("Fiscal years")).child(table);
        (!years.is_empty()).then(|| own.child(row().pads(4.0, 0.0, 0.0, 0.0).child(compare)))
    }

    fn filings_view(&self, filings: &[Json]) -> Option<View> {
        let p = &self.palette;
        let filing = |f: &Json| {
            let word = |key: &str| f.get(key).text().unwrap_or("").to_string();
            let address = word("url");
            let name = text(word("form")).color(p.accent).press(act(move |_| tickr_base::system::open(&address)));
            row().child(name).child(row().grow()).child(text(word("date")).color(p.muted))
        };
        let list = column().gap(2.0).size(12.0).figures().children(filings.iter().map(filing));
        (!filings.is_empty()).then(|| column().gap(6.0).child(self.heading("Recent filings")).child(list))
    }

    fn overview(&self, symbol: &str) -> View {
        let p = &self.palette;
        let price = self.price_of(symbol);
        let days = self.info.days.get(symbol);
        let loaded = days.and_then(Option::as_ref);
        let bars = loaded.map_or(&[][..], |d| &d.bars);
        let did = price.filter(|_| !bars.is_empty()).map(|price| self.performance(bars, price));
        let beta = match loaded {
            Some(own) => shown(own.beta, |v| fixed(v, 2)),
            None => "…".to_string(),
        };
        let figures = if market_of(symbol) == Market::Us {
            match self.info.filed.get(symbol) {
                None | Some(Filed::Loading) => note(p, "Loading figures from SEC EDGAR…"),
                Some(Filed::Failed(e)) => note(p, e.clone()),
                Some(Filed::Company(f)) => self.company_view(f, price, beta),
                Some(Filed::Fund(f)) => self.fund_view(f, price, bars, beta),
            }
        } else {
            note(p, "Company figures come from SEC filings, so they are shown for US stocks.")
        };
        column().gap(10.0).maybe(did).child(figures)
    }

    fn news_view(&self, symbol: &str) -> View {
        let p = &self.palette;
        let stories = match self.info.news.get(symbol).map(|n| &n.1) {
            None | Some(News::Loading) => return note(p, "Loading news…"),
            Some(News::Failed(e)) => return note(p, e.clone()),
            Some(News::Stories(all)) if all.is_empty() => {
                return note(p, format!("No recent news for {}.", ticker_of(symbol)));
            }
            Some(News::Stories(all)) => all,
        };
        let time = now();
        let story = |s: &Story| {
            let mut from = vec![ago(s.time, time)];
            if !s.source.is_empty() {
                from.insert(0, s.source.clone());
            }
            if s.symbols.len() > 1 {
                from.push(s.symbols[..s.symbols.len().min(6)].join(", "));
            }
            let address = s.address.clone();
            let short = (!s.summary.is_empty()).then(|| {
                let words = text(s.summary.clone()).flows().size(12.0).line_height(17.0).color(p.muted);
                column().most_height(34.0).child(words)
            });
            column()
                .gap(3.0)
                .pad_xy(0.0, 9.0)
                .line_below(p.border)
                .child(text(s.headline.clone()).bold().flows().line_height(18.0))
                .maybe(short)
                .child(text(from.join(" · ")).size(11.0).color(p.muted))
                .hover_color(p.accent)
                .press(act(move |_| tickr_base::system::open(&address)))
        };
        let credit = row().pads(8.0, 0.0, 0.0, 0.0).child(note(p, "News from Benzinga through Alpaca."));
        column().children(stories.iter().map(story)).child(credit)
    }

    fn insiders_view(&self, symbol: &str) -> View {
        let p = &self.palette;
        if market_of(symbol) != Market::Us {
            return note(p, "Insider trades come from SEC filings, so they are shown for US stocks.");
        }
        let all = match self.info.insiders.get(symbol) {
            None | Some(Insiders::Loading) => return note(p, "Loading insider trades from SEC EDGAR…"),
            Some(Insiders::Failed(e)) => return note(p, e.clone()),
            Some(Insiders::Known(_, all)) => all,
        };
        let trades = all.get("trades").list();
        let small = |words: String| text(words).size(11.0).color(p.muted);
        let side = |is_buy: bool, since: &str| {
            let s = side_since(trades, is_buy, since);
            let planned = (s.planned / s.value * 100.0).round();
            let of_it = (planned > 0.0).then(|| small(format!("{planned}% planned")).to_right());
            let more = format!("{} {}", s.count, if s.count == 1 { "trade" } else { "trades" });
            let own = column().width(0.0).grow();
            if s.count == 0 {
                return own.child(text("–").to_right());
            }
            own.child(text(dollars(s.value)).to_right()).child(small(more).to_right()).maybe(of_it)
        };
        let label = |words: &'static str| text(words).color(p.muted).width(64.0);
        let line = |words, since: &str| {
            row().gap(8.0).across(Across::Start).child(label(words)).child(side(true, since)).child(side(false, since))
        };
        let quarter = iso_text(now() - 91 * DAY)[..10].to_string();
        let head = |words: &'static str| text(words).color(p.muted).to_right().width(0.0).grow();
        let sums = column()
            .gap(6.0)
            .size(12.0)
            .figures()
            .child(row().gap(8.0).child(label("")).child(head("Bought")).child(head("Sold")))
            .child(line("3 months", &quarter))
            .child(line("12 months", all.get("since").text().unwrap_or("")));
        let left = all.get("left").number().unwrap_or(0.0);
        let progress = if all.get("failed").bool() == Some(true) {
            Some(note(p, format!("{left} filings couldn’t be read. Open this again in a minute.")))
        } else {
            let filings = if left == 1.0 { "filing" } else { "filings" };
            (left > 0.0).then(|| note(p, format!("Reading {left} more {filings}…")))
        };
        let trade = |t: &Json| {
            let word = |key: &str| t.get(key).text().unwrap_or("").to_string();
            let number = |key: &str| t.get(key).number().unwrap_or(0.0);
            let is_buy = t.get("isBuy").bool() == Some(true);
            let (shares, price, address) = (number("shares"), number("price"), word("url"));
            let did = text(if is_buy { "Bought" } else { "Sold" }).color(if is_buy { p.up_text } else { p.down_text });
            let when = if t.get("isPlanned").bool() == Some(true) { ", planned" } else { "" };
            let sized = format!("{} at {}", grouped(&fixed(shares, 0)), price_text(price));
            let named = text(word("name")).size(13.0).bold().shrink().grow();
            let top = row().gap(12.0).size(12.0).figures().child(named);
            let top = top.child(row().gap(4.0).child(did).child(text(dollars(shares * price))));
            let role = row().gap(12.0).figures().child(small(word("role")).shrink().grow()).child(small(sized));
            let own = column().gap(3.0).pad_xy(0.0, 9.0).line_below(p.border).child(top).child(role);
            own.child(small(format!("{}{when}", date_text(&word("date")))))
                .hover_color(p.accent)
                .press(act(move |_| tickr_base::system::open(&address)))
        };
        let none = (trades.is_empty() && left == 0.0)
            .then(|| note(p, "No insider bought or sold on the open market in the last 12 months."));
        let credit = "Trades on the open market, from SEC Form 4. Planned ones were arranged ahead of time under rule \
                      10b5-1. Shares given as pay, withheld for tax or given away are left out.";
        let list = column().children(trades.iter().map(trade));
        column().gap(10.0).child(sums).maybe(progress).child(list).maybe(none).child(note(p, credit))
    }

    pub fn write_symbol_note(&mut self) {
        self.open_tab(Tab::Info);
        self.wants.push(crate::app::Want::Focus(NOTE));
    }

    pub fn note_on(&self, symbol: &str) -> String {
        self.store.read(&note_key(symbol)).text().unwrap_or("").to_string()
    }

    pub fn info_view(&self) -> View {
        let p = &self.palette;
        let symbol = self.active().settings.symbol.clone();
        let Symbol { exchange, ticker, market } = Symbol::read(&symbol);
        let kind = match market {
            Market::Crypto => "Crypto",
            Market::Us => "US stock",
            Market::Index => "Index & macro",
            Market::Spread => "Formula",
        };
        let price = self.price_of(&symbol).map(|v| text(price_text(v)).figures());
        let head = row()
            .gap(8.0)
            .across(Across::End)
            .child(text(ticker.to_string()).size(16.0).bold().shrink())
            .child(text(format!("{exchange} · {kind}")).size(12.0).color(p.muted))
            .child(row().grow())
            .maybe(price);
        let shown = VIEWS.iter().position(|v| v.0 == self.info.shows).unwrap_or(0);
        let views = tabs(p, &VIEWS.map(|v| v.1), shown, |app, k| {
            app.info.shows = VIEWS[k].0;
            app.store.write(INFO_VIEW, &Json::from(VIEWS[k].2));
            app.save_soon();
            app.follow_info();
        });
        let body = match self.info.shows {
            Shows::Overview => self.overview(&symbol),
            Shows::News => self.news_view(&symbol),
            Shows::Insiders => self.insiders_view(&symbol),
        };
        let written = symbol.clone();
        let own = input(p, NOTE, self.note_on(&symbol), move |app, words| {
            app.store.write(&note_key(&written), &Json::from(words));
            app.save_soon();
        });
        let lines = self.note_on(&symbol).split('\n').count().clamp(1, 12) as f64;
        let own = own.lines().placeholder("Add a note…").line_height(18.0).pad_xy(8.0, 6.0).height(lines * 18.0 + 14.0);
        let all = column().gap(10.0).pads(10.0, 12.0, 16.0, 12.0).child(head).child(own);
        scroll("info", all.child(row().line_below(p.border).child(views)).child(body)).grow().shrink()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bar(time: Time, close: f64, low: f64, high: f64) -> Bar {
        Bar { time, open: close, high, low, close, volume: 0.0, bought: f64::NAN }
    }

    #[test]
    fn beta_is_how_far_a_stock_moves_for_each_move_of_the_index() {
        let grown = |from: f64, share: f64| {
            let step = move |last: &f64, k: usize| last * (1.0 + share * if k % 2 == 1 { 0.01 } else { -0.01 });
            let mut out = vec![from];
            (1..=300).for_each(|k| out.push(step(&out[k - 1], k)));
            out.iter().enumerate().map(|(k, c)| bar(k as Time * DAY, *c, *c, *c)).collect::<Vec<Bar>>()
        };
        let (stock, mut index) = (grown(50.0, 2.0), grown(100.0, 1.0));
        let close_to_two = |v: Option<f64>| v.is_some_and(|v| (v - 2.0).abs() < 1e-9);
        assert!(close_to_two(beta_of(&stock, &index)));
        assert_eq!((beta_of(&stock[..120], &index), beta_of(&stock, &[])), (None, None));
        index.remove(200);
        index.drain(10..12);
        assert!(close_to_two(beta_of(&stock, &index)));
    }

    #[test]
    fn spans_begin_at_the_close_of_their_first_day_or_the_last_before() {
        let on = |day: &str, close: f64| bar(day_of(day).expect("a day"), close, close, close);
        let now = day_of("2026-11-12").expect("a day") + 15 * 3_600_000;
        let daily = [
            on("2025-11-12", 50.0),
            on("2025-12-31", 80.0),
            on("2026-05-12", 100.0),
            on("2026-08-12", 125.0),
            on("2026-10-09", 160.0),
            on("2026-11-05", 250.0),
            on("2026-11-11", 190.0),
        ];
        let found = spans_of(&daily, 200.0, now).map(|s| s.1);
        assert_eq!(found, [200.0 / 250.0 - 1.0, 200.0 / 160.0 - 1.0, 200.0 / 125.0 - 1.0, 1.0, 1.5, 3.0].map(Some));
        assert_eq!(spans_of(&daily[5..], 200.0, now)[1].1, None);
        let days = [bar(now - 400 * DAY, 10.0, 1.0, 500.0), bar(now - DAY, 100.0, 90.0, 130.0)];
        assert_eq!((year_range(&days, 120.0, now), year_range(&days, 140.0, now)), ((90.0, 130.0), (90.0, 140.0)));
        assert_eq!(
            tickr_shared::spans::months_before(Date { year: 2026, month: 3, day: 31 }, 1),
            Date { year: 2026, month: 2, day: 28 }
        );
    }
}
