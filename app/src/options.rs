//! A stock's options: the chain, how far they expect price to go, and what is traded at each strike. The last two can
//! be laid over the chart.

use crate::act::act;
use crate::app::{App, Dialog, Want};
use crate::strategy_form::StrategyForm;
use crate::widgets::{View, button, check, dialog, named, note, select, tabs, title};
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;
use tickr_base::date::{Date, Time};
use tickr_base::json::Json;
use tickr_base::number::{fixed, grouped, number_text};
use tickr_base::zone::{Zone, format_time};
use tickr_chart::options::{HORIZONS, Metric, OptionsLayer, Outlook, Overlay, Strike, days_to, expected, expiry_time};
use tickr_feed::time::now;
use tickr_market::symbol::{Market, market_of, ticker_of};
use tickr_marks::{Align, Baseline, Canvas, Face, Font, Weight};
use tickr_ui::{DragPhase, Palette, Rect, column, drawing, list, row, scroll, scroll_across, text};

const FRESH: Time = 30_000;
const REFRESH: Duration = Duration::from_secs(60);
const REFRESH_LAYERS: Duration = Duration::from_secs(300);
const KEPT: usize = 60;
const ROW: f64 = 24.0;
const BODY: &str = "options:body";
const NOTE: &str = "Alpaca’s free indicative feed: quotes are derived from the exchanges’, not the real ones, and trades are 15 minutes late.";
const HORIZON_NAMES: [&str; 10] =
    ["Nearest", "1 week", "2 weeks", "1 month", "2 months", "3 months", "6 months", "9 months", "1 year", "All"];

/// One side of a strike, by the columns it is shown in. NaN for what isn't known.
#[derive(Clone, Debug, PartialEq)]
pub struct Quoted {
    figures: [f64; 10],
    /// Its volatility and greeks were worked out from the quote.
    is_computed: bool,
}

#[derive(Clone, Debug, PartialEq)]
struct ChainRow {
    strike: f64,
    call: Option<Quoted>,
    put: Option<Quoted>,
}

#[derive(Debug, Default, PartialEq)]
pub struct Chain {
    pub expiries: Vec<String>,
    expiry: Option<String>,
    rows: Arc<Vec<ChainRow>>,
    /// The price at which it would pay out the least.
    pain: Option<f64>,
    session: Option<String>,
    interest_day: Option<String>,
}

struct Figure {
    key: &'static str,
    label: &'static str,
    hint: &'static str,
    words: fn(f64) -> String,
    /// Whether it may have been worked out here.
    is_greek: bool,
}

const fn figure(
    key: &'static str,
    label: &'static str,
    hint: &'static str,
    words: fn(f64) -> String,
    is_greek: bool,
) -> Figure {
    Figure { key, label, hint, words, is_greek }
}

fn count(v: f64) -> String {
    grouped(&number_text(v))
}

fn share(v: f64) -> String {
    format!("{}%", fixed(v * 100.0, 1))
}

const FIGURES: [Figure; 10] = [
    figure("openInterest", "OI", "Open interest: contracts outstanding", count, false),
    figure("volume", "Volume", "Contracts traded this session", count, false),
    figure("vega", "Vega", "Price change for one point of implied volatility", |v| fixed(v, 3), true),
    figure("theta", "Theta", "Price change for a day passing", |v| fixed(v, 3), true),
    figure("gamma", "Gamma", "Delta’s change for a $1 move", |v| fixed(v, 4), true),
    figure("delta", "Delta", "Price change for a $1 move", |v| fixed(v, 2), true),
    figure("iv", "IV", "Implied volatility", share, true),
    figure("last", "Last", "Latest trade, 15 minutes late", |v| fixed(v, 2), false),
    figure("bid", "Bid", "Indicative bid. Press one to sell it in your strategy", |v| fixed(v, 2), false),
    figure("ask", "Ask", "Indicative ask. Press one to buy it in your strategy", |v| fixed(v, 2), false),
];
/// The puts mirror the calls, with bid before ask on both sides.
const PUTS: [usize; 10] = [8, 9, 7, 6, 5, 4, 3, 2, 1, 0];
const CALLS: [usize; 10] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
/// One side alone, in a narrow window.
const ALONE: [usize; 10] = [8, 9, 7, 6, 5, 1, 0, 3, 4, 2];

impl Quoted {
    pub fn volatility(&self) -> f64 {
        self.figures[6]
    }

    pub fn last(&self) -> f64 {
        self.figures[7]
    }

    pub fn bid(&self) -> f64 {
        self.figures[BID]
    }

    pub fn ask(&self) -> f64 {
        self.figures[ASK]
    }
}

/// Where the prices are among the figures. A press on one adds it to the strategy.
const BID: usize = 8;
const ASK: usize = 9;

impl Chain {
    pub fn strikes(&self) -> Vec<f64> {
        self.rows.iter().map(|r| r.strike).collect()
    }

    pub fn quoted(&self, strike: f64, is_put: bool) -> Option<&Quoted> {
        let own = self.rows.iter().find(|r| r.strike == strike)?;
        if is_put { own.put.as_ref() } else { own.call.as_ref() }
    }

    /// The volatility known nearest to a strike.
    pub fn nearest_volatility(&self, strike: f64, is_put: bool) -> Option<f64> {
        let known = |r: &ChainRow| {
            let side = if is_put { r.put.as_ref() } else { r.call.as_ref() };
            side.map(Quoted::volatility).filter(|v| *v > 0.0).map(|v| ((r.strike - strike).abs(), v))
        };
        self.rows.iter().filter_map(known).min_by(|a, b| a.0.total_cmp(&b.0)).map(|(_, v)| v)
    }

    fn read(v: &Json) -> Chain {
        let side = |v: &Json| {
            (!v.is_null()).then(|| Quoted {
                figures: FIGURES.each_ref().map(|f| v.get(f.key).number().unwrap_or(f64::NAN)),
                is_computed: v.get("computed").bool() == Some(true),
            })
        };
        let row = |r: &Json| {
            Some(ChainRow { strike: r.get("strike").number()?, call: side(r.get("call")), put: side(r.get("put")) })
        };
        let word = |key: &str| v.get(key).text().map(str::to_string);
        let rows: Vec<ChainRow> = v.get("rows").list().iter().filter_map(row).collect();
        Chain {
            expiries: v.get("expiries").list().iter().filter_map(|d| Some(d.text()?.to_string())).collect(),
            expiry: word("expiry"),
            pain: max_pain(&rows),
            rows: Arc::new(rows),
            session: word("session"),
            interest_day: word("openInterestDay"),
        }
    }
}

/// So many strikes on each side of the price, from one up to before another. None for all of them.
fn near(strikes: &[f64], price: Option<f64>, each: usize) -> (usize, usize) {
    match price {
        Some(price) if each > 0 => {
            let middle = strikes.partition_point(|s| *s <= price);
            (middle.saturating_sub(each), (middle + each).min(strikes.len()))
        }
        _ => (0, strikes.len()),
    }
}

/// What was told lately, by what was asked for.
struct Held<T>(HashMap<(String, String), (Time, Arc<T>)>);

impl<T> Default for Held<T> {
    fn default() -> Held<T> {
        Held(HashMap::new())
    }
}

impl<T> Held<T> {
    fn get(&self, symbol: &str, what: &str) -> Option<Arc<T>> {
        self.0.get(&(symbol.to_string(), what.to_string())).map(|h| h.1.clone())
    }

    fn is_fresh(&self, symbol: &str, what: &str) -> bool {
        self.0.get(&(symbol.to_string(), what.to_string())).is_some_and(|h| now() - h.0 < FRESH)
    }

    fn put(&mut self, symbol: &str, what: &str, value: Arc<T>) {
        self.0.insert((symbol.to_string(), what.to_string()), (now(), value));
        if self.0.len() > KEPT
            && let Some(oldest) = self.0.iter().min_by_key(|(_, h)| h.0).map(|(key, _)| key.clone())
        {
            self.0.remove(&oldest);
        }
    }
}

#[derive(Default)]
pub struct OptionsHeld {
    chains: Held<Chain>,
    outlooks: Held<Outlook>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Tab {
    Chain,
    Move,
    Strikes,
    Strategy,
}

const TABS: [Tab; 4] = [Tab::Chain, Tab::Move, Tab::Strikes, Tab::Strategy];

pub struct OptionsDialog {
    pane: u64,
    symbol: String,
    tab: Tab,
    expiry: Option<String>,
    each: usize,
    is_put: bool,
    problem: Option<String>,
    /// What was put in the middle last.
    centred: String,
    strategy: StrategyForm,
}

const USUAL: Overlay =
    Overlay { shows_move: false, shows_strikes: false, metric: Metric::Volume, horizon: 30, deviations: 1 };

pub fn short_day(day: &str, has_year: bool) -> String {
    let t = Date::parse(day).map(Date::start);
    let pattern = if has_year { "MMM d, yyyy" } else { "MMM d" };
    t.map_or(day.to_string(), |t| format_time(t, pattern, &Zone::Fixed(0)))
}

fn capital(words: &str) -> String {
    let mut letters = words.chars();
    letters.next().map_or(String::new(), |c| c.to_uppercase().chain(letters).collect())
}

/// Where the cells of a row are, and what they show.
struct Cells {
    words: Vec<String>,
    aligns: Vec<Align>,
}

/// A line across a table with the price on it.
fn price_line(p: &Palette, price: f64) -> View {
    let (accent, back, front) = (p.accent, p.text, p.back);
    drawing(move |c: &mut Canvas, area: Rect, _| {
        let y = area.y + area.h / 2.0;
        c.fill_with(accent);
        c.rect(area.x, y.round(), area.w, 1.0);
        c.save();
        c.pen.font = Font { face: Face::Figures, ..Font::new(11.0) };
        (c.pen.align, c.pen.baseline) = (Align::Center, Baseline::Middle);
        let words = fixed(price, 2);
        let width = c.width_of(&words) + 16.0;
        let middle = area.x + area.w / 2.0;
        c.fill_with(back);
        c.begin();
        c.round_rect(middle - width / 2.0, y - 9.0, width, 18.0, 9.0);
        c.fill();
        c.fill_with(front);
        c.write(&words, middle, y);
        c.restore();
    })
    .height(ROW)
}

const STRIKE: f64 = 64.0;

const PAIN: &str = "Max pain is the price at which these options would pay their holders the least, from open interest";

/// How many calls and puts are open at a strike.
fn interest(own: &ChainRow) -> (f64, f64) {
    let count = |side: &Option<Quoted>| side.as_ref().map_or(0.0, |s| s.figures[0]);
    let known = |v: f64| if v.is_nan() { 0.0 } else { v };
    (known(count(&own.call)), known(count(&own.put)))
}

/// The price at which the options expiring together would pay out the least.
fn max_pain(rows: &[ChainRow]) -> Option<f64> {
    let open: Vec<(f64, f64, f64)> = rows.iter().map(|r| (r.strike, interest(r).0, interest(r).1)).collect();
    if open.iter().all(|(_, calls, puts)| calls + puts == 0.0) {
        return None;
    }
    let paid = |at: f64| -> f64 {
        open.iter().map(|(strike, calls, puts)| calls * (at - strike).max(0.0) + puts * (strike - at).max(0.0)).sum()
    };
    let mut best: Option<(f64, f64)> = None;
    for (strike, ..) in &open {
        let paid = paid(*strike);
        if best.is_none_or(|(_, least)| paid < least) {
            best = Some((*strike, paid));
        }
    }
    best.map(|(strike, _)| strike)
}

fn interest_summary(rows: &[ChainRow], pain: Option<f64>, price: Option<f64>) -> Option<String> {
    let pain = pain?;
    let (calls, puts) = rows.iter().map(interest).fold((0.0, 0.0), |sum, own| (sum.0 + own.0, sum.1 + own.1));
    let away = price.filter(|p| *p > 0.0).map(|price| pain / price - 1.0);
    let away = away.map_or(String::new(), |v| {
        format!(" ({}{}% from the price)", if v < 0.0 { "−" } else { "+" }, fixed(v.abs() * 100.0, 1))
    });
    let ratio =
        if calls > 0.0 { format!(" · Put/call open interest {}", fixed(puts / calls, 2)) } else { String::new() };
    Some(format!("Max pain {}{away}{ratio}", fixed(pain, 2)))
}

/// A row of the chain. `sides` are the calls and the puts, or just one of them after the strike.
fn chain_row(p: &Palette, own: &ChainRow, price: Option<f64>, only: Option<bool>, is_pain: bool, expiry: &str) -> View {
    let is_call_in = price.is_some_and(|price| own.strike < price);
    let is_put_in = price.is_some_and(|price| own.strike > price);
    let side = |side: &Option<Quoted>, order: &[usize; 10]| -> Vec<(String, bool)> {
        let one = |k: &usize| {
            let v = side.as_ref().map_or(f64::NAN, |s| s.figures[*k]);
            let is_own = side.as_ref().is_some_and(|s| s.is_computed) && FIGURES[*k].is_greek;
            (if v.is_nan() { "—".to_string() } else { (FIGURES[*k].words)(v) }, is_own)
        };
        order.iter().map(one).collect()
    };
    let (before, after) = match only {
        Some(true) => (Vec::new(), side(&own.put, &ALONE)),
        Some(false) => (Vec::new(), side(&own.call, &ALONE)),
        None => (side(&own.call, &CALLS), side(&own.put, &PUTS)),
    };
    let after_in = if only == Some(false) { is_call_in } else { is_put_in };
    let strike = number_text(own.strike);
    let p = *p;
    let draw = move |c: &mut Canvas, area: Rect, pointer: Option<(f64, f64)>| {
        let is_over = pointer.is_some();
        let cells = (before.len() + after.len()) as f64;
        let width = (area.w - STRIKE) / cells;
        let middle = area.x + before.len() as f64 * width;
        c.fill_with(p.active);
        if is_call_in && !before.is_empty() {
            c.rect(area.x, area.y, middle - area.x, area.h);
        }
        if after_in {
            c.rect(middle + STRIKE, area.y, area.right() - middle - STRIKE, area.h);
        }
        if is_over {
            c.fill_with(p.hover);
            c.rect(area.x, area.y, area.w, area.h);
        }
        c.save();
        c.pen.font = Font { face: Face::Figures, ..Font::new(12.0) };
        (c.pen.align, c.pen.baseline) = (Align::Right, Baseline::Middle);
        let y = area.y + area.h / 2.0;
        for (all, from) in [(&before, area.x), (&after, middle + STRIKE)] {
            for (k, (words, is_own)) in all.iter().enumerate() {
                c.fill_with(if words == "—" {
                    p.muted.faded(0.5)
                } else if *is_own {
                    p.muted
                } else {
                    p.text
                });
                c.write(words, from + (k + 1) as f64 * width - 6.0, y);
            }
        }
        if is_pain {
            (c.pen.stroke, c.pen.width) = (p.text, 1.0);
            c.stroke_rect(middle + 0.5, area.y + 0.5, STRIKE - 1.0, area.h - 1.0);
        }
        c.pen.font.weight = Weight::Bold;
        c.pen.align = Align::Center;
        c.fill_with(p.text);
        c.write(&strike, middle + STRIKE / 2.0, y);
        c.restore();
    };
    let orders = match only {
        Some(is_put) => vec![(is_put, ALONE)],
        None => vec![(false, CALLS), (true, PUTS)],
    };
    let (strike, expiry) = (own.strike, expiry.to_string());
    let has = [&own.call, &own.put].map(|q| q.as_ref().map(|q| [q.bid(), q.ask()].map(f64::is_finite)));
    let own = drawing(draw).height(ROW);
    own.drag(move |d| {
        let width = (d.area.w - STRIKE) / (orders.len() * 10) as f64;
        let half = if orders.len() > 1 { 10.0 * width } else { 0.0 };
        let k = if d.x < half {
            (d.x / width) as usize
        } else {
            10 * (orders.len() - 1) + ((d.x - half - STRIKE) / width) as usize
        };
        let is_strike = d.x >= half && d.x < half + STRIKE;
        let (is_put, order) = orders.get(k / 10)?;
        let place = [BID, ASK].iter().position(|own| *own == order[k % 10]);
        let place = place.filter(|k| has[usize::from(*is_put)].is_some_and(|q| q[*k]))?;
        let (is_put, expiry) = (*is_put, expiry.clone());
        let is_click = d.phase == DragPhase::Click && !is_strike;
        is_click.then(|| act(move |app: &mut App| app.pick_option(&expiry, strike, is_put, place == 1)))
    })
}

/// A strike with how much of its calls and puts there is.
fn strike_row(p: &Palette, own: &Strike, metric: Metric, most: f64) -> View {
    let ((calls, puts), strike, p) = (own.totals(metric), number_text(own.price), *p);
    let draw = move |c: &mut Canvas, area: Rect, _: Option<(f64, f64)>| {
        const MIDDLE: f64 = 72.0;
        let side = (area.w - MIDDLE) / 2.0;
        let (left, right, y) = (area.x + side, area.x + side + MIDDLE, area.y + area.h / 2.0);
        c.fill_with(tickr_base::color::Color::rgb(0x2962ff).faded(0.4));
        c.rect(left - calls / most * side, area.y + 2.0, calls / most * side, area.h - 4.0);
        c.fill_with(tickr_base::color::Color::rgb(0xf23645).faded(0.4));
        c.rect(right, area.y + 2.0, puts / most * side, area.h - 4.0);
        c.save();
        c.pen.font = Font { face: Face::Figures, ..Font::new(12.0) };
        (c.pen.align, c.pen.baseline) = (Align::Right, Baseline::Middle);
        c.fill_with(p.text);
        c.write(&count(calls), left - 6.0, y);
        c.pen.align = Align::Left;
        c.write(&count(puts), right + 6.0, y);
        (c.pen.align, c.pen.font.weight) = (Align::Center, Weight::Bold);
        c.write(&strike, area.x + area.w / 2.0, y);
        c.restore();
    };
    drawing(draw).height(ROW)
}

/// A row of words in columns of the same width.
fn table_row(p: &Palette, cells: Cells, is_head: bool, is_own: bool) -> View {
    let last = cells.words.len() - 1;
    let cell = |(k, (words, align)): (usize, (String, Align))| {
        let own = text(words).grow();
        let own = if align == Align::Right { own.to_right() } else { own };
        let own = if k == 0 && !is_head { own.bold() } else { own };
        if k == last && is_own { own.color(p.muted) } else { own }
    };
    let own = row().height(ROW).pad_xy(16.0, 0.0).gap(6.0).size(12.0).figures();
    let own = own.children(cells.words.into_iter().zip(cells.aligns).enumerate().map(cell));
    if is_head { own.color(p.muted).bold() } else { own.hover_back(p.hover) }
}

impl OptionsDialog {
    fn overlay(&self, app: &App) -> Overlay {
        app.pane(self.pane).and_then(|p| p.settings.options).unwrap_or(USUAL)
    }

    fn chain(&self, app: &App) -> Option<Arc<Chain>> {
        app.options.chains.get(&self.symbol, self.expiry.as_deref().unwrap_or(""))
    }

    fn outlook(&self, app: &App) -> Option<Arc<Outlook>> {
        app.options.outlooks.get(&self.symbol, &self.overlay(app).horizon.to_string())
    }

    fn told(&self, session: Option<&String>, interest: Option<&String>, has_own: bool) -> String {
        let volume = session.map(|d| format!("volume from {}", short_day(d, false)));
        let interest = interest.map(|d| format!("open interest counted {}", short_day(d, false)));
        let dates: Vec<String> = volume.into_iter().chain(interest).collect();
        let dates = if dates.is_empty() { String::new() } else { format!(" {}.", capital(&dates.join(", "))) };
        const OWN: &str = " Volatility and greeks in grey are worked out by tickr (Black-Scholes, from the middle of the quote): Alpaca has none on the day options expire.";
        let problem = self.problem.as_ref().map(|e| format!("Couldn’t refresh: {e} ")).unwrap_or_default();
        format!("{problem}{NOTE}{dates}{}", if has_own { OWN } else { "" })
    }

    fn empty(&self, p: &Palette, words: &str) -> View {
        let words = self.problem.clone().unwrap_or(words.to_string());
        column().grow().pad_xy(16.0, 40.0).child(text(words).flows().color(p.muted).to_middle())
    }

    fn chain_view(&self, app: &App) -> (View, View, String) {
        let p = &app.palette;
        let Some(chain) = self.chain(app) else {
            return (row(), self.empty(p, "Loading the chain…"), self.told(None, None, false));
        };
        let has_own = chain.rows.iter().flat_map(|r| [&r.call, &r.put]).flatten().any(|s| s.is_computed);
        let told = self.told(chain.session.as_ref(), chain.interest_day.as_ref(), has_own);
        if chain.expiry.is_none() {
            return (row(), self.empty(p, "No options are listed on this stock."), told);
        }
        let time = now();
        let year = Date::of(time).year.to_string();
        let day = |d: &String| {
            let is_on = Some(d) == chain.expiry.as_ref();
            let left = expiry_time(d).map_or(0, |at| days_to(at, time));
            let own = row().height(28.0).pad_xy(8.0, 0.0).gap(4.0).round(6.0).size(12.0);
            let own = if is_on { own.back(p.active) } else { own.color(p.muted).hover_color(p.text) };
            let chosen = d.clone();
            own.child(text(short_day(d, !d.starts_with(&year))).bold())
                .child(text(format!("{left}d")).size(11.0).color(p.muted))
                .press(act(move |app| {
                    app.with(|own: &mut OptionsDialog, app| {
                        own.expiry = Some(chosen.clone());
                        own.problem = None;
                        own.load(app, false);
                    });
                }))
        };
        let days = scroll_across("options:days", row().children(chain.expiries.iter().map(day)));
        let is_narrow = app.size.0 < 820.0;
        let sides = is_narrow.then(|| {
            tabs(p, &["Calls", "Puts"], usize::from(self.is_put), |app, k| {
                app.with(|own: &mut OptionsDialog, _| own.is_put = k == 1);
            })
        });
        let each = vec![(10, "±10".to_string()), (20, "±20".to_string()), (0, "All".to_string())];
        let each = select(p, "options:each", each, &self.each, |app, each| {
            app.with(|own: &mut OptionsDialog, app| {
                (own.each, own.centred) = (each, String::new());
                own.centre(app);
            });
        });
        let each = named(p, "Strikes", each);
        let controls = column().gap(4.0).child(days).child(row().gap(16.0).maybe(sides).child(each));
        let price = app.pane(self.pane).and_then(|p| p.last_price());
        let pain = chain.pain;
        let summary = interest_summary(&chain.rows, pain, price);
        let controls = controls.maybe(summary.map(|s| text(s).size(12.0).color(p.muted).hint(PAIN)));
        let strikes: Vec<f64> = chain.rows.iter().map(|r| r.strike).collect();
        let (from, to) = near(&strikes, price, self.each);
        let line = price.map(|price| strikes[from..to].partition_point(|s| *s <= price));
        let line = line.filter(|k| *k < to - from);
        let only = is_narrow.then_some(self.is_put);
        let (rows, palette, expiry) = (chain.rows.clone(), *p, chain.expiry.clone().unwrap_or_default());
        let make = move |k: usize| match (line, price) {
            (Some(at), Some(price)) if k == at => price_line(&palette, price),
            _ => {
                let own = &rows[from + k - usize::from(line.is_some_and(|at| k > at))];
                chain_row(&palette, own, price, only, pain == Some(own.strike), &expiry)
            }
        };
        let count = to - from + usize::from(line.is_some());
        let head = |order: &[usize; 10]| -> Vec<View> {
            let one = |k: &usize| text(FIGURES[*k].label).to_right().grow().hint(FIGURES[*k].hint);
            order.iter().map(|k| row().grow().pads(0.0, 6.0, 0.0, 0.0).child(one(k))).collect()
        };
        let strike = text("Strike").to_middle().width(STRIKE);
        let labels = row().height(ROW).size(12.0).bold().color(p.muted);
        let labels = if is_narrow {
            labels.child(row().children(head(&ALONE)).grow()).child(strike)
        } else {
            labels.children(head(&CALLS)).child(strike).children(head(&PUTS))
        };
        let above = (!is_narrow).then(|| {
            let side = |name| text(name).bold().to_middle().grow();
            row().height(ROW).size(12.0).child(side("Calls")).child(row().width(STRIKE)).child(side("Puts"))
        });
        // Leaves the scroll bar its room.
        let table = || column().pads(0.0, 8.0, 0.0, 0.0);
        let head = table().line_below(p.border).maybe(above).child(labels);
        let body = column().grow().child(head).child(scroll(BODY, table().child(list(count, ROW, make))).grow());
        (controls, body, told)
    }

    fn outlook_view(&self, app: &App) -> (View, View, String) {
        let p = &app.palette;
        let overlay = self.overlay(app);
        let outlook = self.outlook(app);
        let is_move = self.tab == Tab::Move;
        let has_own = is_move && outlook.as_ref().is_some_and(|o| o.swings.iter().any(|s| s.is_computed));
        let of = |day: fn(&Outlook) -> &Option<String>| outlook.as_ref().and_then(|o| day(o).as_ref());
        let told = self.told(of(|o| &o.session), of(|o| &o.interest_day), has_own);
        let change = |app: &mut App, change: &dyn Fn(&mut Overlay)| {
            app.with(|own: &mut OptionsDialog, app| {
                let mut overlay = own.overlay(app);
                change(&mut overlay);
                let id = own.pane;
                if let Some(pane) = app.pane_mut(id) {
                    pane.settings.options = Some(overlay);
                }
                app.persist();
                app.sync_options(id);
                own.load(app, false);
            });
        };
        let all = HORIZONS.iter().copied().zip(HORIZON_NAMES.map(str::to_string)).collect();
        let horizon = select(p, "options:horizon", all, &overlay.horizon, move |app, horizon| {
            change(app, &|o| o.horizon = horizon);
        });
        let horizon = named(p, "Expiring within", horizon);
        let controls = if is_move {
            let all = (1..=3).map(|n: i64| (n, n.to_string())).collect();
            let deviations = select(p, "options:deviations", all, &overlay.deviations, move |app, n| {
                change(app, &|o| o.deviations = n);
            });
            let drawn = check(p, "Draw on the chart", overlay.shows_move, move |app, is_on| {
                change(app, &|o| o.shows_move = is_on);
            });
            let odds = ["68%", "95%", "99.7%"][(overlay.deviations - 1).clamp(0, 2) as usize];
            let times = if overlay.deviations > 1 { format!(" × {}", overlay.deviations) } else { String::new() };
            let about = format!(
                "Where options price {} to be by each expiration, about {odds} of the time: price × implied volatility × √(days ÷ 365){times}.",
                ticker_of(&self.symbol)
            );
            let line = row().gap(16.0).child(horizon).child(named(p, "Standard deviations", deviations)).child(drawn);
            column().gap(6.0).child(line).child(note(p, about))
        } else {
            let all = vec![(Metric::Volume, "Volume".to_string()), (Metric::Interest, "Open interest".to_string())];
            let metric = select(p, "options:metric", all, &overlay.metric, move |app, metric| {
                change(app, &|o| o.metric = metric);
            });
            let drawn = check(p, "Draw on the chart", overlay.shows_strikes, move |app, is_on| {
                change(app, &|o| o.shows_strikes = is_on);
            });
            column().child(row().gap(16.0).child(horizon).child(named(p, "Show", metric)).child(drawn))
        };
        let price = app.pane(self.pane).and_then(|p| p.last_price());
        let body = match (outlook, price) {
            (Some(o), _) if o.swings.is_empty() && o.strikes.is_empty() => {
                self.empty(p, "No options expire in that time.")
            }
            (Some(o), Some(price)) if is_move => self.moves(p, &o, price, overlay.deviations),
            (Some(o), Some(price)) => strikes_view(p, &o, price, overlay.metric),
            _ => self.empty(p, "Loading…"),
        };
        (controls, body, told)
    }

    fn moves(&self, p: &Palette, o: &Outlook, price: f64, deviations: i64) -> View {
        const LABELS: [&str; 7] = ["Expires", "Days", "Low", "High", "Move", "Move %", "IV"];
        let aligns = || (0..7).map(|k| if k == 0 { Align::Left } else { Align::Right }).collect::<Vec<Align>>();
        let time = now();
        let head = Cells { words: LABELS.map(str::to_string).to_vec(), aligns: aligns() };
        let line = |e: tickr_chart::options::Expected| {
            let by = price * e.share;
            let words = vec![
                short_day(&e.expiry, true),
                days_to(e.at, time).to_string(),
                fixed(price - by, 2),
                fixed(price + by, 2),
                format!("±{}", fixed(by, 2)),
                format!("±{}", share(e.share)),
                share(e.volatility),
            ];
            table_row(p, Cells { words, aligns: aligns() }, false, e.is_computed)
        };
        let rows = expected(o, deviations as f64, time).into_iter().map(line);
        let head = table_row(p, head, true, false).line_below(p.border);
        column().grow().child(head).child(scroll(BODY, column().children(rows)).grow())
    }

    /// Asks for what the open tab shows, unless it is here and fresh.
    fn load(&mut self, app: &mut App, is_background: bool) {
        app.after("options:open", REFRESH, |app| {
            app.with(|own: &mut OptionsDialog, app| own.load(app, true));
        });
        self.centre(app);
        let symbol = self.symbol.clone();
        if self.tab == Tab::Strategy {
            self.load_quotes(app, is_background);
            return;
        }
        if self.tab == Tab::Chain {
            app.load_chain(symbol, self.expiry.clone(), is_background);
            return;
        }
        let price = app.pane(self.pane).and_then(|p| p.last_price());
        if let Some(price) = price {
            let horizon = self.overlay(app).horizon;
            app.load_outlook(symbol, horizon, price, is_background, |app, done| {
                app.with(|own: &mut OptionsDialog, app| own.loaded(app, done.err()));
            });
        }
    }

    /// Asks for the quotes the strategy needs. The first of them tell which expirations there are.
    fn load_quotes(&mut self, app: &mut App, is_background: bool) {
        app.load_chain(self.symbol.clone(), None, is_background);
        if let Some(chain) = app.held_chain(&self.symbol, "") {
            self.strategy.choose(&chain);
        }
        for day in self.strategy.expiries() {
            app.load_chain(self.symbol.clone(), Some(day), is_background);
        }
    }

    fn strategy_view(&self, app: &App) -> (View, View, String) {
        let p = &app.palette;
        let chain = app.held_chain(&self.symbol, "");
        let told = self.told(
            chain.as_ref().and_then(|c| c.session.as_ref()),
            chain.as_ref().and_then(|c| c.interest_day.as_ref()),
            false,
        );
        match chain {
            Some(chain) if chain.expiry.is_none() => {
                (row(), self.empty(p, "No options are listed on this stock."), told)
            }
            Some(_) => (row(), self.strategy.view(app, &self.symbol), told),
            None => (row(), self.empty(p, "Loading the chain…"), told),
        }
    }

    fn loaded(&mut self, app: &mut App, problem: Option<String>) {
        self.problem = problem;
        self.centre(app);
    }

    /// Brings the price in the middle, once for each thing that is shown.
    fn centre(&mut self, app: &mut App) {
        let price = app.pane(self.pane).and_then(|p| p.last_price());
        if self.tab == Tab::Strategy {
            return;
        }
        let (what, at) = if self.tab == Tab::Chain {
            let Some(chain) = self.chain(app) else { return };
            let strikes: Vec<f64> = chain.rows.iter().map(|r| r.strike).collect();
            let (from, to) = near(&strikes, price, self.each);
            let at = price.map_or(0, |price| strikes[from..to].partition_point(|s| *s <= price));
            (chain.expiry.clone().unwrap_or_default(), at)
        } else {
            let Some(o) = self.outlook(app) else { return };
            let at = price.map_or(0, |price| o.strikes.iter().filter(|s| s.price >= price).count());
            (format!("{:?}|{}", self.tab, self.overlay(app).horizon), if self.tab == Tab::Move { 0 } else { at })
        };
        if self.centred != what {
            self.centred = what;
            let height = height_of(app) - 220.0;
            app.wants.push(Want::ScrollTo(BODY, (at as f64 * ROW - height / 2.0).max(0.0)));
        }
    }
}

fn strikes_view(p: &Palette, o: &Outlook, price: f64, metric: Metric) -> View {
    let totals = |s: &Strike| s.totals(metric);
    let most = o.strikes.iter().map(|s| totals(s).0.max(totals(s).1)).fold(1.0, f64::max);
    let strikes: Rc<Vec<Strike>> = Rc::new(o.strikes.iter().rev().copied().collect());
    let above = strikes.partition_point(|s| s.price >= price);
    let line = (above < strikes.len()).then_some(above);
    let count = strikes.len() + usize::from(line.is_some());
    let palette = *p;
    let make = move |k: usize| match line {
        Some(at) if k == at => price_line(&palette, price),
        _ => strike_row(&palette, &strikes[k - usize::from(line.is_some_and(|at| k > at))], metric, most),
    };
    let head = row().height(ROW).size(12.0).bold().color(p.muted).line_below(p.border).gap(6.0);
    let head = head.child(text("Calls").to_right().grow()).child(text("Strike").to_middle().width(60.0));
    let head = head.child(text("Puts").grow());
    column().grow().child(head).child(scroll(BODY, column().child(list(count, ROW, make))).grow())
}

fn height_of(app: &App) -> f64 {
    (app.size.1 * 0.92).min(800.0)
}

impl Dialog for OptionsDialog {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let (controls, body, told) = match self.tab {
            Tab::Chain => self.chain_view(app),
            Tab::Strategy => self.strategy_view(app),
            Tab::Move | Tab::Strikes => self.outlook_view(app),
        };
        let count = self.strategy.count();
        let last = if count > 0 { format!("Strategy ({count})") } else { "Strategy".to_string() };
        let chosen = TABS.iter().position(|t| *t == self.tab).unwrap_or(0);
        let views = tabs(p, &["Chain", "Expected move", "By strike", &last], chosen, |app, k| {
            app.with(|own: &mut OptionsDialog, app| {
                (own.tab, own.problem) = (TABS[k], None);
                own.load(app, false);
            });
        });
        let close = button(p, "Close", act(App::close_dialog)).ring(p.border);
        let foot = row().gap(8.0).pad_xy(16.0, 10.0).line_above(p.border);
        let foot = foot.child(column().grow().shrink().child(note(p, told))).child(close);
        dialog(p, (app.size.0 - 32.0).min(1240.0))
            .height(height_of(app))
            .child(row().pads(14.0, 16.0, 4.0, 16.0).child(title(format!("{} options", ticker_of(&self.symbol)))))
            .child(row().pad_xy(8.0, 0.0).child(views))
            .child(column().pads(4.0, 16.0, 8.0, 16.0).line_below(p.border).child(controls))
            .child(body)
            .child(foot)
    }

    fn top(&self) -> Option<f64> {
        Some(32.0)
    }

    fn closed(&mut self, app: &mut App) {
        app.cancel_timer("options:open");
    }
}

impl App {
    pub fn open_options(&mut self, id: u64) {
        let Some(symbol) = self.pane(id).map(|p| p.settings.symbol.clone()) else { return };
        let (expiry, problem, centred) = (None, None, String::new());
        let strategy = StrategyForm::load(&self.store, &symbol);
        self.open(OptionsDialog {
            pane: id,
            strategy,
            symbol,
            tab: Tab::Chain,
            expiry,
            each: 20,
            is_put: false,
            problem,
            centred,
        });
        self.with(|own: &mut OptionsDialog, app| own.load(app, false));
    }

    pub fn held_chain(&self, symbol: &str, expiry: &str) -> Option<Arc<Chain>> {
        self.options.chains.get(symbol, expiry)
    }

    /// Works on the strategy in the open window, and then loads the quotes it needs.
    pub fn with_strategy<T>(&mut self, job: impl FnOnce(&mut StrategyForm, &mut App, &str) -> T) -> Option<T> {
        self.with(|own: &mut OptionsDialog, app| {
            let done = job(&mut own.strategy, app, &own.symbol);
            for day in own.strategy.expiries() {
                app.load_chain(own.symbol.clone(), Some(day), false);
            }
            done
        })
    }

    fn load_chain(&mut self, symbol: String, expiry: Option<String>, is_background: bool) {
        let what = expiry.clone().unwrap_or_default();
        if self.options.chains.is_fresh(&symbol, &what) {
            return;
        }
        let (markets, asked) = (self.markets.clone(), symbol.clone());
        let find = move || {
            let ticker = ticker_of(&asked);
            let mut pairs = vec![("symbol", ticker.as_ref())];
            pairs.extend(expiry.as_deref().map(|d| ("expiry", d)));
            pairs.extend(is_background.then_some(("background", "1")));
            markets.options("chain", &pairs).map(|v| v.map(|v| Arc::new(Chain::read(&v)))).map_err(|e| e.message)
        };
        self.mail.ask(find, move |app, found: Result<Option<Arc<Chain>>, String>| {
            let problem = found.as_ref().err().cloned();
            if let Ok(Some(chain)) = found {
                let own = chain.expiry.clone().unwrap_or_default();
                app.options.chains.put(&symbol, &own, chain.clone());
                app.options.chains.put(&symbol, &what, chain.clone());
            }
            app.with(|own: &mut OptionsDialog, app| {
                if own.symbol == symbol && own.tab == Tab::Strategy {
                    let is_first = what.is_empty() && problem.is_none();
                    own.problem = problem;
                    if is_first {
                        own.load_quotes(app, false);
                    }
                } else if own.symbol == symbol && own.expiry.as_deref().unwrap_or("") == what {
                    own.loaded(app, problem);
                }
            });
        });
    }

    fn load_outlook(
        &mut self,
        symbol: String,
        horizon: i64,
        price: f64,
        is_background: bool,
        then: impl FnOnce(&mut App, Result<(), String>) + Send + 'static,
    ) {
        let what = horizon.to_string();
        if self.options.outlooks.is_fresh(&symbol, &what) {
            return then(self, Ok(()));
        }
        let (markets, asked, days) = (self.markets.clone(), symbol.clone(), what.clone());
        let find = move || {
            let (ticker, price) = (ticker_of(&asked), number_text(price));
            let mut pairs = vec![("symbol", ticker.as_ref()), ("horizon", days.as_str()), ("price", price.as_str())];
            pairs.extend(is_background.then_some(("background", "1")));
            markets.options("outlook", &pairs).map(|v| v.map(|v| Arc::new(Outlook::read(&v)))).map_err(|e| e.message)
        };
        self.mail.ask(find, move |app, found: Result<Option<Arc<Outlook>>, String>| {
            let done = found.map(|found| {
                if let Some(outlook) = found {
                    app.options.outlooks.put(&symbol, &what, outlook);
                }
            });
            then(app, done);
        });
    }

    /// Lays over a chart what is wanted of its options, or takes it away.
    pub fn sync_options(&mut self, id: u64) {
        self.sync_options_again(id, false);
        if self.panes.iter().any(|p| p.settings.options.is_some()) && !self.has_timer("options:layers") {
            self.after("options:layers", REFRESH_LAYERS, |app| {
                let ids: Vec<u64> = app.panes.iter().map(|p| p.id).collect();
                ids.into_iter().for_each(|id| app.sync_options_again(id, true));
                app.sync_options(app.active_id());
            });
        }
    }

    fn sync_options_again(&mut self, id: u64, is_again: bool) {
        let Some(pane) = self.pane_mut(id) else { return };
        let symbol = pane.settings.symbol.clone();
        let wanted = pane.settings.options.filter(|o| o.shows_move || o.shows_strikes);
        let is_usual = market_of(&symbol) == Market::Us && !pane.is_replaying();
        let (Some(overlay), Some(price), true) = (wanted, pane.last_price(), is_usual) else {
            pane.chart.set_options(None, true);
            return;
        };
        let turn = pane.turn;
        if !is_again {
            self.lay_options(id, &symbol, overlay);
        }
        self.load_outlook(symbol.clone(), overlay.horizon, price, is_again, move |app, done| {
            let is_same = app.at_turn(id, turn).is_some_and(|p| p.settings.options == Some(overlay));
            if done.is_ok() && is_same {
                app.lay_options(id, &symbol, overlay);
            }
        });
    }

    fn lay_options(&mut self, id: u64, symbol: &str, overlay: Overlay) {
        let outlook = self.options.outlooks.get(symbol, &overlay.horizon.to_string());
        let layer = outlook.map(|o| OptionsLayer::new((*o).clone(), overlay));
        let Some(pane) = self.pane_mut(id) else { return };
        let before = pane.chart.options_ahead();
        pane.chart.set_options(layer.clone(), false);
        let ahead = pane.chart.options_ahead();
        if ahead > before || ahead == 0.0 && before > 0.0 {
            pane.chart.set_options(layer, true);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn max_pain_is_the_strike_that_pays_holders_the_least() {
        let side = |open: f64| {
            let mut figures = [f64::NAN; 10];
            figures[0] = open;
            Some(Quoted { figures, is_computed: false })
        };
        let row = |strike: f64, calls: f64, puts: f64| ChainRow { strike, call: side(calls), put: side(puts) };
        let rows = [row(90.0, 10.0, 5.0), row(100.0, 5.0, 10.0), row(110.0, 40.0, 30.0)];
        assert_eq!(max_pain(&rows), Some(110.0));
        assert_eq!(max_pain(&[row(90.0, 100.0, 0.0), row(100.0, 0.0, 0.0), row(110.0, 0.0, 10.0)]), Some(90.0));
        assert_eq!(max_pain(&[ChainRow { strike: 90.0, call: None, put: side(f64::NAN) }]), None);
        let words = interest_summary(&rows, Some(110.0), Some(100.0));
        assert_eq!(words.as_deref(), Some("Max pain 110.00 (+10.0% from the price) · Put/call open interest 0.82"));
    }

    #[test]
    fn as_many_strikes_are_kept_under_the_price_as_over_it() {
        let many: Vec<f64> = (0..50).map(f64::from).collect();
        assert_eq!(near(&many, Some(20.5), 2), (19, 23));
        assert_eq!((near(&many, Some(20.5), 0), near(&many, None, 2)), ((0, 50), (0, 50)));
        assert_eq!(near(&many, Some(99.0), 2), (48, 50));
    }

    #[test]
    fn a_chain_keeps_what_isnt_known_apart_from_nothing() {
        let v = r#"{"expiries":["2026-12-24"],"expiry":"2026-12-24","rows":[{"strike":95,"call":{"bid":1,"ask":2,"volume":0,"iv":0.25,"computed":true}}],"session":"2026-12-22"}"#;
        let chain = Chain::read(&Json::parse(v).expect("JSON"));
        let call = chain.rows[0].call.as_ref().expect("a call");
        assert!(call.is_computed && call.figures[1] == 0.0 && call.figures[0].is_nan());
        assert_eq!((chain.rows[0].put.is_none(), chain.interest_day.is_none()), (true, true));
        assert_eq!(PUTS.map(|k| FIGURES[k].label)[..2], ["Bid", "Ask"]);
    }
}
