//! Writing a rule: a line of an indicator against another, the price, or a number.

use crate::act::act;
use crate::app::{App, Dialog, on};
use crate::bundled::BUNDLED;
use crate::scripts::{Library, study_id};
use crate::widgets::{View, button, dialog, foot, input, labelled, number_input, primary, select, title};
use std::rc::Rc;
use tickr_base::interval::Interval;
use tickr_base::number::number_text;
use tickr_chart::drawing::new_id;
use tickr_feed::time::now;
use tickr_server::list_alerts::ListAlert;
use tickr_study::catalog;
use tickr_study::def::{Def, Input, InputKind, Texts};
use tickr_study::instance::Defs;
use tickr_study::rules::{self, Comparison, Operand, Rule};
use tickr_ui::{column, scroll, text};

type Done = Rc<dyn Fn(&mut App, Rule, Interval)>;

pub struct RuleForm {
    title: String,
    action: &'static str,
    rule: Rule,
    value: String,
    /// None where the rule brings no interval of its own.
    interval: Option<Interval>,
    /// Whether scripts can be used in it.
    with_scripts: bool,
    done: Done,
}

const INTERVALS: [&str; 7] = ["5m", "15m", "30m", "1h", "4h", "1d", "1w"];

/// The rule an indicator begins with.
fn starter(def: &Def) -> Rule {
    let params = def.defaults();
    if let Some(signal) = def.alerts.first().filter(|_| def.id.starts_with("script:")) {
        return rules::signal(&def.id, params, signal.series);
    }
    let first = Operand::Plot(rules::plots(def, &params).first().map_or(0, |p| p.0));
    let (left, right) = if def.overlay {
        (Operand::Price, first)
    } else {
        (first, Operand::Value(def.range.map_or(0.0, |(low, high)| (low + high) / 2.0)))
    };
    Rule { id: def.id.clone(), params, left, op: Comparison::Above, right }
}

/// The kind of thing on a side, whatever its number is.
fn side(o: Operand) -> Option<Option<usize>> {
    match o {
        Operand::Price => None,
        Operand::Value(_) => Some(None),
        Operand::Plot(k) => Some(Some(k)),
    }
}

impl RuleForm {
    fn signal(&self, def: &Def) -> bool {
        let Operand::Plot(plot) = self.rule.left else { return false };
        self.rule.is_script() && def.alerts.iter().any(|a| a.series == plot)
    }

    /// Keeps a line from being compared with itself, and off lines the settings took away.
    fn settle(&mut self, def: &Def) {
        let plots = rules::plots(def, &self.rule.params);
        if self.signal(def) {
            return;
        }
        let first = Operand::Plot(plots.first().map_or(0, |p| p.0));
        for own in [&mut self.rule.left, &mut self.rule.right] {
            if let Operand::Plot(k) = *own
                && !plots.iter().any(|p| p.0 == k)
            {
                *own = first;
            }
        }
        if side(self.rule.left) == side(self.rule.right) {
            let other = plots.iter().find(|p| self.rule.left != Operand::Plot(p.0)).map(|p| Operand::Plot(p.0));
            let is_price = self.rule.left == Operand::Price;
            self.rule.right = other.filter(|_| is_price).unwrap_or(Operand::Price);
        }
    }
}

/// A field for one of an indicator's settings, by its kind.
pub fn setting(app: &App, id: &str, own: &Input, value: f64, set: impl Fn(&mut App, f64) + Clone + 'static) -> View {
    let p = &app.palette;
    match &own.kind {
        InputKind::Toggle => {
            crate::widgets::check(p, "", value != 0.0, move |app, on| set(app, f64::from(u8::from(on))))
        }
        InputKind::Choice(names) => {
            let all = names.iter().enumerate().map(|(k, name)| (k, name.to_string())).collect();
            select(p, id, all, &(value as usize), move |app, k| set(app, k as f64)).height(28.0)
        }
        _ => number_input(app, id, value, set),
    }
}

/// Everything a rule can go by, with what it is a part of.
fn usable(library: &Library, with_scripts: bool) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if with_scripts {
        let mine = library.all().into_iter().map(|s| (study_id(&s.id), format!("My script: {}", s.name)));
        out.extend(mine.filter(|(id, _)| library.find(id).is_some()));
    }
    out.extend(rules::indicators().map(|d| (d.id.clone(), d.name.clone())));
    if with_scripts {
        let (own, others): (Vec<_>, Vec<_>) = BUNDLED.iter().partition(|b| b.is_own());
        out.extend(own.iter().map(|b| (study_id(b.id), b.name.to_string())));
        out.extend(others.iter().map(|b| (study_id(b.id), format!("{} by {}", b.name, b.author))));
    }
    out
}

impl Dialog for RuleForm {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let own = &self.rule;
        let field = |name: &str, view: View| labelled(p, name, 150.0, view.height(28.0));
        let all = usable(&app.scripts, self.with_scripts);
        let chosen = select(p, "rule:id", all, &own.id, |app, id| {
            let Some(def) = app.scripts.find(&id) else { return };
            app.with(|d: &mut RuleForm, _| {
                d.rule = starter(&def);
                if let Operand::Value(v) = d.rule.right {
                    d.value = number_text(v);
                }
            });
        });
        let mut body = column().gap(8.0).child(field("Indicator", chosen));
        let Some(def) = app.scripts.find(&own.id) else {
            return dialog(p, 440.0).child(body);
        };
        let is_plain =
            |i: &&Input| i.key != "shift" && !i.style && !matches!(i.kind, InputKind::Text(_) | InputKind::Color);
        for i in def.inputs.iter().filter(is_plain) {
            let (key, low, high) = (i.key.clone(), i.min, i.max);
            let value = def.params(&own.params).get(&i.key).unwrap_or(i.value);
            let set = move |app: &mut App, v: f64| {
                let v = v.max(low.unwrap_or(f64::NEG_INFINITY)).min(high.unwrap_or(f64::INFINITY));
                let found = app.with(|d: &mut RuleForm, _| {
                    d.rule.params.set(&key, v);
                    d.rule.id.clone()
                });
                if let Some(def) = found.and_then(|id| app.scripts.find(&id)) {
                    app.with(|d: &mut RuleForm, _| d.settle(&def));
                }
            };
            body = body.child(field(&i.label, setting(app, &format!("rule:{}", i.key), i, value, set)));
        }
        let plots = rules::plots(&def, &own.params);
        let is_single = plots.len() == 1;
        let whole = def.title(&own.params, &Texts::default());
        let lines: Vec<(Option<Option<usize>>, String)> = plots
            .iter()
            .map(|(k, name)| (Some(Some(*k)), if is_single { whole.clone() } else { name.clone() }))
            .collect();
        let signals = def.alerts.iter().filter(|_| own.is_script());
        let mut left: Vec<_> = signals.map(|a| (Some(Some(a.series)), format!("Signal: {}", a.title))).collect();
        left.extend(lines.iter().cloned());
        left.push((None, "Price".to_string()));
        let next = def.clone();
        let left = select(p, "rule:left", left, &side(own.left), move |app, chosen| {
            app.with(|d: &mut RuleForm, _| {
                let was_signal = d.signal(&next);
                d.rule.left = chosen.flatten().map_or(Operand::Price, Operand::Plot);
                if d.signal(&next) {
                    let Operand::Plot(k) = d.rule.left else { return };
                    d.rule = rules::signal(&next.id, d.rule.params.clone(), k);
                } else if was_signal {
                    d.rule.right = Operand::Price;
                }
                d.settle(&next);
            });
        });
        body = body.child(field("Line", left));
        if !self.signal(&def) {
            let ops = Comparison::ALL.map(|(op, _, name)| (op, name.to_string())).to_vec();
            let op = select(p, "rule:op", ops, &own.op, |app, op| {
                app.with(|d: &mut RuleForm, _| d.rule.op = op);
            });
            let mut right = vec![(Some(None), "A value".to_string()), (None, "Price".to_string())];
            right.extend(lines);
            right.retain(|(k, _)| *k != side(own.left));
            let next = def.clone();
            let right = select(p, "rule:right", right, &side(own.right), move |app, chosen| {
                app.with(|d: &mut RuleForm, _| {
                    d.rule.right = match chosen {
                        None => Operand::Price,
                        Some(Some(k)) => Operand::Plot(k),
                        Some(None) => Operand::Value(d.value.trim().parse().unwrap_or(0.0)),
                    };
                    d.settle(&next);
                });
            });
            body = body.child(field("Condition", op)).child(field("Compared with", right));
            if matches!(own.right, Operand::Value(_)) {
                let value = input(p, "rule:value", &self.value, |app, words| {
                    app.with(|d: &mut RuleForm, _| {
                        d.value = words.to_string();
                        d.rule.right = Operand::Value(words.trim().parse().unwrap_or(0.0));
                    });
                });
                body = body.child(field("Value", value.figures()));
            }
        }
        if let Some(interval) = &self.interval {
            let all = INTERVALS.iter().filter_map(|i| Interval::exact(i)).map(|i| (i, i.label())).collect();
            let chosen = select(p, "rule:interval", all, interval, |app, i| {
                app.with(|d: &mut RuleForm, _| d.interval = Some(i));
            });
            body = body.child(field("Timeframe", chosen));
        }
        let done = on(|d: &mut RuleForm, app| {
            app.close_dialog();
            let interval = d.interval.unwrap_or(app.active().settings.interval);
            (d.done.clone())(app, d.rule.clone(), interval);
        });
        let told = text(own.describe(&*app.scripts)).flows().color(p.muted).size(12.0);
        dialog(p, 440.0)
            .pad(16.0)
            .gap(12.0)
            .child(title(self.title.clone()))
            .child(column().most_height((app.size.1 - 220.0).max(200.0)).child(scroll("rule", body)))
            .child(told)
            .child(foot(None, vec![button(p, "Cancel", act(App::close_dialog)), primary(p, self.action, done)]))
    }
}

impl App {
    pub fn write_rule(
        &mut self,
        title: &str,
        action: &'static str,
        rule: Option<Rule>,
        interval: Option<Interval>,
        with_scripts: bool,
        done: impl Fn(&mut App, Rule, Interval) + 'static,
    ) {
        let usual = || catalog::find("rsi").map(starter);
        let Some(rule) = rule.or_else(usual) else { return };
        let value = if let Operand::Value(v) = rule.right { number_text(v) } else { "0".to_string() };
        let title = title.to_string();
        self.open(RuleForm { title, action, rule, value, interval, with_scripts, done: Rc::new(done) });
    }

    pub fn edit_list_alert(&mut self, list: &str, id: Option<&str>) {
        if !self.alerting.is_connected {
            let why = "They are checked there, so they fire with tickr closed.";
            self.toast("Watchlist alerts need the tickr server", why);
            return;
        }
        let existing = id.and_then(|id| self.alerting.lists.iter().find(|a| a.id == id)).cloned();
        let own = self.settings.watchlists.iter().find(|l| l.id == list);
        let name = own.map(|l| l.name.clone()).or_else(|| existing.as_ref().map(|a| a.list_name.clone()));
        let name = name.unwrap_or_else(|| "List".to_string());
        let symbols = own.map(|l| l.symbols.clone()).or_else(|| existing.as_ref().map(|a| a.symbols.clone()));
        let symbols = symbols.unwrap_or_default();
        let (verb, action) = if existing.is_some() { ("Edit alert", "Save") } else { ("Alert", "Create alert") };
        let rule = existing.as_ref().map(|a| a.rule.clone());
        let interval = existing.as_ref().map(|a| a.interval).or_else(|| Interval::exact("1d"));
        let list = list.to_string();
        self.write_rule(&format!("{verb} on {name}"), action, rule, interval, false, move |app, rule, interval| {
            let alert = ListAlert {
                id: existing.as_ref().map_or_else(new_id, |a| a.id.clone()),
                list: list.clone(),
                list_name: name.chars().take(60).collect(),
                symbols: symbols.clone(),
                rule,
                interval,
                active: true,
                created: existing.as_ref().map_or(now() as f64, |a| a.created),
                message: existing.as_ref().and_then(|a| a.message.clone()),
            };
            let mut all = app.alerting.lists.clone();
            match all.iter_mut().find(|a| a.id == alert.id) {
                Some(own) => *own = alert,
                None => all.push(alert),
            }
            app.change_list_alerts(all);
        });
    }
}
