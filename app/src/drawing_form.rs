//! Settings of drawings: their prices, words and looks, and all there is to the Fibonacci tools.

use crate::act::act;
use crate::app::{App, Dialog, on};
use crate::money::read_decimal;
use crate::prompt::{COLORS, Value, color_button};
use crate::widgets::{View, button, check, dialog, foot, input, labelled, primary, select, separator, title, usable};
use tickr_base::color::Color;
use tickr_base::number::{fixed, number_text, price_precision};
use tickr_chart::drawing::{
    Across, Choice, Down, Drawing, FIB_SIZES, FIB_SLOTS, Fib, FibLevel, FibOption, FibStyle, FibText, LineEnd,
    OneColor, Stat, Style, fib_name, fib_tool,
};
use tickr_chart::look::Dash;
use tickr_chart::scales::Mode;
use tickr_ui::{DragPhase, Palette, Rect, column, drawing, row, scroll, text};

fn one<T: Choice>(chosen: T) -> Value {
    let names: Vec<&str> = T::NAMES.iter().map(|(_, name)| *name).collect();
    Value::one(&names, chosen.name())
}

fn chosen<T: Choice>(v: &Value) -> T {
    T::NAMES[v.at()].0
}

fn price_words(price: f64) -> String {
    fixed(price, price_precision(price))
}

/// What was typed for prices that were shown as `shown`. None where nothing was changed.
fn typed_price(shown: &str, typed: &str) -> Option<f64> {
    let plain = typed.replace([',', ' '], "");
    (!typed.trim().is_empty() && typed != shown).then(|| plain.parse().ok())?
}

impl App {
    pub fn edit_drawing(&mut self, id: u64, name: &str) {
        let Some(pane) = self.pane(id) else { return };
        let Some(d) = pane.chart.drawing(name).cloned() else { return };
        let color = d.color(pane.chart.theme());
        if fib_tool(d.kind).is_some() {
            let is_log = pane.chart.mode() == Mode::Log;
            self.open(FibDialog::new(id, d, color, is_log));
            return;
        }
        let shown: Vec<String> = d.prices().iter().map(|(_, price)| price_words(*price)).collect();
        let mut fields: Vec<(String, Value)> =
            d.prices().into_iter().zip(&shown).map(|((name, _), v)| (name, Value::Words(v.clone()))).collect();
        let mut add = |name: &str, value: Value| {
            fields.push((name.to_string(), value));
            fields.len() - 1
        };
        let label = d.kind.is_labelled().then(|| {
            let words = add("Text", Value::Words(d.label.clone()));
            (words, add("Horizontal", one(d.label_across)), add("Vertical", one(d.label_down)))
        });
        let width = d.style.width;
        let styled = d.kind.is_styled().then(|| {
            let all: &[&str] = if width.is_none() { &["default", "1", "2", "3", "4"] } else { &["1", "2", "3", "4"] };
            let own = width.map_or("default".to_string(), number_text);
            let colored = add("Color", Value::Color(color));
            let wide = add(if d.kind.is_note() { "Size" } else { "Width" }, Value::one(all, &own));
            let dash = d.style.dash.unwrap_or(Dash::Solid);
            let names = ["solid", "dashed", "dotted"];
            let line = (!d.kind.is_note()).then(|| add("Line", Value::one(&names, dash.name())));
            (colored, wide, line)
        });
        let ends = d.ends().map(|[a, b]| {
            let (a, b) = (add("#1 end", one(a)), add("#2 end", one(b)));
            let names = Stat::NAMES.iter().map(|(_, name)| name.to_string()).collect();
            let is_on = Stat::NAMES.iter().map(|(s, _)| d.style.stats.contains(s)).collect();
            (a, b, add("Stats", Value::Any(names, is_on)))
        });
        if fields.is_empty() {
            return;
        }
        let name = name.to_string();
        self.ask_fields("Settings", fields, "Save", "", move |app, all| {
            let prices: Vec<Option<f64>> = shown.iter().zip(all).map(|(s, v)| typed_price(s, v.words())).collect();
            let mut next = Style::default();
            if let Some((colored, wide, line)) = styled {
                next.color = all[colored].color().filter(|c| *c != color);
                next.width = all[wide].words().parse().ok().filter(|w| Some(*w) != width);
                let named = |v: &Value| Dash::read(&v.words().into());
                next.dash = line.and_then(|k| named(&all[k])).filter(|l| *l != d.style.dash.unwrap_or(Dash::Solid));
            }
            let mut stats = None;
            if let Some((a, b, told)) = ends {
                let picked: [LineEnd; 2] = [chosen(&all[a]), chosen(&all[b])];
                next.ends = Some(picked).filter(|e| Some(*e) != d.ends());
                if let Value::Any(_, is_on) = &all[told] {
                    let own = Stat::NAMES.iter().zip(is_on).filter(|(_, on)| **on).map(|((s, _), _)| *s);
                    stats = Some(own.collect::<Vec<Stat>>()).filter(|s| *s != d.style.stats);
                }
            }
            let restyle = |s: &mut Style| {
                s.color = next.color.or(s.color);
                s.width = next.width.or(s.width);
                s.dash = next.dash.or(s.dash);
                s.ends = next.ends.or(s.ends);
                if let Some(stats) = &stats {
                    s.stats.clone_from(stats);
                }
            };
            let Some(pane) = app.pane_mut(id) else { return };
            pane.chart.change_drawings(std::slice::from_ref(&name), |d| {
                d.set_prices(&prices);
                if let Some((words, across, down)) = label {
                    d.label = all[words].words().to_string();
                    (d.label_across, d.label_down) = (chosen(&all[across]), chosen(&all[down]));
                }
                restyle(&mut d.style);
            });
            if next != Style::default() || stats.is_some() {
                app.remember_style(d.kind, restyle);
            }
        });
    }

    pub fn size_position(&mut self, id: u64, name: &str) {
        let Some(d) = self.pane(id).and_then(|p| p.chart.drawing(name)) else { return };
        let words = |v: Option<f64>| Value::Words(v.map_or(String::new(), number_text));
        let fields = vec![
            ("Account size".to_string(), words(d.account)),
            ("Risk per trade (%)".to_string(), words(d.risk.or(Some(1.0)))),
        ];
        let name = name.to_string();
        self.ask_fields("Position size", fields, "Apply", "", move |app, all| {
            let read = |v: &Value| Some(read_decimal(&v.words().replace('%', ""))).filter(|n| *n > 0.0);
            let (account, risk) = (read(&all[0]), read(&all[1]));
            if let Some(pane) = app.pane_mut(id) {
                pane.chart.change_drawings(std::slice::from_ref(&name), |d| (d.account, d.risk) = (account, risk));
            }
        });
    }
}

/// A level as it is being written.
#[derive(Clone, PartialEq)]
struct Slot {
    is_on: bool,
    value: String,
    color: Color,
}

#[derive(Clone, PartialEq)]
struct FibEdit {
    slots: Vec<Slot>,
    prices: Vec<String>,
    fib: Fib,
    color: Color,
    width: Option<f64>,
    dash: Dash,
    /// Which one colour levels would have, even while they have their own.
    single: Color,
    /// How levels would be named, even while they aren't.
    text: FibText,
    fill: f64,
}

impl FibEdit {
    fn style(&self) -> FibStyle {
        let read = |s: &Slot| {
            let value = s.value.trim().replace(',', ".").parse::<f64>().ok().filter(|v| v.is_finite())?;
            Some(FibLevel { value, color: s.color, on: s.is_on })
        };
        let f = &self.fib;
        FibStyle {
            levels: Some(self.slots.iter().filter_map(read).collect()),
            trend: Some(f.trend),
            left: Some(f.left),
            right: Some(f.right),
            fill: Some(f.fill),
            one_color: f.one_color,
            reverse: Some(f.reverse),
            prices: Some(f.prices),
            text: Some(f.text),
            align: Some(f.align),
            rise: Some(f.rise),
            size: Some(f.size),
            log: Some(f.log),
        }
    }
}

pub struct FibDialog {
    pane: u64,
    drawing: Drawing,
    was: FibEdit,
    edit: FibEdit,
    is_log: bool,
}

impl FibDialog {
    fn new(pane: u64, drawing: Drawing, color: Color, is_log: bool) -> FibDialog {
        let fib = drawing.fib();
        let spare = Slot { is_on: false, value: String::new(), color: Color::rgb(COLORS[0]) };
        let mut slots: Vec<Slot> =
            fib.levels.iter().map(|l| Slot { is_on: l.on, value: fib_name(l.value), color: l.color }).collect();
        slots.resize(FIB_SLOTS, spare);
        let single = match fib.one_color {
            Some(OneColor::Own(color)) => color,
            _ => fib.levels.first().map_or(Color::rgb(COLORS[0]), |l| l.color),
        };
        let edit = FibEdit {
            slots,
            prices: drawing.prices().iter().map(|(_, price)| price_words(*price)).collect(),
            color,
            width: drawing.style.width,
            dash: drawing.style.dash.unwrap_or(Dash::Solid),
            single,
            text: if fib.text == FibText::None { FibText::Value } else { fib.text },
            fill: if fib.fill > 0.0 { fib.fill } else { 0.08 },
            fib,
        };
        FibDialog { pane, drawing, was: edit.clone(), edit, is_log }
    }

    /// Whether the tool can be set in this way.
    fn has(&self, option: FibOption) -> bool {
        fib_tool(self.drawing.kind).is_some_and(|t| t.options.contains(&option))
    }

    fn save(&mut self, app: &mut App) {
        app.close_dialog();
        let (e, was) = (&self.edit, &self.was);
        let fib = e.style();
        if fib == was.style() && (&e.prices, e.color, e.width, e.dash) == (&was.prices, was.color, was.width, was.dash)
        {
            return;
        }
        let prices: Vec<Option<f64>> = was.prices.iter().zip(&e.prices).map(|(s, t)| typed_price(s, t)).collect();
        let color = (e.color != was.color).then_some(e.color);
        let (width, dash) = (e.width, e.dash);
        let restyle = |s: &mut Style, fib: FibStyle| {
            s.color = color.or(s.color);
            s.width = width.or(s.width);
            s.dash = Some(dash);
            s.fib = Some(fib);
        };
        if let Some(pane) = app.pane_mut(self.pane) {
            pane.chart.change_drawings(std::slice::from_ref(&self.drawing.id), |d| {
                d.set_prices(&prices);
                restyle(&mut d.style, fib.clone());
            });
        }
        // Whether levels lie on a logarithmic scale is of this drawing alone.
        let usual = FibStyle { log: Some(false), ..fib };
        app.remember_style(self.drawing.kind, |s| restyle(s, usual.clone()));
    }
}

/// A number between nothing and one, dragged along a line.
pub fn slider(p: &Palette, value: f64, set: impl Fn(&mut App, f64) + Clone + 'static) -> View {
    let (accent, border) = (p.accent, p.border);
    let draw = move |c: &mut tickr_marks::Canvas, area: Rect, _: Option<(f64, f64)>| {
        let y = area.y + area.h / 2.0;
        let x = area.x + 7.0 + value.clamp(0.0, 1.0) * (area.w - 14.0);
        c.fill_with(border);
        c.rect(area.x + 7.0, y - 1.5, area.w - 14.0, 3.0);
        c.fill_with(accent);
        c.rect(area.x + 7.0, y - 1.5, x - area.x - 7.0, 3.0);
        c.begin();
        c.circle(x, y, 6.0);
        c.fill();
    };
    drawing(draw).height(26.0).cursor(tickr_ui::Cursor::Hand).drag(move |d| {
        let set = set.clone();
        let value = ((d.x - 7.0) / (d.area.w - 14.0)).clamp(0.0, 1.0);
        (d.phase != DragPhase::End).then(|| act(move |app| set(app, value)))
    })
}

type Change = fn(&mut FibEdit, bool);

impl Dialog for FibDialog {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let e = &self.edit;
        let f = &e.fib;
        let tick = |label: &str, is_on: bool, change: Change| {
            check(p, label, is_on, move |app, on| {
                app.with(|d: &mut FibDialog, _| change(&mut d.edit, on));
            })
        };
        let slot = |(k, s): (usize, &Slot)| {
            let shown = check(p, "", s.is_on, move |app, on| {
                app.with(|d: &mut FibDialog, _| d.edit.slots[k].is_on = on);
            });
            let typed = input(p, &format!("fib:{k}"), &s.value, move |app, words| {
                app.with(|d: &mut FibDialog, _| d.edit.slots[k].value = words.to_string());
            });
            let color = color_button(p, s.color, move |app, color| {
                app.with(|d: &mut FibDialog, _| d.edit.slots[k].color = color);
            });
            row()
                .gap(6.0)
                .width(148.0)
                .child(shown)
                .child(typed.height(26.0).width(64.0).figures())
                .child(color.width(30.0))
        };
        let widths: Vec<(Option<f64>, String)> = std::iter::once((None, "Default".to_string()))
            .chain((1..=4).map(|w| (Some(f64::from(w)), w.to_string())))
            .collect();
        let width = select(p, "fib:width", widths, &e.width, |app, w| {
            app.with(|d: &mut FibDialog, _| d.edit.width = w);
        });
        let dashes = [(Dash::Solid, "Solid"), (Dash::Dashed, "Dashed"), (Dash::Dotted, "Dotted")];
        let dashes = dashes.map(|(d, name)| (d, name.to_string())).to_vec();
        let dash = select(p, "fib:dash", dashes, &e.dash, |app, dash| {
            app.with(|d: &mut FibDialog, _| d.edit.dash = dash);
        });
        let line = row().gap(16.0);
        let line =
            line.maybe(self.has(FibOption::Trend).then(|| tick("Trend line", f.trend, |e, on| e.fib.trend = on)));
        let line = if self.has(FibOption::Extend) {
            line.child(tick("Extend left", f.left, |e, on| e.fib.left = on)).child(tick(
                "Extend right",
                f.right,
                |e, on| e.fib.right = on,
            ))
        } else {
            line
        };
        let base = self.has(FibOption::Color).then(|| {
            let color = color_button(p, e.color, |app, color| {
                app.with(|d: &mut FibDialog, _| d.edit.color = color);
            });
            labelled(p, "Base color", 110.0, row().child(color))
        });
        let is_themed = f.one_color == Some(OneColor::Theme);
        let own_color = color_button(p, e.single, |app, color| {
            app.with(|d: &mut FibDialog, _| {
                d.edit.single = color;
                d.edit.fib.one_color = Some(OneColor::Own(color));
            });
        });
        let themed = tick("Black or white, with the theme", is_themed, |e, on| {
            e.fib.one_color = Some(if on { OneColor::Theme } else { OneColor::Own(e.single) });
        });
        let single = row()
            .gap(12.0)
            .child(tick("Use one color", f.one_color.is_some(), |e, on| {
                e.fib.one_color = on.then_some(OneColor::Own(e.single));
            }))
            .child(usable(themed, f.one_color.is_some()))
            .child(usable(own_color, f.one_color.is_some() && !is_themed));
        let fill = self.has(FibOption::Fill).then(|| {
            let is_on = f.fill > 0.0;
            let shown = tick("Background", is_on, |e, on| e.fib.fill = if on { e.fill } else { 0.0 });
            let strength = slider(p, e.fill, |app, v| {
                app.with(|d: &mut FibDialog, _| {
                    d.edit.fill = v.max(0.01);
                    if d.edit.fib.fill > 0.0 {
                        d.edit.fib.fill = d.edit.fill;
                    }
                });
            });
            row().gap(12.0).child(shown).child(usable(strength.width(200.0), is_on))
        });
        let more = row()
            .gap(16.0)
            .maybe(self.has(FibOption::Reverse).then(|| tick("Reverse", f.reverse, |e, on| e.fib.reverse = on)))
            .maybe(self.has(FibOption::Prices).then(|| tick("Prices", f.prices, |e, on| e.fib.prices = on)));
        let words = vec![(FibText::Value, "Values".to_string()), (FibText::Percent, "Percents".to_string())];
        let words = select(p, "fib:text", words, &e.text, |app, text| {
            app.with(|d: &mut FibDialog, _| {
                d.edit.text = text;
                if d.edit.fib.text != FibText::None {
                    d.edit.fib.text = text;
                }
            });
        });
        let told = row().gap(12.0).child(tick("Levels", f.text != FibText::None, |e, on| {
            e.fib.text = if on { e.text } else { FibText::None };
        }));
        let told = told.child(usable(words.width(120.0), f.text != FibText::None));
        let place = self.has(FibOption::Place).then(|| {
            let across = [(Across::Left, "Left"), (Across::Center, "Center"), (Across::Right, "Right")];
            let down = [(Down::Top, "Top"), (Down::Middle, "Middle"), (Down::Bottom, "Bottom")];
            let across = across.map(|(v, name)| (v, name.to_string())).to_vec();
            let down = down.map(|(v, name)| (v, name.to_string())).to_vec();
            let across = select(p, "fib:across", across, &f.align, |app, v| {
                app.with(|d: &mut FibDialog, _| d.edit.fib.align = v);
            });
            let down = select(p, "fib:down", down, &f.rise, |app, v| {
                app.with(|d: &mut FibDialog, _| d.edit.fib.rise = v);
            });
            labelled(p, "Labels", 110.0, row().gap(8.0).child(across.grow()).child(down.grow()))
        });
        let sizes = FIB_SIZES.iter().map(|s| (*s, number_text(*s))).collect();
        let size = select(p, "fib:size", sizes, &f.size, |app, v| {
            app.with(|d: &mut FibDialog, _| d.edit.fib.size = v);
        });
        let log = self.has(FibOption::Log).then(|| {
            let own = tick("Fib levels based on log scale", f.log, |e, on| e.fib.log = on);
            usable(own, self.is_log || f.log)
        });
        let names = self.drawing.prices();
        let price = |(k, (name, _)): (usize, &(String, f64))| {
            let typed = input(p, &format!("fib:price:{k}"), &e.prices[k], move |app, words| {
                app.with(|d: &mut FibDialog, _| d.edit.prices[k] = words.to_string());
            });
            labelled(p, name, 110.0, typed)
        };
        let body = column()
            .gap(10.0)
            .pads(0.0, 10.0, 0.0, 0.0)
            .child(line)
            .maybe(base)
            .child(labelled(p, "Levels line", 110.0, row().gap(8.0).child(width.grow()).child(dash.grow())))
            .child(row().wraps().gaps(12.0, 6.0).children(e.slots.iter().enumerate().map(slot)))
            .child(single)
            .maybe(fill)
            .child(more)
            .child(told)
            .maybe(place)
            .child(labelled(p, "Font size", 110.0, size))
            .maybe(log)
            .child(separator(p))
            .children(names.iter().enumerate().map(price));
        let save = on(|d: &mut FibDialog, app| d.save(app));
        dialog(p, 520.0)
            .pad(16.0)
            .gap(12.0)
            .child(title(self.drawing.kind.title()))
            .child(column().most_height((app.size.1 - 220.0).max(200.0)).child(scroll("fib", body)))
            .child(foot(None, vec![button(p, "Cancel", act(App::close_dialog)), primary(p, "Save", save)]))
    }

    fn top(&self) -> Option<f64> {
        None
    }
}

/// Words in the middle of an empty place.
pub fn nothing(p: &Palette, words: &str) -> View {
    row().centered().pad(16.0).child(text(words.to_string()).color(p.muted))
}
