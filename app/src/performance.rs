//! A list as a table: how far each symbol moved over a week to a year, how much it swings and trades, and its rating.

use crate::act::act;
use crate::app::{App, Dialog};
use crate::bundled::BUNDLED;
use crate::info::{bases_of, year_range};
use crate::money::precise;
use crate::pictures::csv;
use crate::store::PERFORMANCE;
use crate::watch::{FLAGGED, dollars};
use crate::widgets::{View, button, check, dialog, note, select, title};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tickr_base::bar::Bar;
use tickr_base::color::Color;
use tickr_base::date::{DAY, Time};
use tickr_base::interval::{Interval, Unit, Zone};
use tickr_base::number::{fixed, format_price, number_text, price_precision};
use tickr_base::object;
use tickr_client::markets::Markets;
use tickr_feed::time::{apart, now};
use tickr_feed::{Ask, Feed, Following, lock};
use tickr_market::indices::index_info;
use tickr_market::phase::Ticker;
use tickr_market::symbol::{Market, is_perpetual, market_of, pair_of, ticker_of};
use tickr_marks::Canvas;
use tickr_shared::spans::SPANS;
use tickr_study::def::{Setup, Shown, Texts};
use tickr_ui::{Rect, column, drawing, list, row, scroll, scroll_across, text};

const BENCHMARK: &str = "ARCA:SPY";
const HOLDINGS: &str = "holdings";
const DAYS_LOADED: usize = 500;
const RECENT_DAYS: usize = 30;
const COINS_AT_ONCE: usize = 6;
const ROW: f64 = 32.0;
const NARROWEST: f64 = 1060.0;

/// What a row shows, by column: `None` where it isn't known.
type Values = [Option<f64>; 12];

const PRICE: usize = 0;
const TODAY: usize = 1;
const FIRST_SPAN: usize = 2;
const RANGE: usize = 8;
const VOLATILITY: usize = 9;
const TRADED: usize = 10;
const RATING: usize = 11;

struct Column {
    name: &'static str,
    label: &'static str,
    hint: &'static str,
    /// None shares what is left.
    width: Option<f64>,
}

const fn col(name: &'static str, label: &'static str, hint: &'static str, width: Option<f64>) -> Column {
    Column { name, label, hint, width }
}

const COLUMNS: [Column; 12] = [
    col("price", "Last", "Last price", Some(80.0)),
    col("today", "Today", "Change today, or over 24 hours for crypto", None),
    col("span0", SPANS[0], "Change over a week", None),
    col("span1", SPANS[1], "Change over a month", None),
    col("span2", SPANS[2], "Change over three months", None),
    col("span3", SPANS[3], "Change over six months", None),
    col("span4", SPANS[4], "Change over this year so far", None),
    col("span5", SPANS[5], "Change over a year", None),
    col("range", "52-week range", "Where the price is between the lowest and the highest of the last year", Some(96.0)),
    col(
        "volatility",
        "Volatility",
        "How much it moves from day to day, over the last 30 days, as a yearly figure",
        Some(72.0),
    ),
    col("traded", "Avg $ volume", "Dollars traded a day, on average over the last 30 days", Some(88.0)),
    col("rating", "Rating", "The daily Technical Ratings indicator: 15 moving averages and 11 oscillators", Some(88.0)),
];

fn is_change(k: usize) -> bool {
    (TODAY..RANGE).contains(&k)
}

fn is_part(k: usize) -> bool {
    is_change(k) || k == RANGE || k == VOLATILITY
}

#[derive(Clone, Debug, PartialEq)]
struct Stats {
    close: f64,
    bases: [Option<f64>; 6],
    low: f64,
    high: f64,
    volatility: Option<f64>,
    traded: Option<f64>,
    rating: Option<f64>,
}

fn finished(bars: &[Bar], now: Time) -> &[Bar] {
    match bars.last() {
        Some(last) if last.time + DAY > now => &bars[..bars.len() - 1],
        _ => bars,
    }
}

/// How far a day's close usually is from the last one's, over 30 days, as a yearly figure.
fn volatility_of(bars: &[Bar], days_per_year: f64, now: Time) -> Option<f64> {
    let own = finished(bars, now);
    let own = &own[own.len().checked_sub(RECENT_DAYS + 1)?..];
    if own.iter().any(|b| b.close.is_nan() || b.close <= 0.0) {
        return None;
    }
    let moves: Vec<f64> = own.windows(2).map(|w| (w[1].close / w[0].close).ln()).collect();
    let count = moves.len() as f64;
    let mean = moves.iter().sum::<f64>() / count;
    let spread = moves.iter().map(|m| (m - mean).powi(2)).sum::<f64>() / (count - 1.0);
    Some((spread * days_per_year).sqrt())
}

fn traded_per_day(bars: &[Bar], now: Time) -> Option<f64> {
    let own = finished(bars, now);
    let own = &own[own.len().saturating_sub(RECENT_DAYS)..];
    let total: f64 = own.iter().map(|b| b.close * b.volume).sum();
    (total > 0.0).then(|| total / own.len() as f64)
}

fn is_in_dollars(symbol: &str) -> bool {
    match market_of(symbol) {
        Market::Us => true,
        Market::Crypto => {
            let ticker = ticker_of(symbol);
            let pair = pair_of(&ticker);
            pair.rfind("USD").is_some_and(|at| pair.len() - at <= 5)
        }
        _ => false,
    }
}

fn stats_of(symbol: &str, bars: &[Bar], now: Time) -> Option<Stats> {
    let close = bars.last()?.close;
    let (low, high) = year_range(bars, close, now);
    let days_per_year = if market_of(symbol) == Market::Crypto { 365.0 } else { 252.0 };
    Some(Stats {
        close,
        bases: bases_of(bars, now),
        low,
        high,
        volatility: volatility_of(bars, days_per_year, now),
        traded: traded_per_day(bars, now).filter(|_| is_in_dollars(symbol)),
        rating: None,
    })
}

/// What the Technical Ratings script comes to on the last bar.
fn rating_of(symbol: &str, bars: &[Bar]) -> Option<f64> {
    let source = BUNDLED.iter().find(|b| b.id == "technical-ratings")?.source;
    let def = tickr_pine::script::compile(source).ok()?.def("ratings");
    let zone = if market_of(symbol) == Market::Us { Zone::NewYork } else { Zone::Utc };
    let mut study = (def.create)(&def.defaults(), &Setup::new(DAY, zone), &Texts::default());
    study.expect(bars.len().checked_sub(1)?, bars.last()?.time);
    let mut out = Shown::default();
    for (k, bar) in bars.iter().enumerate() {
        out.clear();
        study.step(bar, k + 1 < bars.len(), &[], &mut out);
    }
    out.values.first().copied().filter(|v| v.is_finite())
}

fn rating_word(v: f64) -> &'static str {
    match v {
        v if v > 0.5 => "Strong buy",
        v if v > 0.1 => "Buy",
        v if v >= -0.1 => "Neutral",
        v if v >= -0.5 => "Sell",
        _ => "Strong sell",
    }
}

fn values_of(stats: Option<&Stats>, ticker: Option<&Ticker>) -> Values {
    let mut out = [None; 12];
    let price = ticker.map(|t| t.price).or(stats.map(|s| s.close));
    out[PRICE] = price;
    out[TODAY] = ticker.map(|t| t.change_percent / 100.0).filter(|v| v.is_finite());
    let (Some(s), Some(price)) = (stats, price) else { return out };
    for (k, base) in s.bases.iter().enumerate() {
        out[FIRST_SPAN + k] = base.map(|base| price / base - 1.0);
    }
    let (low, high) = (s.low.min(price), s.high.max(price));
    out[RANGE] = (high > low).then(|| (price - low) / (high - low));
    (out[VOLATILITY], out[TRADED], out[RATING]) = (s.volatility, s.traded, s.rating);
    out
}

fn average_of(all: &[Values]) -> Values {
    std::array::from_fn(|k| {
        if k == PRICE || k == TRADED {
            return None;
        }
        let known: Vec<f64> = all.iter().filter_map(|v| v[k]).collect();
        (!known.is_empty()).then(|| known.iter().sum::<f64>() / known.len() as f64)
    })
}

/// How much more or less it rose than the index did.
fn against(own: Values, index: &Values) -> Values {
    std::array::from_fn(|k| if is_change(k) { Some(own[k]? - index[k]?) } else { own[k] })
}

pub fn name_of(symbol: &str) -> String {
    if let Some(index) = index_info(symbol) {
        return index.alias.to_string();
    }
    let ticker = ticker_of(symbol);
    if is_perpetual(&ticker) { format!("{} perp", pair_of(&ticker)) } else { ticker.to_string() }
}

pub struct Performance {
    list: String,
    /// None by name.
    sort: Option<usize>,
    is_up: bool,
    is_against: bool,
    found: HashMap<String, Option<Stats>>,
    prices: HashMap<String, Ticker>,
    waiting: HashSet<String>,
    order: Vec<String>,
    /// Rises with every list chosen, so that what comes for an earlier one doesn't count.
    turn: u64,
    following: Following,
}

impl Performance {
    fn values(&self, symbol: &str) -> Values {
        let of = |s: &str| values_of(self.found.get(s).and_then(Option::as_ref), self.prices.get(s));
        if self.is_against { against(of(symbol), &of(BENCHMARK)) } else { of(symbol) }
    }

    fn arrange(&mut self) {
        let mut all: Vec<(String, Option<f64>, String)> = std::mem::take(&mut self.order)
            .into_iter()
            .map(|s| (name_of(&s), self.sort.and_then(|k| self.values(&s)[k]), s))
            .collect();
        let is_up = self.is_up;
        let by_name = self.sort.is_none();
        all.sort_by(|a, b| {
            let order = match (a.1, b.1) {
                _ if by_name => a.0.cmp(&b.0),
                (Some(x), Some(y)) => x.total_cmp(&y),
                (x, y) => return x.is_none().cmp(&y.is_none()),
            };
            if is_up { order } else { order.reverse() }
        });
        self.order = all.into_iter().map(|(_, _, s)| s).collect();
    }

    fn says(&self) -> String {
        if self.order.is_empty() {
            return "This list is empty.".to_string();
        }
        if !self.waiting.is_empty() {
            return "Loading…".to_string();
        }
        let is_missing = |s: &str| !matches!(self.found.get(s), Some(Some(_)));
        if self.is_against && is_missing(BENCHMARK) {
            return "The S&P 500 couldn’t be loaded. It needs US stocks connected.".to_string();
        }
        let failed: Vec<String> = self.order.iter().filter(|s| is_missing(s)).map(|s| name_of(s)).collect();
        match failed.len() {
            0 => String::new(),
            n if n > 3 => format!("Couldn’t load {} and {} more.", failed[..3].join(", "), n - 3),
            _ => format!("Couldn’t load {}.", failed.join(", ")),
        }
    }
}

impl App {
    /// Every list the table can show: the watchlists, what is flagged and what is held.
    pub fn table_lists(&self) -> Vec<(String, String, Vec<String>)> {
        let lists = self.settings.watchlists.iter();
        let mut out: Vec<_> = lists.map(|l| (l.id.clone(), l.name.clone(), l.symbols.clone())).collect();
        let flagged = self.list_symbols(FLAGGED);
        if !flagged.is_empty() {
            out.push((FLAGGED.to_string(), "Flagged".to_string(), flagged));
        }
        let held: Vec<String> = self.books.ledger.holdings.iter().map(|h| h.symbol.clone()).collect();
        if !held.is_empty() {
            out.push((HOLDINGS.to_string(), "Holdings".to_string(), held));
        }
        out
    }

    pub fn open_performance(&mut self) {
        let list = self.settings.active_list.clone();
        self.open_performance_of(&list);
    }

    pub fn open_performance_of(&mut self, list: &str) {
        let saved = self.store.read(PERFORMANCE);
        let sort = saved.get("key").text().unwrap_or("span1");
        self.open(Performance {
            list: list.to_string(),
            sort: if sort == "symbol" {
                None
            } else {
                COLUMNS.iter().position(|c| c.name == sort).or(Some(FIRST_SPAN + 1))
            },
            is_up: saved.get("dir").number() == Some(1.0),
            is_against: saved.get("against").bool() == Some(true),
            found: HashMap::new(),
            prices: HashMap::new(),
            waiting: HashSet::new(),
            order: Vec::new(),
            turn: 0,
            following: Following::none(),
        });
        self.fill_performance();
    }

    fn change_performance(&mut self, change: impl FnOnce(&mut Performance)) {
        self.with(|own: &mut Performance, _| change(own));
        self.fill_performance();
    }

    /// Follows the prices of the chosen list and loads the days that aren't here yet.
    fn fill_performance(&mut self) {
        let lists = self.table_lists();
        self.with(|own: &mut Performance, app| {
            own.turn += 1;
            let turn = own.turn;
            let chosen = lists.iter().find(|l| l.0 == own.list).or(lists.first());
            own.list = chosen.map(|l| l.0.clone()).unwrap_or_default();
            own.order.clear();
            for symbol in chosen.iter().flat_map(|l| &l.2) {
                if !own.order.contains(symbol) {
                    own.order.push(symbol.clone());
                }
            }
            app.keep_performance(own);
            let mut wanted = own.order.clone();
            if own.is_against && !wanted.iter().any(|s| s == BENCHMARK) {
                wanted.push(BENCHMARK.to_string());
            }
            for symbol in &wanted {
                if let Some(t) = app.panels.quote(symbol) {
                    own.prices.insert(symbol.clone(), t.clone());
                }
            }
            let heard = app.mail.gather(move |app, all: Vec<Ticker>| {
                app.with(|own: &mut Performance, _| {
                    // The order holds still once all is there, so that a row isn't moved from under the pointer.
                    let is_new = all.iter().any(|t| !own.prices.contains_key(&t.symbol));
                    own.prices.extend(all.into_iter().map(|t| (t.symbol.clone(), t)));
                    if is_new {
                        own.arrange();
                    }
                });
            });
            own.following =
                if wanted.is_empty() { Following::none() } else { app.markets.tickers(&wanted, Arc::new(heard)) };
            let missing: Vec<String> =
                wanted.into_iter().filter(|s| !matches!(own.found.get(s), Some(Some(_)))).collect();
            own.waiting = missing.iter().cloned().collect();
            own.arrange();
            let found = Arc::new(app.mail.gather(move |app, all: Vec<(String, Option<Stats>)>| {
                app.with(|own: &mut Performance, _| {
                    if own.turn == turn {
                        for (symbol, stats) in all {
                            own.waiting.remove(&symbol);
                            own.found.insert(symbol, stats);
                        }
                        own.arrange();
                    }
                });
            }));
            let (coins, others): (Vec<String>, Vec<String>) =
                missing.into_iter().partition(|s| market_of(s) == Market::Crypto);
            // Stocks asked for at once go out as one request.
            for symbol in others {
                let (markets, found) = (app.markets.clone(), found.clone());
                apart(move || {
                    let stats = look(&markets, &symbol);
                    found((symbol, stats));
                });
            }
            let lanes = COINS_AT_ONCE.min(coins.len());
            let coins = Arc::new(Mutex::new(coins.into_iter()));
            for _ in 0..lanes {
                let (markets, found, coins) = (app.markets.clone(), found.clone(), coins.clone());
                apart(move || {
                    loop {
                        let Some(symbol) = lock(&coins).next() else { break };
                        let stats = look(&markets, &symbol);
                        found((symbol, stats));
                    }
                });
            }
        });
    }

    fn keep_performance(&mut self, own: &Performance) {
        let key = own.sort.map_or("symbol", |k| COLUMNS[k].name);
        let dir = if own.is_up { 1.0 } else { -1.0 };
        let saved = object! { "list" => own.list.as_str(), "key" => key, "dir" => dir, "against" => own.is_against };
        self.store.write(PERFORMANCE, &saved);
        self.save_soon();
    }

    fn sort_performance(&mut self, by: Option<usize>) {
        self.with(|own: &mut Performance, app| {
            own.is_up = if own.sort == by { !own.is_up } else { by.is_none() };
            own.sort = by;
            own.arrange();
            app.keep_performance(own);
        });
    }

    fn save_performance(&mut self) {
        let Some((order, list)) = self.with(|own: &mut Performance, _| {
            let rows: Vec<(String, Values)> = own.order.iter().map(|s| (s.clone(), own.values(s))).collect();
            (rows, own.list.clone())
        }) else {
            return;
        };
        let mut header = vec!["Symbol".to_string()];
        let label = |(k, c): (usize, &Column)| if is_part(k) { format!("{} %", c.label) } else { c.label.to_string() };
        header.extend(COLUMNS.iter().enumerate().map(label));
        let cell = |(k, v): (usize, &Option<f64>)| {
            v.map_or(String::new(), |v| number_text(precise(if is_part(k) { v * 100.0 } else { v }, 8)))
        };
        let line = |(symbol, values): &(String, Values)| {
            let cells = values.iter().enumerate().map(cell);
            std::iter::once(symbol.clone()).chain(cells).collect()
        };
        let rows: Vec<Vec<String>> = order.iter().map(line).collect();
        let name = self.table_lists().into_iter().find(|l| l.0 == list).map_or("Watchlist".to_string(), |l| l.1);
        let name: String = name.chars().map(|c| if "\\/:*?\"<>|".contains(c) { '-' } else { c }).collect();
        self.save_file(&format!("{name} performance.csv"), csv(&header, &rows).into_bytes());
    }
}

fn look(markets: &Markets, symbol: &str) -> Option<Stats> {
    let ask = Ask { batch: true, ..Ask::latest(DAYS_LOADED) };
    let bars = markets.bars(symbol, Interval::new(1, Unit::Day), &ask).ok()?;
    Some(Stats { rating: rating_of(symbol, &bars), ..stats_of(symbol, &bars, now())? })
}

fn range_bar(track: Color, knob: Color, at: f64) -> View {
    drawing(move |c: &mut Canvas, area: Rect, _| {
        let middle = area.y + area.h / 2.0;
        c.fill_with(track);
        c.begin();
        c.round_rect(area.x, middle - 2.0, area.w, 4.0, 2.0);
        c.fill();
        c.fill_with(knob);
        c.begin();
        c.round_rect(area.x + area.w * at - 2.0, middle - 5.0, 4.0, 10.0, 2.0);
        c.fill();
    })
}

fn sized(view: View, width: Option<f64>) -> View {
    match width {
        Some(width) => view.width(width),
        None => view.width(0.0).grow(),
    }
}

/// The words of a figure and which way it points, for its color.
fn figure(k: usize, v: Option<f64>) -> (String, f64) {
    let Some(v) = v else { return ("–".to_string(), 0.0) };
    match k {
        PRICE => (format_price(v, price_precision(v)), 0.0),
        VOLATILITY => (format!("{}%", fixed(v * 100.0, 0)), 0.0),
        TRADED => (dollars(v), 0.0),
        RATING => {
            let side = if v.abs() > 0.1 { v } else { 0.0 };
            (rating_word(v).to_string(), side)
        }
        _ => {
            let tenths = (v * 1000.0 + 0.5).floor();
            let sign = if tenths > 0.0 {
                "+"
            } else if tenths < 0.0 {
                "−"
            } else {
                ""
            };
            (format!("{sign}{}%", fixed(tenths.abs() / 10.0, 1)), tenths)
        }
    }
}

impl Dialog for Performance {
    fn view(&self, app: &App) -> View {
        let p = app.palette;
        let width = (app.size.0 - 32.0).min(1080.0);
        let lists = app.table_lists().into_iter().map(|l| (l.0, l.1)).collect();
        let chosen = select(&p, "performance:list", lists, &self.list, |app, list| {
            app.change_performance(|own| own.list = list);
        });
        let box_ = check(&p, "Against the S&P 500", self.is_against, |app, on| {
            app.change_performance(|own| own.is_against = on);
        });
        let box_ = box_.size(12.0).hint("How much more or less each one rose than the S&P 500 fund SPY");
        let line = || row().pads(0.0, 16.0, 0.0, 16.0).gap(10.0);
        let head = |by: Option<usize>, label: &'static str, hint: &'static str| {
            let is_on = self.sort == by;
            let arrow = if !is_on {
                ""
            } else if self.is_up {
                " ▲"
            } else {
                " ▼"
            };
            let own = text(format!("{label}{arrow}")).size(11.0).hover_color(p.text).hint(hint);
            own.color(if is_on { p.text } else { p.muted }).press(act(move |app| app.sort_performance(by)))
        };
        let heads = COLUMNS.iter().enumerate();
        let heads = heads.map(|(k, c)| sized(head(Some(k), c.label, c.hint).to_right(), c.width));
        let heads = line().height(ROW).child(head(None, "Symbol", "").width(100.0)).children(heads);
        let cells = move |values: &Values| -> Vec<View> {
            let cell = |(k, c): (usize, &Column)| {
                if let (RANGE, Some(at)) = (k, values[k]) {
                    let hint = format!("{}% of the way from its low to its high", (at * 100.0).round());
                    return sized(range_bar(p.border, p.text, at).height(ROW).hint(hint), c.width);
                }
                let (words, side) = figure(k, values[k]);
                let color = if values[k].is_none() {
                    p.muted
                } else if side == 0.0 {
                    p.text
                } else {
                    p.change(side)
                };
                sized(text(words).color(color).to_right(), c.width)
            };
            COLUMNS.iter().enumerate().map(cell).collect()
        };
        let all: Vec<Values> = self.order.iter().map(|s| self.values(s)).collect();
        let average = (all.len() > 1).then(|| {
            let own = line().height(ROW).figures().line_above(p.border);
            own.child(text("Average").width(100.0)).children(cells(&average_of(&all)))
        });
        let count = all.len();
        let order = self.order.clone();
        let make = move |k: usize| {
            let symbol = order[k].clone();
            let own = row().height(ROW).pads(0.0, 16.0, 0.0, 16.0).gap(10.0).figures().hover_back(p.hover);
            own.child(text(name_of(&symbol)).bold().width(100.0)).children(cells(&all[k])).press(act(move |app| {
                app.close_dialog();
                app.select_symbol(&symbol);
            }))
        };
        let most = (app.size.1 * 0.88 - 230.0).max(120.0);
        let rows = (count > 0).then(|| {
            scroll("performance:rows", column().child(list(count, ROW, make))).most_height(most).line_above(p.border)
        });
        let table = column().size(12.0).width(width.max(NARROWEST)).child(heads).maybe(rows).maybe(average);
        let table = if width < NARROWEST { scroll_across("performance:table", table) } else { table };
        let save = button(&p, "Save as CSV", act(App::save_performance)).ring(p.border);
        let close = button(&p, "Close", act(App::close_dialog)).ring(p.border);
        let foot = row().gap(6.0).pads(12.0, 16.0, 12.0, 16.0);
        let foot = foot.child(note(&p, self.says()).grow().shrink()).child(save).child(close);
        dialog(&p, width)
            .child(row().pads(14.0, 16.0, 8.0, 16.0).child(title("Performance")))
            .child(row().gap(16.0).pads(0.0, 16.0, 8.0, 16.0).child(chosen.height(28.0).size(12.0)).child(box_))
            .child(column().line_above(p.border).line_below(p.border).child(table))
            .child(foot)
    }

    fn top(&self) -> Option<f64> {
        Some(48.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: Time = 1_798_038_000_000;

    fn daily(closes: &[f64], volume: f64) -> Vec<Bar> {
        let today = NOW.div_euclid(DAY) * DAY;
        let bar = |(k, close): (usize, &f64)| Bar {
            time: today - (closes.len() - 1 - k) as Time * DAY,
            open: *close,
            high: close + 1.0,
            low: close - 1.0,
            close: *close,
            volume,
            bought: f64::NAN,
        };
        closes.iter().enumerate().map(bar).collect()
    }

    fn ticker(price: f64, change_percent: f64) -> Ticker {
        Ticker {
            symbol: "X".into(),
            price,
            change: 0.0,
            change_percent,
            volume: None,
            regular_close: None,
            time: None,
            extended: None,
            delayed: false,
        }
    }

    fn is_near(v: Option<f64>, to: f64) -> bool {
        v.is_some_and(|v| (v - to).abs() < 1e-9)
    }

    #[test]
    fn every_span_is_measured_from_the_live_price() {
        let mut closes = vec![100.0; 400];
        closes[399 - 7] = 80.0;
        let stats = stats_of("NASDAQ:AAPL", &daily(&closes, 10.0), NOW);
        let v = values_of(stats.as_ref(), Some(&ticker(120.0, 2.0)));
        assert!(is_near(v[FIRST_SPAN], 0.5) && is_near(v[FIRST_SPAN + 1], 0.2) && is_near(v[TODAY], 0.02));
        assert_eq!((v[PRICE], v[RANGE]), (Some(120.0), Some(1.0)));
    }

    #[test]
    fn a_young_symbol_leaves_out_what_it_has_no_history_for() {
        let stats = stats_of("NASDAQ:NEW", &daily(&[100.0; 20], 10.0), NOW);
        let v = values_of(stats.as_ref(), None);
        assert_eq!((v[PRICE], v[FIRST_SPAN], v[FIRST_SPAN + 2]), (Some(100.0), Some(0.0), None));
        assert_eq!((v[TODAY], v[VOLATILITY], v[RATING]), (None, None, None));
        assert_eq!((stats_of("NASDAQ:NEW", &[], NOW), values_of(None, None)[PRICE]), (None, None));
    }

    #[test]
    fn volatility_is_a_yearly_figure_without_the_day_still_going_on() {
        let mut swings: Vec<f64> = (0..60).map(|k| if k % 2 == 1 { 101.0 } else { 100.0 }).collect();
        swings[59] = 500.0;
        let day = 1.01_f64.ln() * (30.0_f64 / 29.0).sqrt();
        let of = |symbol| stats_of(symbol, &daily(&swings, 10.0), NOW).and_then(|s| s.volatility);
        assert!(
            is_near(of("NASDAQ:X"), day * 252.0_f64.sqrt()) && is_near(of("BINANCE:XUSDT"), day * 365.0_f64.sqrt())
        );
    }

    #[test]
    fn what_is_traded_counts_only_in_dollars() {
        let of = |symbol, volume| stats_of(symbol, &daily(&[100.0; 400], volume), NOW).and_then(|s| s.traded);
        assert_eq!((of("NASDAQ:X", 10.0), of("BINANCE:BTCUSDT.P", 10.0)), (Some(1000.0), Some(1000.0)));
        assert_eq!((of("BINANCE:ETHBTC", 10.0), of("INDEX:SPX", 0.0)), (None, None));
    }

    #[test]
    fn an_average_is_of_what_is_known_and_the_index_is_taken_off() {
        let (mut a, mut b) = (values_of(None, Some(&ticker(1.0, 3.0))), values_of(None, Some(&ticker(1.0, 1.0))));
        (a[RATING], a[FIRST_SPAN]) = (Some(0.6), Some(0.1));
        let mean = average_of(&[a, b]);
        assert!(is_near(mean[TODAY], 0.02));
        assert_eq!((mean[FIRST_SPAN], mean[RATING], mean[PRICE]), (Some(0.1), Some(0.6), None));
        b[RATING] = None;
        let over = against(a, &b);
        assert!(is_near(over[TODAY], 0.02));
        assert_eq!((over[FIRST_SPAN], over[RATING], over[PRICE]), (None, Some(0.6), Some(1.0)));
    }

    #[test]
    fn a_rating_comes_from_the_script() {
        let rising: Vec<f64> = (0..400).map(|k| 100.0 + f64::from(k)).collect();
        let falling: Vec<f64> = rising.iter().rev().copied().collect();
        let of = |closes: &[f64]| rating_of("NASDAQ:X", &daily(closes, 10.0)).expect("a rating");
        assert!(of(&rising) > 0.1 && of(&falling) < -0.1);
        assert_eq!(
            [0.51, 0.5, 0.1, -0.1, -0.5, -0.51].map(rating_word),
            ["Strong buy", "Buy", "Neutral", "Neutral", "Sell", "Strong sell"]
        );
    }

    #[test]
    fn figures_read_as_in_the_table() {
        assert_eq!(figure(TODAY, Some(-0.0123)).0, "−1.2%");
        assert_eq!(figure(TODAY, Some(0.0004)), ("0.0%".to_string(), 0.0));
        assert_eq!((figure(VOLATILITY, Some(0.704)).0, figure(RATING, None).0), ("70%".into(), "–".into()));
    }
}
