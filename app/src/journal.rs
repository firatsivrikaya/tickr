//! The trading journal: what sales brought, what they have in common, and what the person wrote about them.

use crate::act::act;
use crate::app::App;
use crate::books::price_text;
use crate::money::{quantity, signed_money, tone};
use crate::panels::{Tab, TradeTab};
use crate::paper_form::{small_button, two_lines};
use crate::portfolio::percent_words;
use crate::statement::periods;
use crate::store::{JOURNAL_BY, Store};
use crate::widgets::{View, input, note, select, stated, tabs};
use std::time::Duration;
use tickr_base::number::fixed;
use tickr_base::zone::{Zone, format_time};
use tickr_market::symbol::ticker_of;
use tickr_marks::Canvas;
use tickr_shared::journal::{
    By, Exit, GROUPINGS, Results, exits, groups, lesson, open_buys, read_tags, results, tags_of,
};
use tickr_shared::portfolio::Ledger;
use tickr_shared::trades::{MOST_NOTE, Trade, cut};
use tickr_ui::{Across, Palette, Rect, column, drawing, row, scroll, text};

const SHOWN: usize = 100;
const SAVE: Duration = Duration::from_millis(600);
const CURVE: f64 = 56.0;

/// What is being written about a trade.
struct Draft {
    id: String,
    note: String,
    tags: String,
    is_new: bool,
}

/// What the trades come to, counted once for as long as they and the choices stay.
#[derive(Default)]
struct Counted {
    periods: Vec<String>,
    exits: Vec<Exit>,
    held: Vec<Trade>,
    has_any: bool,
    results: Option<Results>,
    lesson: Option<String>,
    groups: Vec<(String, Results)>,
}

pub struct Journal {
    period: Option<String>,
    /// None for all of them.
    portfolio: Option<String>,
    by: By,
    open: Option<String>,
    shown: usize,
    drafts: Vec<Draft>,
    counted: Counted,
}

impl Journal {
    pub fn load(store: &Store) -> Journal {
        let by = store.read(JOURNAL_BY);
        let by = GROUPINGS.iter().find(|(_, name, _)| by.text() == Some(name)).map_or(By::Symbol, |g| g.0);
        Journal {
            period: None,
            portfolio: None,
            by,
            open: None,
            shown: SHOWN,
            drafts: Vec::new(),
            counted: Counted::default(),
        }
    }
}

fn days_words(days: f64) -> String {
    match days {
        d if d.is_nan() => "—".to_string(),
        d if d < 0.5 => "same day".to_string(),
        d if d.round() == 1.0 => "1 day".to_string(),
        d => format!("{} days", d.round()),
    }
}

fn dollars(v: f64) -> String {
    if v.is_finite() { signed_money(v) } else { "—".to_string() }
}

fn share_words(v: f64) -> String {
    if v.is_finite() { format!("{}%", fixed(v, 0)) } else { "—".to_string() }
}

fn day_words(t: &Trade) -> String {
    format_time(t.time, "MMM d, yyyy", &Zone::local())
}

/// The result, added up trade by trade.
fn curve(p: &Palette, exits: &[Exit]) -> View {
    let mut sum = 0.0;
    let mut totals = vec![0.0];
    totals.extend(exits.iter().rev().map(|e| {
        sum += e.net;
        sum
    }));
    let p = *p;
    let draw = move |c: &mut Canvas, area: Rect, _: Option<(f64, f64)>| {
        let (low, high) = totals.iter().fold((0.0_f64, 0.0_f64), |(low, high), v| (low.min(*v), high.max(*v)));
        let down = |v: f64| if high > low { (high - v) / (high - low) } else { 0.5 };
        let y = |v: f64| area.y + 2.0 + down(v) * (area.h - 4.0);
        c.save();
        (c.pen.width, c.pen.stroke) = (1.0, p.border);
        let zero = y(0.0).round() + 0.5;
        c.line(area.x, zero, area.right(), zero);
        (c.pen.width, c.pen.stroke, c.pen.round_joins) = (1.5, p.text, true);
        c.begin();
        for (k, v) in totals.iter().enumerate() {
            c.line_to(area.x + area.w * k as f64 / (totals.len() - 1) as f64, y(*v));
        }
        c.stroke();
        c.restore();
    };
    drawing(draw).height(CURVE)
}

impl App {
    fn is_journal_open(&self) -> bool {
        self.is_tab_open(Tab::Trade) && self.panels.trade == TradeTab::Journal
    }

    /// The trades, the portfolios or what is chosen here changed.
    pub fn journal_changed(&mut self) {
        if !self.is_journal_open() {
            return;
        }
        let zone = Zone::local();
        if self.journal.portfolio.as_ref().is_some_and(|own| !self.portfolios().iter().any(|p| p.id == *own)) {
            self.journal.portfolio = None;
        }
        let all = self.books.trades.trades();
        let trades = match &self.journal.portfolio {
            Some(own) => self.trades_within(&all, own),
            None => all,
        };
        let ledger = Ledger::of(&self.shares_of(&trades), &zone);
        let every = exits(&trades, &ledger, None, &zone);
        let sold: Vec<Trade> = every.iter().map(|e| e.trade.clone()).collect();
        let periods = periods(&sold, &zone);
        let own = &mut self.journal;
        own.period = own.period.take().filter(|p| periods.contains(p));
        let has_any = !every.is_empty();
        let exits = match &own.period {
            Some(period) => exits(&trades, &ledger, Some(period), &zone),
            None => every,
        };
        let groups = groups(&exits, own.by, &zone);
        let (results, lesson) = (Some(results(&exits)), lesson(&exits));
        let held = open_buys(&trades, &ledger);
        own.counted = Counted { periods, held, has_any, results, lesson, groups, exits };
    }

    fn write_about(&mut self, trade: &Trade, change: impl FnOnce(&mut Draft)) {
        let drafts = &mut self.journal.drafts;
        let k = drafts.iter().position(|d| d.id == trade.id).unwrap_or_else(|| {
            let tags = trade.tags.as_ref().map_or(String::new(), |t| t.join(", "));
            let note = trade.note.clone().unwrap_or_default();
            drafts.push(Draft { id: trade.id.clone(), note, tags, is_new: true });
            drafts.len() - 1
        });
        change(&mut drafts[k]);
        drafts[k].is_new = true;
        self.after("journal", SAVE, App::keep_drafts);
    }

    /// Saves what was written since the last time. What is in the fields stays as it is typed.
    fn keep_drafts(&mut self) {
        self.cancel_timer("journal");
        if !self.journal.drafts.iter().any(|d| d.is_new) {
            return;
        }
        let mut trades = self.books.trades.trades();
        for draft in self.journal.drafts.iter_mut().filter(|d| d.is_new) {
            draft.is_new = false;
            let others: Vec<Trade> = trades.iter().filter(|t| t.id != draft.id).cloned().collect();
            if let Some(trade) = trades.iter_mut().find(|t| t.id == draft.id) {
                trade.tags = Some(read_tags(&draft.tags, &tags_of(&others)));
                trade.note = Some(cut(draft.note.trim(), MOST_NOTE));
            }
        }
        self.books.trades.save(trades);
    }

    fn open_entry(&mut self, id: &str) {
        self.keep_drafts();
        self.journal.drafts.clear();
        let is_open = self.journal.open.as_deref() == Some(id);
        self.journal.open = (!is_open).then(|| id.to_string());
    }

    fn entry_fields(&self, trade: &Trade, ask: &str) -> View {
        let p = &self.palette;
        let draft = self.journal.drafts.iter().find(|d| d.id == trade.id);
        let words = draft.map_or_else(|| trade.note.clone().unwrap_or_default(), |d| d.note.clone());
        let tags = trade.tags.as_ref().map_or(String::new(), |t| t.join(", "));
        let tags = draft.map_or(tags, |d| d.tags.clone());
        let lines = words.split('\n').count().clamp(2, 10) as f64;
        let (own, same) = (trade.clone(), trade.clone());
        let written = input(p, &format!("journal:note:{}", trade.id), words, move |app, words| {
            app.write_about(&own, |d| d.note = words.to_string());
        });
        let tagged = input(p, &format!("journal:tags:{}", trade.id), tags, move |app, words| {
            app.write_about(&same, |d| d.tags = words.to_string());
        });
        let what = format!("{ask} · {}, {} × {}", day_words(trade), quantity(trade.qty), price_text(trade.price));
        column()
            .gap(4.0)
            .child(text(what).size(11.0).color(p.muted))
            .child(written.lines().line_height(18.0).pad_xy(8.0, 6.0).height(lines * 18.0 + 14.0))
            .child(tagged.placeholder("Tags, with commas between").submit(act(App::keep_drafts)))
    }

    fn entry(&self, symbol: &str, asked: Vec<(&Trade, &str)>) -> View {
        let symbol = symbol.to_string();
        let chart = small_button(&self.palette, "Open chart", act(move |app| app.select_symbol(&symbol)));
        let fields = asked.into_iter().map(|(trade, ask)| self.entry_fields(trade, ask));
        column().gap(8.0).pads(6.0, 12.0, 12.0, 12.0).children(fields).child(row().child(chart).child(row().grow()))
    }

    /// A trade's name, with a dot beside it when something was written about it.
    fn journal_name(&self, symbol: &str, is_written: bool) -> View {
        let dot =
            is_written.then(|| row().width(5.0).height(5.0).round(2.5).back(self.palette.accent).hint("Has a note"));
        row().gap(6.0).child(text(ticker_of(symbol).to_string()).bold()).maybe(dot)
    }

    fn exit_row(&self, e: &Exit) -> View {
        let p = &self.palette;
        let id = e.trade.id.clone();
        let is_open = self.journal.open.as_ref() == Some(&id);
        let is_written = e.buys.iter().chain([&e.trade]).any(|t| t.note.as_ref().is_some_and(|n| !n.is_empty()));
        let tags = if e.tags.is_empty() { String::new() } else { format!(" · {}", e.tags.join(", ")) };
        let below = format!("{} · held {}{tags}", day_words(&e.trade), days_words(e.sale.days));
        let share = e.percent.map(|v| text(percent_words(v, 1)).size(11.0));
        let net = text(signed_money(e.net)).size(12.0).color(tone(p, e.net).unwrap_or(p.text));
        let right = column().across(Across::End).child(net).maybe(share);
        let own = two_lines(p, self.journal_name(&e.trade.symbol, is_written), text(below), Some(right));
        let own = own.when(is_open, |n| n.back(p.active)).press(act(move |app| app.open_entry(&id)));
        let entry = is_open.then(|| {
            let asked = e.buys.iter().map(|b| (b, "Why you bought")).chain([(&e.trade, "What you learned")]);
            self.entry(&e.trade.symbol, asked.collect())
        });
        column().child(own).maybe(entry)
    }

    fn held_row(&self, t: &Trade) -> View {
        let p = &self.palette;
        let id = t.id.clone();
        let is_open = self.journal.open.as_ref() == Some(&id);
        let is_written = t.note.as_ref().is_some_and(|n| !n.is_empty());
        let tags = t.tags.as_ref().filter(|t| !t.is_empty()).map_or(String::new(), |t| format!(" · {}", t.join(", ")));
        let right = text(format!("{} × {}", quantity(t.qty), price_text(t.price))).size(12.0);
        let name = self.journal_name(&t.symbol, is_written);
        let own = two_lines(p, name, text(day_words(t) + &tags), Some(row().child(right)));
        let own = own.when(is_open, |n| n.back(p.active)).press(act(move |app| app.open_entry(&id)));
        let entry = is_open.then(|| self.entry(&t.symbol, vec![(t, "Why you bought")]));
        column().child(own).maybe(entry)
    }

    fn journal_choices(&self) -> View {
        let p = &self.palette;
        let own = &self.journal;
        let words = |period: &String| {
            let first = tickr_base::date::Date::parse(&format!("{period}-01")).map(tickr_base::date::Date::start);
            first.map_or(period.clone(), |t| format_time(t, "MMMM yyyy", &Zone::Fixed(0)))
        };
        let mut all = vec![(None, "All time".to_string())];
        all.extend(own.counted.periods.iter().map(|period| (Some(period.clone()), words(period))));
        let period = select(p, "journal:period", all, &own.period, |app, period| {
            (app.journal.period, app.journal.shown) = (period, SHOWN);
            app.journal_changed();
        });
        let mut names = vec![(None, "All portfolios".to_string())];
        names.extend(self.portfolios().into_iter().map(|p| (Some(p.id), p.name)));
        let portfolio = (names.len() > 2).then(|| {
            select(p, "journal:portfolio", names, &own.portfolio, |app, portfolio| {
                (app.journal.portfolio, app.journal.shown) = (portfolio, SHOWN);
                app.journal_changed();
            })
        });
        let small = |v: View| v.height(28.0).size(12.0);
        row().gap(8.0).pads(4.0, 12.0, 0.0, 12.0).child(small(period).width(150.0)).maybe(portfolio.map(small))
    }

    fn journal_results(&self, r: &Results) -> View {
        let p = &self.palette;
        let own = &self.journal;
        let all = &own.counted.exits;
        let factor = match r.profit_factor {
            f if f.is_nan() => "—".to_string(),
            f if f.is_infinite() => "∞".to_string(),
            f => fixed(f, 2),
        };
        let colored = |v: f64| if v.is_finite() { tone(p, v) } else { None };
        // What is below a figure stays grey, unlike in the other panels.
        let below = |v: View, words: String| v.child(text(words).size(11.0).color(p.muted));
        let figure = |label, words: String, color| stated(p, label, words, color, String::new()).grow().width(90.0);
        let won = figure("Won", share_words(r.win_rate), None).hint("How many of your sales made money");
        let win = figure("Average win", dollars(r.average_win), colored(r.average_win));
        let loss = figure("Average loss", dollars(r.average_loss), colored(r.average_loss));
        const FACTOR: &str = "All gains divided by all losses. Above 1 you earn more than you lose.";
        let line = || row().gap(12.0).across(Across::Start);
        let first = line()
            .child(figure("Result", signed_money(r.net), tone(p, r.net)).hint("What your sales earned, after fees"))
            .child(below(won, format!("of {}", r.count)))
            .child(figure("Profit factor", factor, None).hint(FACTOR));
        let second = line()
            .child(below(win, format!("held {}", days_words(r.days_won))))
            .child(below(loss, format!("held {}", days_words(r.days_lost))))
            .child(figure("Per trade", dollars(r.average), colored(r.average)).hint("The average result of a sale"));
        let curve = (all.len() > 1).then(|| curve(p, all));
        let lesson = own.counted.lesson.clone().map(|words| text(words).flows().size(12.0).line_height(17.0));
        let names = GROUPINGS.map(|g| g.2);
        let chosen = GROUPINGS.iter().position(|g| g.0 == own.by).unwrap_or(0);
        let by = tabs(p, &names, chosen, |app, k| {
            app.journal.by = GROUPINGS[k].0;
            app.write_word(JOURNAL_BY, GROUPINGS[k].1);
            app.journal_changed();
        });
        let cells = |name: View, cells: [View; 4]| {
            let [count, won, average, net] = cells;
            let own = row().height(26.0).size(12.0).figures().child(name.grow().shrink());
            own.child(count.width(42.0)).child(won.width(44.0)).child(average.width(76.0)).child(net.width(84.0))
        };
        let head = ["Trades", "Won", "Average", "Result"].map(|name| text(name).size(11.0).color(p.muted).to_right());
        let line = |(name, g): &(String, Results)| {
            let net = text(signed_money(g.net)).color(tone(p, g.net).unwrap_or(p.text)).to_right();
            let figures = [g.count.to_string(), share_words(g.win_rate), dollars(g.average)];
            let [count, won, average] = figures.map(|words| text(words).to_right());
            cells(text(name.clone()).bold(), [count, won, average, net]).line_above(p.border)
        };
        column()
            .gap(10.0)
            .pads(10.0, 12.0, 4.0, 12.0)
            .child(first)
            .child(second)
            .maybe(curve)
            .maybe(lesson)
            .child(by)
            .child(column().child(cells(text(""), head)).children(own.counted.groups.iter().map(line)))
    }

    pub fn journal_view(&self) -> View {
        let p = &self.palette;
        let own = &self.journal;
        let Counted { exits, held, has_any, results, .. } = &own.counted;
        const EMPTY: &str =
            "Record your trades in Portfolio. What you sold shows up here with its result, for your notes and tags.";
        let empty = (!has_any).then(|| column().pad_xy(12.0, 10.0).child(note(p, EMPTY)));
        let title =
            |name: &'static str| row().pads(14.0, 12.0, 4.0, 12.0).size(12.0).color(p.muted).child(text(name).bold());
        let mut all = column().figures().child(self.journal_choices()).maybe(empty);
        if let Some(results) = results.as_ref().filter(|r| r.count > 0) {
            all = all.child(self.journal_results(results)).child(title("Closed"));
            all = all.children(exits.iter().take(own.shown).map(|e| self.exit_row(e)));
            if exits.len() > own.shown {
                let more = small_button(p, "Show more", act(|app| app.journal.shown += SHOWN));
                all = all.child(row().pad_xy(12.0, 6.0).child(more).child(row().grow()));
            }
        }
        if !held.is_empty() {
            all = all.child(title("Still held")).children(held.iter().map(|t| self.held_row(t)));
        }
        scroll("journal", all).grow().shrink()
    }
}
