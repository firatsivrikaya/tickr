//! What a strategy did: its figures, how it went by side and by month, and every trade. It can be run on other dates
//! than the chart's.

use crate::act::act;
use crate::app::{App, Dialog, Want, on};
use crate::books::price_text;
use crate::calendar::{DateField, date_field, date_words, today};
use crate::chart_view::summary;
use crate::deep::{Backtest, Done, Stage};
use crate::money::{percent, plain, precise, tone};
use crate::pane::Pane;
use crate::pictures::csv;
use crate::strategy_stats::{
    Bin, SideStats, distribution, drawdowns, monthly, outline, return_of, risk_ratios, side_stats,
};
use crate::widgets::{View, button, dialog, foot, note, primary, tabs, title};
use crate::workbook::{Cell, Sheet, workbook};
use std::rc::Rc;
use std::sync::Arc;
use tickr_base::color::Color;
use tickr_base::date::{DAY, Date, Time, iso_text};
use tickr_base::number::{fixed, grouped, number_text};
use tickr_base::zone::Zone;
use tickr_chart::format::{Clock, format_moment};
use tickr_feed::Unwanted;
use tickr_market::symbol::ticker_of;
use tickr_marks::{Align, Baseline, Canvas, Font};
use tickr_study::report::{Metrics, Report, Side, Trade};
use tickr_ui::{Across, Palette, Rect, column, drawing, list, row, scroll, scroll_across, text};

const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const EQUITY: f64 = 130.0;
const FALLS: f64 = 50.0;
const GAP: f64 = 20.0;
const DISTRIBUTION: f64 = 130.0;
const TRADE: f64 = 40.0;
const BODY: &str = "report:body";
const MOST_BINS: usize = 20;

/// How moments are told: in the chart's zone, as its crosshair does.
#[derive(Clone)]
struct Times {
    zone: Zone,
    interval_ms: Time,
}

impl Times {
    fn words(&self, t: Time) -> String {
        format_moment(t, self.interval_ms, &Clock::new(self.zone.clone()))
    }

    fn month(&self, t: Time) -> i64 {
        let day = self.zone.clock(t).date();
        day.year * 12 + day.month - 1
    }
}

/// A report with all that is worked out from it, once for as long as it is shown.
struct Worked {
    report: Arc<Report>,
    months: Vec<(i64, f64)>,
    sides: [SideStats; 3],
    bins: Vec<Bin>,
    falls: Vec<f64>,
    /// What all trades up to each made.
    totals: Vec<f64>,
}

impl Worked {
    fn new(report: Arc<Report>, times: &Times) -> Worked {
        let all: Vec<&Trade> = report.trades.iter().collect();
        let of = |side: Side| side_stats(&all.iter().copied().filter(|t| t.side == side).collect::<Vec<_>>());
        let mut total = 0.0;
        let add = |t: &Trade| {
            total += t.profit();
            total
        };
        Worked {
            months: monthly(&report.equity, report.metrics.initial_capital, |t| times.month(t)),
            sides: [side_stats(&all), of(Side::Long), of(Side::Short)],
            bins: distribution(&report.trades, MOST_BINS),
            falls: drawdowns(&report.equity, report.metrics.initial_capital),
            totals: report.trades.iter().map(add).collect(),
            report,
        }
    }
}

struct Deep {
    from: Date,
    to: Date,
    note: String,
    worked: Rc<Worked>,
}

struct Running {
    unwanted: Unwanted,
    stage: Stage,
    share: f64,
}

pub struct ReportDialog {
    pane: u64,
    uid: String,
    name: String,
    times: Times,
    on_chart: Rc<Worked>,
    /// Orders are to be filled along smaller bars.
    is_magnified: bool,
    deep: Option<Deep>,
    running: Option<Running>,
    problem: Option<String>,
    from: DateField,
    to: DateField,
    tab: usize,
}

fn ratio(v: f64) -> String {
    match v {
        v if v.is_finite() => fixed(v, 2),
        v if v > 0.0 => "∞".to_string(),
        _ => "—".to_string(),
    }
}

fn amount(v: f64) -> String {
    if v.is_finite() { plain(v) } else { "—".to_string() }
}

fn signed(v: f64) -> String {
    format!("{}{}", if v.is_finite() && v > 0.0 { "+" } else { "" }, amount(v))
}

fn share(v: f64, digits: usize) -> String {
    if v.is_finite() { format!("{}%", fixed(v, digits)) } else { "—".to_string() }
}

fn bars(v: f64) -> String {
    if v.is_finite() { fixed(v, 1) } else { "—".to_string() }
}

fn side_name(t: &Trade) -> &'static str {
    if t.side == Side::Long { "Long" } else { "Short" }
}

fn either<'a>(a: &'a str, b: &'a str) -> &'a str {
    if a.is_empty() { b } else { a }
}

/// How a side's figures are told: their names, and each as words, as a cell and as what colours it.
struct Told {
    label: &'static str,
    of: fn(&SideStats) -> f64,
    as_what: As,
}

#[derive(Clone, Copy)]
enum As {
    Signed,
    Money,
    Lost,
    Ratio,
    Count,
    Bars,
    Share,
}

const fn told(label: &'static str, of: fn(&SideStats) -> f64, as_what: As) -> Told {
    Told { label, of, as_what }
}

const TOLD: [Told; 18] = [
    told("Net profit", |s| s.net_profit, As::Signed),
    told("Gross profit", |s| s.gross_profit, As::Money),
    told("Gross loss", |s| s.gross_loss, As::Lost),
    told("Profit factor", |s| s.profit_factor, As::Ratio),
    told("Commission paid", |s| s.commission, As::Money),
    told("Trades", |s| s.trades as f64, As::Count),
    told("Winning", |s| s.wins as f64, As::Count),
    told("Losing", |s| s.losses as f64, As::Count),
    told("Win rate", |s| s.win_rate, As::Share),
    told("Avg trade", |s| s.average_trade, As::Signed),
    told("Avg win", |s| s.average_win, As::Money),
    told("Avg loss", |s| s.average_loss, As::Lost),
    told("Avg win / avg loss", |s| s.average_win / s.average_loss, As::Ratio),
    told("Largest win", |s| s.largest_win, As::Signed),
    told("Largest loss", |s| s.largest_loss, As::Signed),
    told("Avg bars in trade", |s| s.average_bars, As::Bars),
    told("Avg bars in winners", |s| s.average_bars_won, As::Bars),
    told("Avg bars in losers", |s| s.average_bars_lost, As::Bars),
];

impl Told {
    fn words(&self, s: &SideStats) -> String {
        let v = (self.of)(s);
        match self.as_what {
            As::Signed => signed(v),
            As::Money => amount(v),
            As::Lost => amount(-v),
            As::Ratio => ratio(v),
            As::Count => number_text(v),
            As::Bars => bars(v),
            As::Share => share(v, 1),
        }
    }

    fn cell(&self, s: &SideStats) -> Cell {
        let v = (self.of)(s);
        match self.as_what {
            As::Signed | As::Money => Cell::Money(v),
            As::Lost => Cell::Money(-v),
            As::Share => Cell::Share(v / 100.0),
            _ => Cell::Number(v),
        }
    }
}

/// The report as an Excel workbook.
fn sheets(name: &str, w: &Worked) -> Vec<Sheet> {
    let (r, m) = (&w.report, &w.report.metrics);
    let (sharpe, sortino) = risk_ratios(&w.months, m.risk_free_rate);
    let words = |all: &[&str]| all.iter().map(|s| Cell::from(*s)).collect::<Vec<Cell>>();
    let line = |label: &str, v: Cell| vec![label.into(), v];
    let overview = vec![
        line("Strategy", name.into()),
        line("First bar (UTC)", r.equity.first().map(|p| p.0).into()),
        line("Last bar (UTC)", r.equity.last().map(|p| p.0).into()),
        line("Initial capital", Cell::Money(m.initial_capital)),
        line("Net P/L", Cell::Money(m.net_profit)),
        line("Net P/L %", Cell::Share(m.net_profit_percent / 100.0)),
        line("Open P/L", Cell::Money(m.open_profit)),
        line("Max drawdown", Cell::Money(m.max_drawdown)),
        line("Max drawdown %", Cell::Share(m.max_drawdown_percent / 100.0)),
        line("Sharpe ratio", Cell::Number(sharpe)),
        line("Sortino ratio", Cell::Number(sortino)),
        line("Buy & hold %", Cell::Share(m.buy_and_hold_percent / 100.0)),
        line("Commission paid", Cell::Money(m.commission)),
    ];
    let side = |t: &Told| std::iter::once(t.label.into()).chain(w.sides.iter().map(|s| t.cell(s))).collect();
    let performance = std::iter::once(words(&["", "All", "Long", "Short"])).chain(TOLD.iter().map(side)).collect();
    let month = |(month, v): &(i64, f64)| {
        vec![Cell::Words(format!("{}-{:02}", month.div_euclid(12), month.rem_euclid(12) + 1)), Cell::Share(v / 100.0)]
    };
    let months = std::iter::once(words(&["Month", "Return"])).chain(w.months.iter().map(month)).collect();
    const HEAD: [&str; 13] = [
        "Trade",
        "Type",
        "Entry (UTC)",
        "Entry price",
        "Entry signal",
        "Exit (UTC)",
        "Exit price",
        "Exit signal",
        "Qty",
        "Profit",
        "Profit %",
        "Commission",
        "Cum. profit",
    ];
    let trade = |(k, t): (usize, &Trade)| {
        let exit = t.exit.as_ref();
        let closed = |v: Option<f64>, as_cell: fn(f64) -> Cell| v.map_or(Cell::Empty, as_cell);
        vec![
            Cell::Number((k + 1) as f64),
            side_name(t).into(),
            Cell::Date(t.entry_time),
            Cell::Number(t.entry_price),
            either(&t.entry_comment, &t.entry_id).into(),
            exit.map(|e| e.time).into(),
            closed(exit.map(|e| e.price), Cell::Number),
            exit.map_or("Open", |e| either(&e.comment, &e.id)).into(),
            Cell::Number(t.qty),
            closed(exit.map(|e| e.profit), Cell::Money),
            closed(return_of(t).map(|v| v / 100.0), Cell::Share),
            Cell::Money(t.commission),
            closed(w.totals.get(k).copied(), Cell::Money),
        ]
    };
    let trades = std::iter::once(words(&HEAD)).chain(r.trades.iter().chain(&r.open).enumerate().map(trade)).collect();
    vec![
        Sheet { name: "Overview", widths: vec![26, 34], rows: overview },
        Sheet { name: "Performance", widths: vec![22, 16, 16, 16], rows: performance },
        Sheet { name: "Monthly returns", widths: vec![12, 12], rows: months },
        Sheet { name: "Trades", widths: vec![8, 8, 20, 14, 16, 20, 14, 16, 12, 14, 10, 14, 14], rows: trades },
    ]
}

fn trades_csv(r: &Report) -> String {
    const HEAD: [&str; 11] = [
        "trade",
        "type",
        "entry_time",
        "entry_price",
        "entry_signal",
        "exit_time",
        "exit_price",
        "exit_signal",
        "qty",
        "profit",
        "commission",
    ];
    let line = |(k, t): (usize, &Trade)| {
        let exit = t.exit.as_ref();
        let of = |words: Option<String>| words.unwrap_or_default();
        vec![
            (k + 1).to_string(),
            side_name(t).to_lowercase(),
            iso_text(t.entry_time),
            number_text(t.entry_price),
            t.entry_id.to_string(),
            of(exit.map(|e| iso_text(e.time))),
            of(exit.map(|e| number_text(e.price))),
            of(exit.map(|e| e.id.to_string())),
            number_text(t.qty),
            of(exit.map(|e| number_text(e.profit))),
            number_text(t.commission),
        ]
    };
    let rows: Vec<Vec<String>> = r.trades.iter().enumerate().map(line).collect();
    csv(&HEAD.map(str::to_string), &rows)
}

fn equity_view(p: &Palette, w: &Rc<Worked>) -> View {
    let (w, p) = (w.clone(), *p);
    let draw = move |c: &mut Canvas, area: Rect, _: Option<(f64, f64)>| {
        let points = &w.report.equity;
        if points.len() < 2 {
            return;
        }
        let initial = w.report.metrics.initial_capital;
        let values: Vec<f64> = points.iter().map(|p| p.1).collect();
        let (low, high) = values.iter().fold((initial, initial), |(low, high), v| (low.min(*v), high.max(*v)));
        let air = if high > low { (high - low) * 0.08 } else { 1.0 };
        let y = |v: f64| area.y + 6.0 + (high + air - v) / (high - low + 2.0 * air) * (EQUITY - 12.0);
        let x = |k: usize| area.x + k as f64 / (points.len() - 1) as f64 * area.w;
        c.save();
        (c.pen.stroke, c.pen.dash) = (p.muted, [3.0, 3.0]);
        c.line(area.x, y(initial), area.right(), y(initial));
        c.pen.dash = [0.0; 2];
        let last = values[values.len() - 1];
        (c.pen.stroke, c.pen.width, c.pen.round_joins) = (if last >= initial { p.up } else { p.down }, 1.5, true);
        c.begin();
        for (n, (k, v)) in outline(&values, area.w as usize).into_iter().enumerate() {
            if n == 0 { c.move_to(x(k), y(v)) } else { c.line_to(x(k), y(v)) }
        }
        c.stroke();
        let deepest = w.falls.iter().copied().fold(0.0, f64::min);
        let top = area.y + EQUITY + GAP;
        let y = |v: f64| top + if deepest < 0.0 { v / deepest * FALLS } else { 0.0 };
        c.fill_with(p.down.faded(0.35));
        c.begin();
        c.move_to(area.x, top);
        for (k, v) in outline(&w.falls, area.w as usize) {
            c.line_to(x(k), y(v));
        }
        c.line_to(area.right(), top);
        c.close();
        c.fill();
        c.fill_with(p.muted);
        (c.pen.font, c.pen.baseline) = (Font::new(11.0), Baseline::Bottom);
        let depth = if deepest < 0.0 { format!(" · deepest {}%", fixed(deepest, 2)) } else { String::new() };
        c.write(&format!("Drawdown{depth}"), area.x, top - 3.0);
        c.restore();
    };
    drawing(draw).height(EQUITY + GAP + FALLS)
}

fn distribution_view(p: &Palette, w: &Rc<Worked>) -> View {
    let (w, p) = (w.clone(), *p);
    let draw = move |c: &mut Canvas, area: Rect, _: Option<(f64, f64)>| {
        const FOOT: f64 = 16.0;
        const HEAD: f64 = 14.0;
        let bins = &w.bins;
        let plot = area.h - FOOT - HEAD;
        let most = bins.iter().map(|b| b.count).max().unwrap_or(1).max(1) as f64;
        let slot = area.w / bins.len() as f64;
        let ground = area.y + HEAD + plot;
        c.save();
        c.pen.font = Font::new(11.0);
        (c.pen.align, c.pen.baseline) = (Align::Center, Baseline::Bottom);
        for (k, b) in bins.iter().enumerate().filter(|(_, b)| b.count > 0) {
            let height = (b.count as f64 / most * plot).max(2.0);
            let x = area.x + k as f64 * slot;
            c.fill_with(if b.from >= 0.0 { p.up } else { p.down });
            c.rect(x + 1.0, ground - height, (slot - 2.0).max(1.0), height);
            if slot >= 18.0 {
                c.fill_with(p.muted);
                c.write(&b.count.to_string(), x + slot / 2.0, ground - height - 2.0);
            }
        }
        c.fill_with(p.muted);
        c.rect(area.x, ground, area.w, 1.0);
        c.pen.baseline = Baseline::Top;
        let words = |v: f64| format!("{}%", number_text(fixed(v, 2).parse().unwrap_or(v)));
        let mut edge = |v: f64, x: f64, align: Align| {
            c.pen.align = align;
            c.write(&words(v), x, ground + 3.0);
        };
        edge(bins[0].from, area.x, Align::Left);
        edge(bins[bins.len() - 1].to, area.right(), Align::Right);
        let zero = bins.iter().position(|b| b.from == 0.0).map_or(0.0, |k| k as f64 * slot);
        if zero > 40.0 && area.w - zero > 40.0 {
            edge(0.0, area.x + zero, Align::Center);
        }
        c.restore();
    };
    drawing(draw).height(DISTRIBUTION)
}

/// A line of a table: the first cell to the left, the others to the right.
fn line(p: &Palette, name: View, cells: impl IntoIterator<Item = View>) -> View {
    let own = row().least_height(27.0).gap(8.0).line_below(p.border).child(name);
    own.children(cells.into_iter().map(|cell| cell.to_right().grow()))
}

fn overview(p: &Palette, w: &Rc<Worked>, times: &Times, is_magnified: bool) -> View {
    const COLUMNS: usize = 4;
    let (r, m): (&Report, &Metrics) = (&w.report, &w.report.metrics);
    let (sharpe, sortino) = risk_ratios(&w.months, m.risk_free_rate);
    let mut all: Vec<(&'static str, String, Option<Color>)> = summary(p, m);
    let lost = |v: f64| (v > 0.0).then_some(p.down_text);
    let per_month = format!(
        "On monthly returns, less a risk-free rate of {}% a year; needs two months of history",
        number_text(m.risk_free_rate)
    );
    let win_loss = if m.average_win.is_finite() && m.average_loss > 0.0 {
        fixed(m.average_win / m.average_loss, 2)
    } else {
        "—".to_string()
    };
    all.extend([
        ("Sharpe ratio", ratio(sharpe), None),
        ("Sortino ratio", ratio(sortino), None),
        ("Gross profit", amount(m.gross_profit), Some(p.up_text)),
        ("Gross loss", amount(-m.gross_loss), lost(m.gross_loss)),
        ("Open P/L", signed(m.open_profit), tone(p, m.open_profit)),
        ("Winning / losing", format!("{} / {}", m.wins, m.losses), None),
        ("Avg trade", signed(m.average_trade), tone(p, m.average_trade)),
        ("Avg win / avg loss", format!("{} / {} ({win_loss})", amount(m.average_win), amount(-m.average_loss)), None),
        ("Largest win", signed(m.largest_win), tone(p, m.largest_win)),
        ("Largest loss", signed(m.largest_loss), tone(p, m.largest_loss)),
        (
            "Max drawdown",
            format!("{} ({})", amount(m.max_drawdown), share(m.max_drawdown_percent, 2)),
            lost(m.max_drawdown),
        ),
        ("Commission paid", amount(m.commission), None),
        ("Avg bars in trade", bars(m.average_bars), None),
        ("Buy & hold", percent(m.buy_and_hold_percent), tone(p, m.buy_and_hold_percent)),
        ("Initial capital", amount(m.initial_capital), None),
    ]);
    if is_magnified {
        let from = r.magnified_from.map(|t| format!("From {}", times.words(t)));
        all.push(("Bar magnifier", from.unwrap_or("Smaller bars not loaded".to_string()), None));
    }
    let cell = |(name, value, color): &(&'static str, String, Option<Color>)| {
        let own = column().gap(2.0).grow().size(12.0).child(text(*name).color(p.muted));
        let own = own.child(text(value.clone()).bold().color(color.unwrap_or(p.text)).shrink());
        own.when(name.ends_with("ratio"), |n| n.hint(per_month.clone()))
    };
    let lines = all.chunks(COLUMNS).map(|own| {
        let empty = (own.len()..COLUMNS).map(|_| column().grow());
        row().gap(16.0).across(Across::Start).children(own.iter().map(cell)).children(empty)
    });
    column().gap(12.0).figures().child(equity_view(p, w)).child(column().gap(8.0).children(lines))
}

fn month_table(p: &Palette, months: &[(i64, f64)]) -> View {
    let small = |words: String, color: Option<Color>| text(words).size(11.0).color(color.unwrap_or(p.text));
    let head = MONTHS.iter().chain(&["Year"]).map(|m| small(m.to_string(), Some(p.muted)));
    let mut out = column().least_width(800.0).size(12.0).figures().child(line(p, row().width(36.0), head));
    for own in months.chunk_by(|a, b| a.0.div_euclid(12) == b.0.div_euclid(12)).rev() {
        let of = |k: i64| own.iter().find(|m| m.0.rem_euclid(12) == k).map(|m| m.1);
        let whole = own.iter().map(|m| m.1).filter(|v| v.is_finite()).fold(1.0, |g, v| g * (1.0 + v / 100.0));
        let cell = |v: Option<f64>| small(v.map_or(String::new(), percent), v.and_then(|v| tone(p, v)));
        let year = text(own[0].0.div_euclid(12).to_string()).width(36.0);
        let cells = (0..12).map(of).chain([Some((whole - 1.0) * 100.0)]).map(cell);
        out = out.child(line(p, year, cells));
    }
    scroll_across("report:months", out)
}

fn performance(p: &Palette, w: &Rc<Worked>) -> View {
    let head = ["All", "Long", "Short"].map(|name| text(name).color(p.muted));
    let side = |t: &Told| {
        let cell = |s: &SideStats| {
            let color = if matches!(t.as_what, As::Signed) { tone(p, (t.of)(s)) } else { None };
            text(t.words(s)).color(color.unwrap_or(p.text))
        };
        line(p, text(t.label).grow(), w.sides.iter().map(cell).collect::<Vec<View>>())
    };
    let section =
        |name: &'static str| row().pads(16.0, 0.0, 6.0, 0.0).child(text(name).size(12.0).bold().color(p.muted));
    let table = column().child(line(p, row().grow(), head)).children(TOLD.iter().map(side));
    let months = if w.months.is_empty() { note(p, "No closed months yet.") } else { month_table(p, &w.months) };
    let trades = if w.bins.is_empty() { note(p, "No closed trades yet.") } else { distribution_view(p, w) };
    column()
        .size(12.0)
        .figures()
        .child(table)
        .child(section("Monthly returns"))
        .child(months)
        .child(section("Trade returns"))
        .child(trades)
}

/// The widths of the columns of trades: a number, the side, then the shares of the rest.
const WIDTHS: [f64; 9] = [40.0, 46.0, 150.0, 74.0, 150.0, 74.0, 74.0, 90.0, 90.0];

fn trade_row(p: &Palette, w: &Worked, times: &Times, k: usize) -> View {
    let r = &w.report;
    let is_closed = k < r.trades.len();
    let t = if is_closed { &r.trades[k] } else { &r.open[k - r.trades.len()] };
    let exit = t.exit.as_ref();
    let dash = || "—".to_string();
    let two =
        |a: View, b: String| column().child(a.to_right()).child(text(b).size(11.0).color(p.muted).to_right().shrink());
    let profit = exit.map(|e| e.profit);
    let gained = text(profit.map_or_else(dash, signed)).color(profit.and_then(|v| tone(p, v)).unwrap_or(p.text));
    let left = exit.map_or(String::new(), |e| either(&e.comment, &e.id).to_string());
    let cells = [
        text(if is_closed { (k + 1).to_string() } else { "Open".to_string() }),
        text(side_name(t)).color(p.change(t.side.sign())),
        two(text(times.words(t.entry_time)), either(&t.entry_comment, &t.entry_id).to_string()),
        text(price_text(t.entry_price)).to_right(),
        two(text(exit.map_or_else(dash, |e| times.words(e.time))), left),
        text(exit.map_or_else(dash, |e| price_text(e.price))).to_right(),
        text(number_text(precise(t.qty, 6))).to_right(),
        two(gained, return_of(t).map_or(String::new(), percent)),
        text(w.totals.get(k).map_or(String::new(), |v| signed(*v))).to_right(),
    ];
    let sized = cells.into_iter().zip(WIDTHS).map(|(cell, width)| cell.width(width).grow_by(width));
    let own = row().height(TRADE).gap(8.0).across(Across::Start).pads(4.0, 0.0, 0.0, 0.0).line_below(p.border);
    own.size(12.0).figures().children(sized)
}

impl ReportDialog {
    fn shown(&self) -> &Rc<Worked> {
        self.deep.as_ref().map_or(&self.on_chart, |d| &d.worked)
    }

    fn file_name(&self) -> String {
        let mut out = String::new();
        for c in self.name.chars() {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '-') {
                out.push(c);
            } else if !out.ends_with('_') {
                out.push('_');
            }
        }
        let days = self.deep.as_ref().map(|d| format!("-{}-{}", date_words(d.from), date_words(d.to)));
        out + &days.unwrap_or_default()
    }

    fn trades(&self, p: &Palette) -> View {
        let w = self.shown();
        let count = w.report.trades.len() + w.report.open.len();
        if count == 0 {
            return note(
                p,
                if self.deep.is_some() {
                    "No trades on these dates."
                } else {
                    "No trades yet on the loaded bars. Run it on earlier dates above, or scroll the chart back."
                },
            );
        }
        let (w, times, palette) = (w.clone(), self.times.clone(), *p);
        column().child(list(count, TRADE, move |k| trade_row(&palette, &w, &times, k)))
    }

    fn dates(&self, p: &Palette) -> View {
        if let Some(run) = &self.running {
            let words = match run.stage {
                Stage::Loading => "Loading bars",
                Stage::Busy => "Waiting for the data source’s request limit",
                Stage::Running => "Running",
            };
            let (share, track, front) = (run.share.clamp(0.0, 1.0), p.active, p.accent);
            let bar = drawing(move |c: &mut Canvas, area: Rect, _| {
                for (width, color) in [(area.w, track), (area.w * share, front)] {
                    c.fill_with(color);
                    c.begin();
                    c.round_rect(area.x, area.y, width, area.h, 3.0);
                    c.fill();
                }
            });
            let stop = on(|own: &mut ReportDialog, _| {
                if let Some(run) = own.running.take() {
                    run.unwanted.give_up();
                }
            });
            return row()
                .height(28.0)
                .gap(8.0)
                .size(12.0)
                .child(bar.width(260.0).height(6.0))
                .child(text(format!("{words} · {}%", (share * 100.0).floor())).color(p.muted).figures())
                .child(button(p, "Cancel", stop).height(28.0).ring(p.border));
        }
        let field = |id: &str, own: &DateField, to: fn(&mut ReportDialog) -> &mut DateField| {
            date_field(p, id, own, false, 28.0, move |app, change| {
                app.with(|own: &mut ReportDialog, _| change(to(own)));
            })
            .width(120.0)
        };
        let run = button(p, "Run on these dates", on(ReportDialog::run)).height(28.0).ring(p.border);
        let back = self.deep.is_some().then(|| {
            let back = on(|own: &mut ReportDialog, _| (own.deep, own.problem) = (None, None));
            button(p, "Back to the chart’s bars", back).height(28.0).ring(p.border)
        });
        row()
            .gap(8.0)
            .size(12.0)
            .child(text("From").color(p.muted))
            .child(field("report:from", &self.from, |d| &mut d.from))
            .child(text("to").color(p.muted))
            .child(field("report:to", &self.to, |d| &mut d.to))
            .child(run)
            .maybe(back)
    }

    /// Runs the strategy as it is on the chart on every bar between the two days.
    fn run(&mut self, app: &mut App) {
        let (Some(a), Some(b)) = (self.from.date(), self.to.date()) else {
            self.problem = Some("Pick both days first.".to_string());
            return;
        };
        let (from, to) = (a.min(b), a.max(b));
        self.problem = None;
        let Some(pane) = app.pane(self.pane) else { return };
        let Some(own) = pane.chart.running().all.iter().find(|a| a.own.uid == self.uid) else { return };
        if !own.own.sources.is_empty() {
            const READS: &str = "This strategy reads another indicator’s line, which only the chart’s bars have. Pick a price as its source to run it on dates.";
            self.problem = Some(READS.to_string());
            return;
        }
        let setup = pane.setup();
        let day = |d: Date| setup.zone.day_start(d.start() + DAY / 2);
        let unwanted = Unwanted::default();
        let test = Backtest {
            markets: app.markets.clone(),
            charts: app.charts.clone(),
            def: own.runner.def().clone(),
            params: own.runner.params().clone(),
            texts: own.runner.texts().clone(),
            range: (day(from), day(Date::from_days(to.days() + 1)) - 1),
            of: pane.of(),
            unwanted: unwanted.clone(),
            setup,
        };
        self.running = Some(Running { unwanted: unwanted.clone(), stage: Stage::Loading, share: 0.0 });
        let is_own = move |own: &ReportDialog, asked: &Unwanted| {
            own.running.as_ref().is_some_and(|run| run.unwanted.is_same(asked))
        };
        let asked = unwanted.clone();
        let heard = app.mail.gather(move |app, all: Vec<(Stage, f64)>| {
            let asked = asked.clone();
            app.with(|own: &mut ReportDialog, _| {
                let (Some((stage, share)), true) = (all.last(), is_own(own, &asked)) else { return };
                if let Some(run) = &mut own.running {
                    (run.stage, run.share) = (*stage, *share);
                }
            });
        });
        app.mail.ask(
            move || test.run(&|stage, share| heard((stage, share))),
            move |app, done: Result<Done, String>| {
                app.with(|own: &mut ReportDialog, _| {
                    if !is_own(own, &unwanted) {
                        return;
                    }
                    own.running = None;
                    match done {
                        Err(e) => own.problem = Some(e),
                        Ok(done) => {
                            let times = [done.from, done.to].map(|t| own.times.words(t));
                            let count = grouped(&done.bars.to_string());
                            let note = format!("{count} bars, {} to {}", times[0], times[1]);
                            let worked = Rc::new(Worked::new(done.report, &own.times));
                            own.deep = Some(Deep { from, to, note, worked });
                        }
                    }
                });
            },
        );
    }

    fn save_workbook(&mut self, app: &mut App) {
        let content = workbook(&sheets(&self.name, self.shown()));
        app.save_file(&format!("{}-report.xlsx", self.file_name()), content);
    }

    fn save_trades(&mut self, app: &mut App) {
        let content = trades_csv(&self.shown().report).into_bytes();
        app.save_file(&format!("{}-trades.csv", self.file_name()), content);
    }
}

impl Dialog for ReportDialog {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let views = tabs(p, &["Overview", "Performance", "List of trades"], self.tab, |app, k| {
            app.with(|own: &mut ReportDialog, _| own.tab = k);
            app.wants.push(Want::ScrollTo(BODY, 0.0));
        });
        let head = row().child(title(self.name.clone()).grow().shrink()).child(views);
        let said = self.problem.clone().or_else(|| self.deep.as_ref().map(|d| d.note.clone()));
        let said = said.map(|words| note(p, words));
        let w = self.shown();
        let body = match self.tab {
            0 => overview(p, w, &self.times, self.is_magnified),
            1 => performance(p, w),
            _ => self.trades(p),
        };
        let has_trades = self.tab == 2 && w.report.trades.len() + w.report.open.len() > 0;
        let labels = has_trades.then(|| {
            const NAMES: [&str; 9] = ["#", "Type", "Entry", "Price", "Exit", "Price", "Qty", "Profit", "Cum. profit"];
            let name = |(k, (name, width)): (usize, (&str, f64))| {
                let own = text(name.to_string()).width(width).grow_by(width);
                if k < 2 { own } else { own.to_right() }
            };
            let own = row().height(26.0).gap(8.0).pads(0.0, 10.0, 0.0, 0.0).size(12.0).color(p.muted);
            own.line_below(p.border).children(NAMES.into_iter().zip(WIDTHS).enumerate().map(name))
        });
        let most = (app.size.1 * 0.64).min(620.0);
        let body = scroll(BODY, column().pads(0.0, 10.0, 0.0, 0.0).child(body)).most_height(most);
        let excel = button(p, "Excel", on(ReportDialog::save_workbook)).ring(p.border);
        let excel = excel.hint("Save the whole report as an Excel workbook");
        let trades = button(p, "Trades CSV", on(ReportDialog::save_trades)).ring(p.border);
        let close = primary(p, "Close", act(App::close_dialog));
        dialog(p, (app.size.0 - 32.0).min(860.0))
            .pad(16.0)
            .gap(8.0)
            .child(head)
            .child(self.dates(p))
            .maybe(said)
            .maybe(labels)
            .child(body)
            .child(foot(None, vec![excel, trades.hint("Save the list of trades as CSV"), close]))
    }

    fn top(&self) -> Option<f64> {
        Some(48.0)
    }

    fn closed(&mut self, _: &mut App) {
        if let Some(run) = &self.running {
            run.unwanted.give_up();
        }
    }
}

fn report_name(pane: &Pane, label: &str) -> String {
    format!("{label} · {} · {}", ticker_of(pane.symbol()), pane.settings.interval)
}

impl App {
    pub fn open_report(&mut self, id: u64) {
        let zone = self.settings.zone;
        let Some(pane) = self.pane(id) else { return };
        let Some(own) = pane.shown_strategy() else { return };
        let Some(report) = own.runner.showing.report.clone() else { return };
        let times = Times { zone: pane.zone(zone), interval_ms: pane.settings.interval.ms() };
        let first = report.equity.first().map_or_else(today, |p| Zone::local().clock(p.0).date());
        self.open(ReportDialog {
            pane: id,
            uid: own.own.uid.clone(),
            name: report_name(pane, &own.label()),
            on_chart: Rc::new(Worked::new(report, &times)),
            times,
            is_magnified: own.runner.asks().iter().any(|key| key == crate::pane::MAGNIFIER),
            deep: None,
            running: None,
            problem: None,
            from: DateField::of(first),
            to: DateField::of(today()),
            tab: 0,
        });
    }

    /// A strategy on a chart was run again.
    pub fn report_changed(&mut self, id: u64) {
        if !self.is_open::<ReportDialog>() {
            return;
        }
        let Some(pane) = self.pane(id) else { return };
        let Some(own) = pane.shown_strategy() else { return };
        let (name, report) = (report_name(pane, &own.label()), own.runner.showing.report.clone());
        self.with(|own: &mut ReportDialog, _| {
            let is_new = |r: &Arc<Report>| !Arc::ptr_eq(r, &own.on_chart.report);
            if let Some(report) = report.filter(|r| own.pane == id && own.name == name && is_new(r)) {
                own.on_chart = Rc::new(Worked::new(report, &own.times));
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tickr_study::report::Closing;

    #[test]
    fn the_workbook_lists_every_trade_with_what_they_made_so_far() {
        let trade = |profit: Option<f64>| Trade {
            entry_id: "L".into(),
            entry_comment: "a<b".into(),
            side: Side::Long,
            qty: 2.0,
            entry_bar: 1,
            entry_time: 0,
            entry_price: 50.0,
            commission: 0.0,
            exit: profit.map(|profit| Closing {
                id: "x, y".into(),
                comment: "".into(),
                bar: 3,
                time: DAY,
                price: 55.0,
                profit,
            }),
        };
        let trades = vec![trade(Some(10.0)), trade(Some(-4.0))];
        let equity = vec![(0, 1000.0), (DAY, 1006.0)];
        let report = Report { trades, open: vec![trade(None)], equity, ..Report::default() };
        let times = Times { zone: Zone::Fixed(0), interval_ms: DAY };
        let w = Worked::new(Arc::new(report), &times);
        let all = sheets("Test", &w);
        let rows = &all[3].rows;
        assert_eq!((rows.len(), &rows[1][4], &rows[2][12]), (4, &Cell::from("a<b"), &Cell::Money(6.0)));
        assert_eq!((&rows[1][10], &rows[3][7], &rows[3][12]), (&Cell::Share(0.1), &Cell::from("Open"), &Cell::Empty));
        assert_eq!(all[2].rows[1][0], Cell::from("1970-01"));
        let text = trades_csv(&w.report);
        let first = text.lines().nth(1).unwrap_or("");
        assert_eq!(first, "1,long,1970-01-01T00:00:00.000Z,50,L,1970-01-02T00:00:00.000Z,55,\"x, y\",2,10,0");
    }
}
