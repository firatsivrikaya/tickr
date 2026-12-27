//! The strategy tab of a stock's options: its legs, and what they come to.

use crate::act::act;
use crate::app::App;
use crate::money::{money, read_decimal, signed_money, tone};
use crate::options::{Chain, short_day};
use crate::store::{STRATEGIES, Store};
use crate::widgets::{View, button, icons, input, named, note, number_input, select, small_icon};
use tickr_base::date::{DAY, Time};
use tickr_base::json::Json;
use tickr_base::number::{fixed, number_text};
use tickr_base::zone::{Zone, format_time};
use tickr_chart::format::step_precision;
use tickr_chart::options::{days_to, expiry_time, time_left};
use tickr_chart::scales::price_ticks;
use tickr_feed::time::now;
use tickr_marks::{Align, Baseline, Canvas, Font};
use tickr_shared::black_scholes::YEAR;
use tickr_shared::strategy::{
    Kind, Leg, MOST_LEGS, MOST_QTY, PRESETS, Priced, Summary, curve, first_end, nearest_to, preset_legs, profit,
    read_legs, summary, volatility,
};
use tickr_ui::{DragPhase, Palette, Rect, column, drawing, row, scroll, text};

const USUAL_DAYS: i64 = 30;
const USUAL_VOLATILITY: f64 = 0.3;
const KINDS: [(Kind, &str); 3] = [(Kind::Call, "Call"), (Kind::Put, "Put"), (Kind::Stock, "Shares")];
const AXIS_W: f64 = 56.0;
const AXIS_H: f64 = 20.0;
const TOP: f64 = 28.0;

/// A leg, with the price as it is written.
#[derive(Clone)]
struct Line {
    leg: Leg,
    price: String,
}

impl Line {
    fn new(leg: Leg) -> Line {
        let price = leg.price.map_or(String::new(), number_text);
        Line { leg, price }
    }
}

#[derive(Default)]
pub struct StrategyForm {
    lines: Vec<Line>,
    pub expiry: Option<String>,
    /// How many days from today the second line shows.
    ahead: i64,
}

fn left(ends: Time, at: Time) -> Time {
    if ends == Time::MAX { 0 } else { time_left(ends, at) }
}

/// The middle of a quote, or else the last trade.
fn middle(chain: &Chain, leg: &Leg) -> Option<f64> {
    let quoted = chain.quoted(leg.strike, leg.kind == Kind::Put)?;
    let (last, bid, ask) = (quoted.last(), quoted.bid(), quoted.ask());
    if bid > 0.0 && ask > 0.0 {
        return Some((bid + ask) / 2.0);
    }
    Some(last).filter(|v| v.is_finite()).or((ask > 0.0).then_some(ask / 2.0))
}

impl StrategyForm {
    pub fn load(store: &Store, symbol: &str) -> StrategyForm {
        let time = now();
        let is_open = |l: &Leg| l.kind == Kind::Stock || expiry_time(&l.expiry).is_some_and(|at| at > time);
        let legs = read_legs(store.read(STRATEGIES).get(symbol)).into_iter().filter(is_open);
        StrategyForm { lines: legs.map(Line::new).collect(), ..StrategyForm::default() }
    }

    pub fn count(&self) -> usize {
        self.lines.len()
    }

    /// Every expiration whose quotes are needed.
    pub fn expiries(&self) -> Vec<String> {
        let mut all: Vec<String> = self.lines.iter().map(|l| l.leg.expiry.clone()).chain(self.expiry.clone()).collect();
        all.retain(|d| !d.is_empty());
        all.sort_unstable();
        all.dedup();
        all
    }

    /// Chooses the expiration nearest to a month away.
    pub fn choose(&mut self, chain: &Chain) {
        let time = now();
        let off = |d: &&String| expiry_time(d).map_or(i64::MAX, |at| (days_to(at, time) - USUAL_DAYS).abs());
        if self.expiry.is_none() {
            self.expiry = chain.expiries.iter().min_by_key(off).cloned();
        }
    }

    /// Adds a leg, or adds to the same one. Whether there was room.
    pub fn add(&mut self, leg: Leg) -> bool {
        let is_same = |l: &Line| (l.leg.kind, l.leg.strike, &l.leg.expiry) == (leg.kind, leg.strike, &leg.expiry);
        match self.lines.iter().position(is_same) {
            Some(k) => {
                self.lines[k].leg.qty += leg.qty;
                self.lines.retain(|l| l.leg.qty != 0);
            }
            None if self.lines.len() < MOST_LEGS => self.lines.push(Line::new(leg)),
            None => return false,
        }
        true
    }

    fn save(&self, app: &mut App, symbol: &str) {
        let mut all = app.store.read(STRATEGIES);
        if !matches!(all, Json::Object(_)) {
            all = Json::Object(Vec::new());
        }
        if self.lines.is_empty() {
            all.take(symbol);
        } else {
            all.set(symbol, self.lines.iter().map(|l| l.leg.json()).collect::<Vec<Json>>());
        }
        app.store.write(STRATEGIES, &all);
        app.save_soon();
    }

    /// Every leg with what values it, or what is missing to do so.
    fn priced(&self, app: &App, symbol: &str, spot: f64) -> Result<Vec<Priced>, String> {
        let time = now();
        let one = |l: &Line| {
            let leg = &l.leg;
            let (kind, qty, strike) = (leg.kind, leg.qty, leg.strike);
            if kind == Kind::Stock {
                return Ok(Priced { kind, qty, strike, price: leg.price.unwrap_or(spot), iv: 0.0, ends: Time::MAX });
            }
            let found = app.held_chain(symbol, &leg.expiry).zip(expiry_time(&leg.expiry));
            let (chain, ends) = found.ok_or("Loading quotes…")?;
            let worth = middle(&chain, leg);
            let price = leg.price.or(worth).ok_or_else(|| {
                format!("The {} {} has no quote. Type what you paid for it.", number_text(strike), kind.name())
            })?;
            let is_put = kind == Kind::Put;
            let own = chain.quoted(strike, is_put).map(|q| q.volatility()).filter(|v| *v > 0.0);
            let iv = volatility(!is_put, worth, own, spot, strike, time_left(ends, time));
            let iv = iv.or_else(|| chain.nearest_volatility(strike, is_put)).unwrap_or(USUAL_VOLATILITY);
            Ok(Priced { kind, qty, strike, price, iv, ends })
        };
        self.lines.iter().map(one).collect()
    }

    fn start(&mut self, app: &App, symbol: &str, preset: usize, spot: f64) {
        let Some(expiry) = self.expiry.clone() else { return };
        let (Some(chain), Some(ends)) = (app.held_chain(symbol, &expiry), expiry_time(&expiry)) else { return };
        let strikes = chain.strikes();
        if strikes.is_empty() {
            return;
        }
        let near = strikes[nearest_to(&strikes, spot)];
        let mut iv = [false, true].iter().filter_map(|put| chain.quoted(near, *put)).map(|q| q.volatility());
        let iv = iv.find(|v| *v > 0.0).unwrap_or(USUAL_VOLATILITY);
        let swing = spot * iv * (time_left(ends, now()).max(0) as f64 / YEAR).sqrt();
        let legs = preset_legs(&PRESETS[preset], &strikes, &expiry, spot, swing);
        self.lines = legs.into_iter().map(Line::new).collect();
    }

    fn turn_into(&mut self, k: usize, kind: Kind, app: &App, symbol: &str, spot: f64) {
        let Some(expiry) = self.expiry.clone() else { return };
        let leg = &mut self.lines[k].leg;
        let way = leg.qty.signum();
        if kind == Kind::Stock {
            *leg = Leg { kind, qty: way * 100, expiry: String::new(), strike: 0.0, price: None };
        } else if leg.kind == Kind::Stock {
            let strikes = app.held_chain(symbol, &expiry).map(|c| c.strikes()).unwrap_or_default();
            let strike = if strikes.is_empty() { spot } else { strikes[nearest_to(&strikes, spot)] };
            *leg = Leg { kind, qty: way, expiry, strike, price: None };
        } else {
            (leg.kind, leg.price) = (kind, None);
        }
        self.lines[k].price.clear();
    }

    pub fn view(&self, app: &App, symbol: &str) -> View {
        let p = &app.palette;
        let spot = app.price_of(symbol);
        let expiries = app.held_chain(symbol, "").map(|c| c.expiries.clone()).unwrap_or_default();
        let time = now();
        let days = || -> Vec<(String, String)> {
            let words = |d: &String| {
                let days = expiry_time(d).map_or(0, |at| days_to(at, time));
                (d.clone(), format!("{} ({days}d)", short_day(d, true)))
            };
            expiries.iter().map(words).collect()
        };
        let mut presets = vec![(PRESETS.len(), "Pick a strategy".to_string())];
        let named_view = |(k, own): (usize, &tickr_shared::strategy::Preset)| {
            (k, format!("{} ({})", own.name, own.view.to_lowercase()))
        };
        presets.extend(PRESETS.iter().enumerate().map(named_view));
        let preset = select(p, "strategy:preset", presets, &PRESETS.len(), move |app, k| {
            app.change_strategy(|form, app, symbol, spot| {
                if k < PRESETS.len() {
                    form.start(app, symbol, k, spot);
                }
            });
        });
        let chosen = self.expiry.clone().unwrap_or_default();
        let expiry = select(p, "strategy:expiry", days(), &chosen, |app, d: String| {
            app.change_strategy(move |form, _, _, _| form.expiry = Some(d));
        });
        let add = act(|app: &mut App| {
            app.change_strategy(|form, app, symbol, spot| {
                let mut own = StrategyForm { expiry: form.expiry.clone(), ..StrategyForm::default() };
                own.start(app, symbol, 0, spot);
                if form.lines.len() < MOST_LEGS {
                    form.lines.append(&mut own.lines);
                }
            });
        });
        let clear = act(|app: &mut App| app.change_strategy(|form, _, _, _| form.lines.clear()));
        let clear = (!self.lines.is_empty()).then(|| button(p, "Clear", clear).height(28.0).size(12.0));
        let start = row()
            .gap(16.0)
            .child(named(p, "Start from", preset.width(300.0)))
            .child(named(p, "Expiring", expiry.width(170.0)))
            .child(row().child(button(p, "Add a leg", add).height(28.0).size(12.0)).maybe(clear));
        let lines = self.lines.iter().enumerate().map(|(k, l)| self.line_view(app, symbol, k, l, days()));
        let found = match spot {
            _ if self.lines.is_empty() => {
                Err("Pick a strategy above, or press a price in the Chain tab: the ask buys, the bid sells."
                    .to_string())
            }
            None => Err("Waiting for the stock’s price.".to_string()),
            Some(spot) => self.priced(app, symbol, spot).and_then(|legs| {
                let sum = summary(&legs, spot, time, &left).ok_or("Add a call or a put.".to_string())?;
                Ok((legs, sum, spot))
            }),
        };
        let result = match found {
            Err(words) => note(p, words),
            Ok((legs, sum, spot)) => self.result_view(p, legs, &sum, spot, time),
        };
        let all = column().gap(12.0).pad_xy(16.0, 12.0).child(start);
        let all = all.child(column().gap(6.0).children(lines)).child(result);
        scroll("options:strategy", all).grow().shrink()
    }

    fn line_view(&self, app: &App, symbol: &str, k: usize, line: &Line, days: Vec<(String, String)>) -> View {
        let p = &app.palette;
        let leg = &line.leg;
        let is_sold = leg.qty < 0;
        let small = |v: View, w: f64| v.height(30.0).size(13.0).width(w);
        let turn = act(move |app: &mut App| {
            app.change_strategy(move |form, _, _, _| form.lines[k].leg.qty *= -1);
        });
        let color = if is_sold { p.down_text } else { p.up_text };
        let side = button(p, if is_sold { "Sell" } else { "Buy" }, turn)
            .color(color)
            .hint("Switch between buying and selling");
        let count = number_input(app, &format!("strategy:qty:{k}"), leg.qty.abs() as f64, move |app, v| {
            app.change_strategy(move |form, _, _, _| {
                if v.fract() == 0.0 && (1.0..=MOST_QTY as f64).contains(&v) {
                    let own = &mut form.lines[k].leg;
                    own.qty = v as i64 * own.qty.signum();
                }
            });
        });
        let kinds = KINDS.map(|(kind, name)| (kind, name.to_string())).to_vec();
        let kind = select(p, &format!("strategy:kind:{k}"), kinds, &leg.kind, move |app, kind| {
            app.change_strategy(move |form, app, symbol, spot| form.turn_into(k, kind, app, symbol, spot));
        });
        let chain = app.held_chain(symbol, &leg.expiry);
        let own = row().gap(8.0).child(small(side, 52.0)).child(small(count, 68.0)).child(small(kind, 92.0));
        let own = if leg.kind == Kind::Stock {
            own
        } else {
            let strikes = chain.as_ref().map_or(vec![leg.strike], |c| c.strikes());
            let strikes = strikes.into_iter().map(|v| (v.to_bits(), number_text(v))).collect();
            let strike = select(p, &format!("strategy:strike:{k}"), strikes, &leg.strike.to_bits(), move |app, v| {
                app.change_strategy(move |form, _, _, _| {
                    (form.lines[k].leg.strike, form.lines[k].leg.price) = (f64::from_bits(v), None);
                    form.lines[k].price.clear();
                });
            });
            let ends = select(p, &format!("strategy:ends:{k}"), days, &leg.expiry, move |app, d: String| {
                app.change_strategy(move |form, _, _, _| {
                    (form.lines[k].leg.expiry, form.lines[k].leg.price) = (d, None);
                    form.lines[k].price.clear();
                });
            });
            own.child(small(strike, 92.0)).child(small(ends, 170.0))
        };
        let quote = if leg.kind == Kind::Stock { app.price_of(symbol) } else { chain.and_then(|c| middle(&c, leg)) };
        let price = input(p, &format!("strategy:price:{k}"), line.price.clone(), move |app, words| {
            let words = words.to_string();
            app.change_strategy(move |form, _, _, _| {
                let price = read_decimal(&words);
                let own = &mut form.lines[k];
                if words.trim().is_empty() {
                    own.leg.price = None;
                } else if price >= 0.0 {
                    own.leg.price = Some(price);
                }
                own.price = words;
            });
        });
        let price = price.placeholder(quote.map_or("Price".to_string(), |v| fixed(v, 2))).figures();
        let price = price.hint("What you paid. Empty follows the middle of the quote.");
        let gone = act(move |app: &mut App| {
            app.change_strategy(move |form, _, _, _| {
                form.lines.remove(k);
            });
        });
        own.child(text("at").color(p.muted)).child(small(price, 88.0)).child(small_icon(
            p,
            icons::CLOSE,
            "Remove",
            gone,
        ))
    }

    fn result_view(&self, p: &Palette, legs: Vec<Priced>, s: &Summary, spot: f64, time: Time) -> View {
        let limit = |v: Option<f64>| v.map_or("No limit".to_string(), |v| money(v.max(0.0)));
        let many = |v: f64, digits: usize| {
            let words = fixed(v, digits);
            if v.abs() < 0.5 * 10_f64.powi(-(digits as i32)) { "0".to_string() } else { words.replace('-', "−") }
        };
        let evens: Vec<String> = s.breakevens.iter().map(|v| fixed(*v, 2)).collect();
        let evens = if evens.is_empty() { "None".to_string() } else { evens.join(" and ") };
        const CHANCE: &str = "How often it ends in profit if the stock moves as much as its options expect, and drifts nowhere. A guess, not a promise.";
        const FIRST: &str = "When its first option expires";
        let figures = [
            (
                if s.cost >= 0.0 { "You pay" } else { "You get" },
                money(s.cost.abs()),
                None,
                "What opening it costs or pays, before fees",
            ),
            ("Most you can win", limit(s.most), Some(p.up_text), FIRST),
            ("Most you can lose", limit(s.least.map(|v| -v)), Some(p.down_text), FIRST),
            (
                if s.breakevens.len() > 1 { "Breakevens" } else { "Breakeven" },
                evens,
                None,
                "Where you neither win nor lose at expiration",
            ),
            ("Chance of profit", format!("{}%", fixed(s.chance * 100.0, 0)), None, CHANCE),
            ("Delta", many(s.delta, 1), None, "What you gain when the stock rises by $1"),
            ("Gamma", many(s.gamma, 2), None, "How much delta changes when the stock rises by $1"),
            ("Theta", signed_money(s.theta), tone(p, s.theta), "What a day passing does"),
            ("Vega", signed_money(s.vega), tone(p, s.vega), "What one more point of volatility does"),
        ];
        let figure =
            |(label, words, color, hint): (&'static str, String, Option<tickr_base::color::Color>, &'static str)| {
                crate::widgets::stated(p, label, words, color, String::new()).hint(hint)
            };
        let shown = row().wraps().gaps(26.0, 10.0).pads(12.0, 0.0, 4.0, 0.0).line_above(p.border);
        let figures = shown.children(figures.into_iter().map(figure));
        let end = first_end(&legs);
        let last = ((time_left(end, time) as f64 / DAY as f64).round() as i64).max(0);
        let ahead = self.ahead.clamp(0, last);
        let at = if ahead == last { end } else { time + ahead * DAY };
        let day = match ahead {
            0 => "Today".to_string(),
            _ if ahead == last => "At expiration".to_string(),
            _ => format_time(at, "MMM d", &Zone::local()),
        };
        let picture = Picture::new(legs, s.breakevens.clone(), spot, (end, at), time, &day);
        let name = row().width(100.0).child(text(day).bold().color(p.accent));
        let slider = row().gap(12.0).child(name).child(slider(p, ahead, last));
        column().gap(8.0).child(figures).child(picture.view(p)).child(slider)
    }
}

/// The days until the first option expires, to be dragged through.
fn slider(p: &Palette, ahead: i64, last: i64) -> View {
    let p = *p;
    let share = if last > 0 { ahead as f64 / last as f64 } else { 1.0 };
    let draw = move |c: &mut Canvas, area: Rect, _: Option<(f64, f64)>| {
        let (y, w) = (area.y + area.h / 2.0, area.w - 14.0);
        for (color, width) in [(p.border, w), (p.accent, w * share)] {
            c.fill_with(color);
            c.begin();
            c.round_rect(area.x + 7.0, y - 2.0, width, 4.0, 2.0);
            c.fill();
        }
        c.fill_with(p.accent);
        c.begin();
        c.circle(area.x + 7.0 + w * share, y, 7.0);
        c.fill();
    };
    let own = drawing(draw).height(24.0).grow().cursor(tickr_ui::Cursor::Hand);
    own.drag(move |d| {
        let share = ((d.x - 7.0) / (d.area.w - 14.0)).clamp(0.0, 1.0);
        let day = (share * last as f64).round() as i64;
        let is_moved = d.phase != DragPhase::End;
        is_moved.then(|| act(move |app: &mut App| app.look_ahead(day)))
    })
}

type Curve = [(f64, f64)];

/// The profit at every price, when the first option expires and on another day.
struct Picture {
    legs: Vec<Priced>,
    breakevens: Vec<f64>,
    spot: f64,
    end: Time,
    at: Time,
    day: String,
    range: (f64, f64),
}

impl Picture {
    fn new(
        legs: Vec<Priced>,
        breakevens: Vec<f64>,
        spot: f64,
        (end, at): (Time, Time),
        now: Time,
        day: &str,
    ) -> Picture {
        let options = || legs.iter().filter(|l| l.kind != Kind::Stock);
        let iv = options().map(|l| l.iv).fold(0.0, f64::max);
        let swing = spot * iv * (time_left(end, now).max(0) as f64 / YEAR).sqrt();
        let farthest = options().map(|l| (l.strike - spot).abs() * 1.3).fold(0.0, f64::max);
        let reach = (swing * 2.2).max(spot * 0.04).max(farthest);
        let range = ((spot - reach).max(0.0), spot + reach);
        Picture { legs, breakevens, spot, end, at, day: day.to_string(), range }
    }

    fn view(self, p: &Palette) -> View {
        let p = *p;
        let ends = curve(&self.legs, self.range, self.end, &left, None);
        let then = curve(&self.legs, self.range, self.at, &left, None);
        let draw = move |c: &mut Canvas, area: Rect, pointer: Option<(f64, f64)>| {
            self.draw(c, &p, area, (&ends, &then), pointer);
        };
        drawing(draw).height(300.0).figures()
    }

    fn draw(
        &self,
        c: &mut Canvas,
        p: &Palette,
        area: Rect,
        (ends, then): (&Curve, &Curve),
        pointer: Option<(f64, f64)>,
    ) {
        let (low, high) = self.range;
        let all = || ends.iter().chain(then).map(|v| v.1);
        let (least, most) = (all().fold(0.0, f64::min), all().fold(0.0, f64::max));
        let (left_x, width) = (area.x + AXIS_W, area.w - AXIS_W);
        let (top, room) = (area.y + TOP, area.h - AXIS_H - TOP - 10.0);
        let bottom = area.bottom() - AXIS_H;
        let x = |price: f64| left_x + (price - low) / (high - low) * width;
        let tall = if most > least { most - least } else { 1.0 };
        let y = |profit: f64| top + (most - profit) / tall * room;
        let zero = y(0.0);
        c.save();
        c.pen.font = Font::new(11.0);
        (c.pen.stroke, c.pen.width, c.pen.baseline) = (p.border, 1.0, Baseline::Middle);
        c.fill_with(p.muted);
        c.pen.align = Align::Right;
        for v in price_ticks(least, most, room).1 {
            let line = y(v).round() + 0.5;
            c.line(left_x, line, area.right(), line);
            let sign = if v < 0.0 { "−" } else { "" };
            c.write(&format!("{sign}${}", tickr_base::number::compact(v.abs(), 1)), left_x - 8.0, y(v));
        }
        c.pen.align = Align::Center;
        let (step, prices) = price_ticks(low, high, width / 2.5);
        for v in prices.into_iter().filter(|v| x(*v) > left_x + 16.0 && x(*v) < area.right() - 16.0) {
            c.write(&fixed(v, step_precision(step)), x(v), area.bottom() - AXIS_H / 2.0);
        }
        let line = |c: &mut Canvas, points: &Curve| {
            c.begin();
            points.iter().for_each(|(price, profit)| c.line_to(x(*price), y(*profit)));
        };
        c.pen.round_joins = true;
        for (color, from, height) in [(p.up, top - 4.0, zero - top + 4.0), (p.down, zero, bottom - zero)] {
            c.save();
            c.clip_rect(left_x, from, width, height.max(0.0));
            line(c, ends);
            c.line_to(area.right(), zero);
            c.line_to(left_x, zero);
            c.close();
            c.fill_with(color.faded(0.14));
            c.fill();
            line(c, ends);
            (c.pen.stroke, c.pen.width) = (color, 2.0);
            c.stroke();
            c.restore();
        }
        (c.pen.stroke, c.pen.width) = (p.accent, 1.5);
        line(c, then);
        c.stroke();
        let upright = |c: &mut Canvas, price: f64| {
            let at = x(price).round() + 0.5;
            c.line(at, top - 4.0, at, bottom);
        };
        (c.pen.stroke, c.pen.width, c.pen.dash) = (p.muted, 1.0, [3.0, 3.0]);
        upright(c, self.spot);
        c.pen.dash = [0.0; 2];
        c.fill_with(p.text);
        for even in self.breakevens.iter().filter(|b| **b > low && **b < high) {
            c.begin();
            c.circle(x(*even), zero, 3.5);
            c.fill();
        }
        let pointed = pointer.filter(|at| at.0 >= AXIS_W);
        let price = pointed.map_or(self.spot, |(px, _)| low + (px - AXIS_W) / width * (high - low));
        if pointed.is_some() {
            c.pen.stroke = p.text;
            upright(c, price);
        }
        self.tell(c, p, area, price);
        c.restore();
    }

    /// Says what a price would bring, above the picture.
    fn tell(&self, c: &mut Canvas, p: &Palette, area: Rect, price: f64) {
        let away = (price / self.spot - 1.0) * 100.0;
        let sign = if away < 0.0 { "−" } else { "+" };
        let mut words = vec![(format!("Stock at {} ({sign}{}%)", fixed(price, 2), fixed(away.abs(), 1)), p.text)];
        let mut put = |label: &str, at: Time| {
            let v = profit(&self.legs, price, at, &left);
            words.push((format!("  ·  {label} "), p.muted));
            words.push((signed_money(v), tone(p, v).unwrap_or(p.text)));
        };
        put("At expiration", self.end);
        if self.at != self.end {
            put(&self.day, self.at);
        }
        c.pen.font = Font::new(12.0);
        c.pen.align = Align::Left;
        let mut x = area.x;
        for (words, color) in words {
            c.fill_with(color);
            c.write(&words, x, area.y + 8.0);
            x += c.width_of(&words);
        }
    }
}

impl App {
    /// Changes the strategy in the open window, and remembers it.
    fn change_strategy(&mut self, change: impl FnOnce(&mut StrategyForm, &App, &str, f64)) {
        self.with_strategy(|form, app, symbol| {
            let spot = app.price_of(symbol).unwrap_or(f64::NAN);
            change(form, app, symbol, spot);
            form.save(app, symbol);
        });
    }

    fn look_ahead(&mut self, day: i64) {
        self.with_strategy(|form, _, _| form.ahead = day);
    }

    /// Adds an option from the chain to the strategy.
    pub fn pick_option(&mut self, expiry: &str, strike: f64, is_put: bool, buys: bool) {
        let (kind, name) = if is_put { (Kind::Put, "put") } else { (Kind::Call, "call") };
        let leg = Leg { kind, qty: if buys { 1 } else { -1 }, expiry: expiry.to_string(), strike, price: None };
        let is_added = self.with_strategy(|form, app, symbol| {
            let is_added = form.add(leg);
            form.save(app, symbol);
            is_added
        });
        if is_added == Some(true) {
            let verb = if buys { "Buying" } else { "Selling" };
            self.toast(&format!("{verb} the {} {name}", number_text(strike)), "It’s in the Strategy tab.");
        } else {
            self.toast("The strategy is full", "Remove a leg first.");
        }
    }
}
