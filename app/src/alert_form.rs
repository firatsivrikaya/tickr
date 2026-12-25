//! Making an alert: what it watches, when it fires, and what it says then.

use crate::act::act;
use crate::alerting::price_text;
use crate::app::{App, Dialog, on};
use crate::calendar::{DateField, date_field};
use crate::commands::read_moment;
use crate::studies::{AlertSource, line_of};
use crate::widgets::{
    View, button, danger, dialog, foot, icons, input, labelled, note, pic, primary, select, small_icon, title,
};
use tickr_base::interval::Interval;
use tickr_base::number::{fixed, number_text, price_precision};
use tickr_base::zone::{Zone, format_time};
use tickr_chart::drawing::new_id;
use tickr_feed::time::now;
use tickr_market::symbol::{Market, market_of, ticker_of};
use tickr_shared::alerts::{Alert, AlertStudy, Condition, Hours, Term, Watches};
use tickr_shared::portfolio_alert::PortfolioAlert;
use tickr_study::catalog;
use tickr_study::def::{Needs, Params, ScriptAlert, Texts};
use tickr_ui::{Node, Palette, column, row, scroll, text};

/// A condition as it is being written.
#[derive(Clone, Default)]
struct Draft {
    source: AlertSource,
    condition: Option<Condition>,
    price: String,
    value: String,
}

const LINE_CONDITIONS: [Condition; 5] =
    [Condition::Cross, Condition::CrossUp, Condition::CrossDown, Condition::Above, Condition::Below];
const CHANNEL_CONDITIONS: [Condition; 2] = [Condition::EnterChannel, Condition::ExitChannel];
const FRAMES: [&str; 8] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

pub struct AlertForm {
    symbol: String,
    editing: Option<Alert>,
    drafts: Vec<Draft>,
    at: usize,
    /// What else on the chart a condition can be on.
    sources: Vec<AlertSource>,
    last_price: Option<f64>,
    on_close: bool,
    repeats: bool,
    expires: DateField,
    message: String,
    /// The message the chosen signal of a script brought along.
    suggested: String,
    error: String,
}

fn shown_price(price: f64) -> String {
    if price.is_finite() {
        number_text(fixed(price, price_precision(price)).parse().unwrap_or(price))
    } else {
        String::new()
    }
}

fn read(words: &str) -> Option<f64> {
    words.trim().replace(',', "").parse::<f64>().ok().filter(|v| v.is_finite())
}

/// Tells sources apart whatever is chosen of them.
fn key_of(s: &AlertSource) -> String {
    if let Some(study) = &s.study {
        return format!("{}|{:?}|{:?}", study.id, study.script, study.params);
    }
    s.line.as_ref().map_or("price".to_string(), |l| format!("line|{:?}|{:?}", l.drawing, l.part))
}

impl Draft {
    fn new(source: AlertSource, price: Option<f64>) -> Draft {
        let value = source.study.as_ref().and_then(|s| s.value).map_or(String::new(), number_text);
        Draft { source, condition: None, price: price.map_or(String::new(), shown_price), value }
    }

    fn of(term: &Term) -> Draft {
        let source = match &term.watches {
            Watches::Price => AlertSource::default(),
            Watches::Line(line) => AlertSource { line: Some(line.clone()), ..AlertSource::default() },
            Watches::Study(study) => AlertSource { study: Some(study.clone()), ..AlertSource::default() },
        };
        Draft { condition: Some(term.condition), ..Draft::new(source, Some(term.price)) }
    }

    fn conditions(&self) -> &'static [Condition] {
        let is_channel = self.source.line.as_ref().is_some_and(|l| l.offset.is_some());
        if is_channel { &CHANNEL_CONDITIONS } else { &LINE_CONDITIONS }
    }

    fn condition(&self) -> Condition {
        self.condition.unwrap_or(self.conditions()[0])
    }

    /// What it comes to. None while a number is missing.
    fn term(&self, on_close: bool, level: impl Fn(&Term) -> f64) -> Option<Term> {
        let condition = self.condition();
        if let Some(study) = &self.source.study {
            let is_script = study.script.is_some();
            let value = if study.target.is_some() { None } else { Some(read(&self.value)) };
            let value = if is_script { Some(Some(0.5)) } else { value };
            if value == Some(None) {
                return None;
            }
            let study = AlertStudy { value: value.flatten(), on_close, ..study.clone() };
            let condition = if is_script { Condition::CrossUp } else { condition };
            return Some(Term { condition, price: study.value.unwrap_or(0.0), watches: Watches::Study(study) });
        }
        if let Some(line) = &self.source.line {
            let term = Term { condition, price: 0.0, watches: Watches::Line(line.clone()) };
            let price = level(&term);
            let price = if price > 0.0 { price } else { line.from.1.max(line.to.1) };
            return Some(Term { price, ..term });
        }
        let price = read(&self.price).filter(|p| *p > 0.0)?;
        Some(Term { condition, price, watches: Watches::Price })
    }
}

/// Alerts on what a company files, for any stock.
fn financials(interval: Interval, hours: Option<Hours>) -> Vec<AlertSource> {
    let filed = catalog::built_in().iter().filter(|d| d.needs == Needs::Fundamentals);
    let source = |d: &tickr_study::def::Def| {
        let label = d.title(&Params::default(), &Texts::default());
        let study = AlertStudy {
            id: d.id.clone(),
            params: d.defaults().entries().to_vec(),
            texts: Vec::new(),
            series: vec![label.clone()],
            label,
            subject: Some(0),
            target: None,
            value: None,
            interval,
            hours,
            on_close: false,
            script: None,
        };
        AlertSource { study: Some(study), ..AlertSource::default() }
    };
    filed.map(source).collect()
}

impl AlertForm {
    fn draft(&self) -> &Draft {
        &self.drafts[self.at]
    }

    fn signals(&self) -> Vec<ScriptAlert> {
        let own = self.draft();
        if !own.source.signals.is_empty() {
            return own.source.signals.clone();
        }
        let key = key_of(&own.source);
        let charted = self.sources.iter().find(|s| key_of(s) == key && !s.signals.is_empty());
        charted.map(|s| s.signals.clone()).unwrap_or_else(|| {
            let study = own.source.study.as_ref();
            let subject = study.and_then(|s| s.subject).unwrap_or(0);
            let title = study.and_then(|s| s.series.get(subject)).cloned().unwrap_or_default();
            vec![ScriptAlert { title, message: String::new(), series: subject }]
        })
    }

    fn suggest(&mut self) {
        let subject = self.draft().source.study.as_ref().and_then(|s| s.subject);
        let next = self.signals().into_iter().find(|s| Some(s.series) == subject).map_or(String::new(), |s| s.message);
        if self.message.trim().is_empty() || self.message == self.suggested {
            self.message.clone_from(&next);
        }
        self.suggested = next;
    }

    /// Everything a condition can be on, by kind.
    fn groups(&self) -> Vec<(&'static str, AlertSource)> {
        let mut out: Vec<(&str, AlertSource)> = vec![("", AlertSource::default())];
        out.extend(self.sources.iter().filter(|s| s.study.is_some()).map(|s| ("Indicator", s.clone())));
        out.extend(self.sources.iter().filter(|s| s.line.is_some()).map(|s| ("Drawing", s.clone())));
        if market_of(&self.symbol) == Market::Us {
            let own = self.drafts.iter().filter_map(|d| d.source.study.as_ref()).next();
            let interval = own.map_or_else(|| Interval::exact("1d"), |s| Some(s.interval));
            let more = interval.map_or(Vec::new(), |i| financials(i, own.and_then(|s| s.hours)));
            let is_new = |s: &AlertSource| !self.sources.iter().any(|own| key_of(own) == key_of(s));
            out.extend(more.into_iter().filter(is_new).map(|s| ("Financials", s)));
        }
        let own = &self.draft().source;
        if !out.iter().any(|(_, s)| key_of(s) == key_of(own)) {
            out.push(("This condition", own.clone()));
        }
        out
    }

    fn change_study(&mut self, change: impl FnOnce(&mut AlertStudy)) {
        let at = self.at;
        if let Some(study) = &mut self.drafts[at].source.study {
            change(study);
        }
        self.error.clear();
    }

    fn submit(&mut self, app: &mut App) {
        let level = |t: &Term| app.alerting.term_level(&self.symbol, t);
        let mut terms = Vec::new();
        for (k, draft) in self.drafts.iter().enumerate() {
            match draft.term(self.on_close, level) {
                Some(term) => terms.push(term),
                None => {
                    self.at = k;
                    let what = if draft.source.study.is_some() { "value" } else { "price above zero" };
                    self.error = format!("Enter a {what}.");
                    return;
                }
            }
        }
        let expires = match self.expires.words.trim() {
            "" => None,
            words => match read_moment(words).filter(|t| *t > now()) {
                Some(time) => Some(time),
                None => {
                    self.error = "Pick a time in the future, or leave it empty.".to_string();
                    return;
                }
            },
        };
        let message = Some(self.message.trim().to_string()).filter(|m| !m.is_empty());
        let before = self.editing.as_ref();
        let alert = Alert {
            id: before.map_or_else(new_id, |a| a.id.clone()),
            symbol: self.symbol.clone(),
            terms,
            repeat: self.repeats,
            active: true,
            message,
            created: before.map_or(now() as f64, |a| a.created),
            fired: None,
            expires,
        };
        if Alert::read(&alert.json()).is_none() {
            self.error = "This alert can’t be kept. Check its message and its values.".to_string();
            return;
        }
        app.close_dialog();
        app.change_alerts(vec![alert], Vec::new());
    }

    fn note(&self, app: &App) -> Option<String> {
        let own = self.draft();
        if let Some(line) = &own.source.line {
            let term = Term { condition: own.condition(), price: 0.0, watches: Watches::Line(line.clone()) };
            let level = app.alerting.term_level(&self.symbol, &term);
            let label = &line.label;
            return Some(if level.is_finite() {
                format!("Follows the {label} as it moves. It is at {} now.", price_text(level))
            } else {
                const FIX: &str = "so this alert can't fire unless you extend it into a ray or an extended line.";
                format!("The {label} ends before now, {FIX}")
            });
        }
        let study = own.source.study.as_ref()?;
        let hours = match study.hours {
            Some(Hours::Regular) => ", regular hours",
            Some(Hours::Extended) => ", extended hours",
            None => "",
        };
        let signal = if study.script.is_some() { "Fires when the script's signal turns on. " } else { "" };
        let every = study.interval.name();
        Some(format!("{signal}Checked on {every} bars{hours}, on the server, so it fires with tickr closed."))
    }

    fn study_fields(&self, p: &Palette, study: &AlertStudy) -> Vec<View> {
        let field = |name: &str, view: View| labelled(p, name, 90.0, view);
        if study.script.is_some() {
            let all = self.signals().into_iter().map(|s| (Some(s.series), s.title)).collect();
            let signal = select(p, "alert:signal", all, &study.subject, |app, series| {
                app.with(|d: &mut AlertForm, _| {
                    d.change_study(|s| s.subject = series);
                    d.suggest();
                });
            });
            return vec![field("Signal", signal)];
        }
        let name = |k: usize| {
            if study.series.len() > 1 { format!("{} {}", study.label, study.series[k]) } else { study.label.clone() }
        };
        let mut watched: Vec<(Option<usize>, String)> = (0..study.series.len()).map(|k| (Some(k), name(k))).collect();
        watched.push((None, "Price (close)".to_string()));
        let subject = select(p, "alert:subject", watched, &study.subject, |app, subject| {
            app.with(|d: &mut AlertForm, _| {
                d.change_study(|s| {
                    s.subject = subject;
                    if s.target == subject || subject.is_none() && s.target.is_none() {
                        s.target = if subject.is_some() { None } else { Some(0) };
                    }
                });
            });
        });
        let mut targets: Vec<(Option<usize>, String)> =
            if study.subject.is_some() { vec![(None, "Value".to_string())] } else { Vec::new() };
        let others = (0..study.series.len()).filter(|k| Some(*k) != study.subject);
        targets.extend(others.map(|k| (Some(k), name(k))));
        let target = select(p, "alert:target", targets, &study.target, |app, target| {
            app.with(|d: &mut AlertForm, _| d.change_study(|s| s.target = target));
        });
        let mut out = vec![field("Watch", subject), self.condition_field(p), field("Compared with", target)];
        if study.target.is_none() {
            let typed = input(p, "alert:value", &self.draft().value, |app, words| {
                app.with(|d: &mut AlertForm, _| {
                    let at = d.at;
                    d.drafts[at].value = words.to_string();
                    d.error.clear();
                });
            });
            out.push(field("Value", typed.figures()));
        }
        out
    }

    fn condition_field(&self, p: &Palette) -> View {
        let own = self.draft();
        let is_channel = own.conditions().len() == 2;
        let name = |c: &Condition| (*c, format!("{}{}", c.name(), if is_channel { " channel" } else { "" }));
        let all = own.conditions().iter().map(name).collect();
        let chosen = select(p, "alert:condition", all, &own.condition(), |app, condition| {
            app.with(|d: &mut AlertForm, _| {
                let at = d.at;
                d.drafts[at].condition = Some(condition);
            });
        });
        labelled(p, "Condition", 90.0, chosen)
    }

    fn terms_view(&self, app: &App) -> Option<View> {
        let p = &app.palette;
        if self.drafts.len() < 2 {
            return None;
        }
        let level = |t: &Term| app.alerting.term_level(&self.symbol, t);
        let line = |(k, d): (usize, &Draft)| {
            let words = d.term(self.on_close, level).map_or("…".to_string(), |t| t.describe());
            let open = row().height(32.0).pad_xy(8.0, 0.0).round(6.0).ring(p.field).size(12.0).grow().shrink();
            let open = open.when(k == self.at, |n| n.back(p.active)).child(text(words).shrink());
            let open = open.press(on(move |d: &mut AlertForm, _| d.at = k));
            let remove = on(move |d: &mut AlertForm, _| {
                d.drafts.remove(k);
                d.at = if k < d.at { d.at - 1 } else { d.at }.min(d.drafts.len() - 1);
            });
            row().gap(4.0).child(open).child(small_icon(p, icons::CLOSE, "Remove this condition", remove))
        };
        let studies = self.drafts.iter().filter_map(|d| d.source.study.as_ref()).map(|s| s.interval);
        let why = match studies.min_by_key(|i| i.ms()) {
            Some(shortest) => format!(
                "Fires when all of these hold together, at most once per {} bar, the shortest timeframe here.",
                shortest.label()
            ),
            None => "Fires when all of these hold at the same price. A crossing holds only at the moment it happens."
                .to_string(),
        };
        Some(column().gap(4.0).children(self.drafts.iter().enumerate().map(line)).child(note(p, why)))
    }
}

impl Dialog for AlertForm {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let own = self.draft();
        let has_many = self.drafts.len() > 1;
        let ticker = ticker_of(&self.symbol);
        let what = match &own.source {
            _ if has_many => String::new(),
            AlertSource { line: Some(line), .. } => format!(" {}", line.label),
            AlertSource { study: Some(study), .. } => format!(" {}", study.label),
            _ => String::new(),
        };
        let verb = if self.editing.is_some() { "Edit" } else { "Create" };
        let field = |name: &str, view: View| labelled(p, name, 90.0, view);
        let mut body = column().gap(10.0).maybe(self.terms_view(app));
        if has_many {
            let all = self.groups();
            let name = |(group, s): &(&str, AlertSource)| {
                let own = match (&s.study, &s.line) {
                    (Some(study), _) => study.label.clone(),
                    (_, Some(line)) => {
                        let term =
                            Term { condition: Condition::Cross, price: 0.0, watches: Watches::Line(line.clone()) };
                        let level = app.alerting.term_level(&self.symbol, &term);
                        let now =
                            if level.is_finite() { format!(", now {}", price_text(level)) } else { String::new() };
                        format!("{}{now}", line.label)
                    }
                    _ => "Price".to_string(),
                };
                if group.is_empty() { own } else { format!("{group}: {own}") }
            };
            let names = all.iter().map(|one| (key_of(&one.1), name(one))).collect();
            let chosen = select(p, "alert:source", names, &key_of(&own.source), |app, key| {
                app.with(|d: &mut AlertForm, _| {
                    let source = d.groups().into_iter().find(|(_, s)| key_of(s) == key).map(|(_, s)| s);
                    let price = d.last_price;
                    let at = d.at;
                    d.drafts[at] = Draft::new(source.unwrap_or_default(), price);
                });
            });
            body = body.child(field("Condition on", chosen));
            if let Some(study) = &own.source.study {
                let mut frames: Vec<Interval> = FRAMES.iter().filter_map(|i| Interval::exact(i)).collect();
                if !frames.contains(&study.interval) {
                    frames.push(study.interval);
                    frames.sort_by_key(|i| i.ms());
                }
                let frames = frames.into_iter().map(|i| (i, i.label())).collect();
                let chosen = select(p, "alert:interval", frames, &study.interval, |app, interval| {
                    app.with(|d: &mut AlertForm, _| d.change_study(|s| s.interval = interval));
                });
                body = body.child(field("Timeframe", chosen));
            }
        }
        body = body.maybe(self.note(app).map(|words| note(p, words)));
        match &own.source {
            AlertSource { study: Some(study), .. } => body = body.children(self.study_fields(p, study)),
            AlertSource { line: Some(_), .. } => body = body.child(self.condition_field(p)),
            _ => {
                let submit = on(|d: &mut AlertForm, app| d.submit(app));
                let price = input(p, "alert:price", &own.price, |app, words| {
                    app.with(|d: &mut AlertForm, _| {
                        let at = d.at;
                        d.drafts[at].price = words.to_string();
                        d.error.clear();
                    });
                });
                let price = price.figures().submit(submit).when(!has_many, Node::focused);
                body = body.child(self.condition_field(p)).child(field("Price", price));
            }
        }
        let add = on(|d: &mut AlertForm, _| {
            let used: Vec<String> = d.drafts.iter().map(|d| key_of(&d.source)).collect();
            let next = d.sources.iter().find(|s| s.study.is_some() && !used.contains(&key_of(s))).cloned();
            let had_study = d.drafts.iter().any(|d| d.source.study.is_some());
            if let Some(study) = next.as_ref().and_then(|s| s.study.as_ref()).filter(|_| !had_study) {
                d.on_close = study.on_close;
            }
            d.drafts.push(Draft::new(next.unwrap_or_default(), d.last_price));
            d.at = d.drafts.len() - 1;
        });
        let add = row().height(30.0).pad_xy(8.0, 0.0).gap(6.0).round(6.0).hover_back(p.hover).press(add);
        body = body.child(row().child(add.child(pic(icons::PLUS)).child(text("Add condition"))));
        if self.drafts.iter().any(|d| d.source.study.is_some()) {
            let all = vec![(true, "Once per bar close".to_string()), (false, "On every tick".to_string())];
            let chosen = select(p, "alert:when", all, &self.on_close, |app, on_close| {
                app.with(|d: &mut AlertForm, _| d.on_close = on_close);
            });
            body = body.child(field("Check", chosen));
        }
        let repeats = vec![(false, "Only once".to_string()), (true, "Every time".to_string())];
        let repeats = select(p, "alert:repeat", repeats, &self.repeats, |app, repeats| {
            app.with(|d: &mut AlertForm, _| d.repeats = repeats);
        });
        let expires = date_field(p, "alert:expires", &self.expires, true, 32.0, |app, change| {
            app.with(|d: &mut AlertForm, _| change(&mut d.expires));
        });
        let message = input(p, "alert:message", &self.message, |app, words| {
            app.with(|d: &mut AlertForm, _| d.message = words.to_string());
        });
        body = body
            .child(field("Trigger", repeats))
            .child(field("Expires", expires))
            .child(note(p, "Leave empty to keep it until you turn it off."))
            .child(field("Message", message.placeholder("Optional note")))
            .maybe((!self.error.is_empty()).then(|| text(self.error.clone()).size(12.0).color(p.down_text)));
        let delete = self.editing.as_ref().map(|a| {
            let id = a.id.clone();
            danger(
                p,
                "Delete",
                act(move |app| {
                    app.close_dialog();
                    app.delete_alert(&id);
                }),
            )
        });
        let save = on(|d: &mut AlertForm, app| d.submit(app));
        let label = if self.editing.is_some() { "Save" } else { "Create" };
        dialog(p, 420.0)
            .pad(16.0)
            .gap(12.0)
            .child(title(format!("{verb} alert on {ticker}{what}")))
            .child(column().most_height((app.size.1 - 200.0).max(200.0)).child(scroll("alert", body)))
            .child(foot(delete, vec![button(p, "Cancel", act(App::close_dialog)), primary(p, label, save)]))
    }
}

/// What the alert on the whole portfolio watches.
struct PortfolioForm {
    loss: String,
    moved: String,
    message: String,
    editing: Option<PortfolioAlert>,
    error: String,
}

impl PortfolioForm {
    fn submit(&mut self, app: &mut App) {
        let number = |words: &str| {
            if words.trim().is_empty() { Some(None) } else { read(words).filter(|v| *v > 0.0).map(Some) }
        };
        let (Some(loss_over), Some(move_over)) = (number(&self.loss), number(&self.moved)) else {
            self.error = "Enter numbers above zero.".to_string();
            return;
        };
        if loss_over.is_none() && move_over.is_none() {
            self.error = "Enter at least one of the two.".to_string();
            return;
        }
        let created = self.editing.as_ref().map_or(now() as f64, |a| a.created);
        let message = Some(self.message.trim().to_string()).filter(|m| !m.is_empty());
        app.close_dialog();
        app.set_portfolio_alert(Some(PortfolioAlert { loss_over, move_over, active: true, created, message }));
    }
}

impl Dialog for PortfolioForm {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        const NOTE: &str = "Judged on the server from your trades and live prices, so it fires with tickr closed. \
                            Leave a check empty to skip it.";
        type Set = fn(&mut PortfolioForm) -> &mut String;
        let submit = || on(|d: &mut PortfolioForm, app| d.submit(app));
        let field = |name: &'static str, value: &str, hint: &'static str, set: Set| {
            let typed = input(p, &format!("portfolio-alert:{name}"), value, move |app, words| {
                app.with(|d: &mut PortfolioForm, _| {
                    *set(d) = words.to_string();
                    d.error.clear();
                });
            });
            labelled(p, name, 150.0, typed.placeholder(hint).submit(submit()))
        };
        let delete = self.editing.is_some().then(|| {
            danger(
                p,
                "Delete",
                act(|app| {
                    app.close_dialog();
                    app.delete_portfolio_alert();
                }),
            )
        });
        let label = if self.editing.is_some() { "Save" } else { "Create" };
        dialog(p, 420.0)
            .pad(16.0)
            .gap(12.0)
            .child(title("Alert on the portfolio"))
            .child(note(p, NOTE))
            .child(field("Day loss over ($)", &self.loss, "500", |d| &mut d.loss))
            .child(field("Any holding moves (%)", &self.moved, "5", |d| &mut d.moved))
            .child(field("Message", &self.message, "Optional note", |d| &mut d.message))
            .maybe((!self.error.is_empty()).then(|| text(self.error.clone()).size(12.0).color(p.down_text)))
            .child(foot(delete, vec![button(p, "Cancel", act(App::close_dialog)), primary(p, label, submit())]))
    }
}

impl App {
    /// Everything on a chart of the symbol that an alert can watch, the last price there, and its interval.
    fn alert_sources(&self, symbol: &str) -> (Vec<AlertSource>, Option<f64>) {
        let active = self.active();
        let pane = std::iter::once(active).chain(&self.panes).find(|p| p.symbol() == symbol);
        let Some(pane) = pane else { return (Vec::new(), None) };
        let studies = pane.settings.studies.iter().filter_map(|i| self.study_source(pane, i));
        let drawn = pane
            .chart
            .drawings()
            .iter()
            .flat_map(|d| crate::drawing_alerts::targets(d).into_iter().map(move |t| (d, t)));
        let lines = drawn.map(|(d, t)| AlertSource { line: Some(line_of(pane, d, &t)), ..AlertSource::default() });
        (studies.chain(lines).collect(), pane.last_price())
    }

    fn open_alert(&mut self, symbol: &str, drafts: Vec<Draft>, editing: Option<Alert>) {
        let (sources, last_price) = self.alert_sources(symbol);
        let studies: Vec<&AlertStudy> = drafts.iter().filter_map(|d| d.source.study.as_ref()).collect();
        let on_close = studies.iter().all(|s| s.on_close);
        let has_signal = studies.iter().any(|s| s.script.is_some());
        let lines = drafts.iter().filter_map(|d| d.source.line.as_ref());
        if let Some(from) = lines.filter(|l| l.hours.is_some()).map(|l| l.from.0.min(l.to.0)).min() {
            self.want_sessions(symbol, from);
        }
        let until = editing.as_ref().and_then(|a| a.expires).filter(|t| *t > now());
        let words = until.map_or(String::new(), |t| format_time(t, "yyyy-MM-dd HH:mm", &Zone::local()));
        let mut form = AlertForm {
            symbol: symbol.to_string(),
            drafts,
            at: 0,
            sources,
            last_price,
            on_close,
            repeats: editing.as_ref().is_some_and(|a| a.repeat),
            expires: DateField::new(&words),
            message: editing.as_ref().and_then(|a| a.message.clone()).unwrap_or_default(),
            suggested: String::new(),
            error: String::new(),
            editing,
        };
        if has_signal && form.editing.is_none() {
            form.suggest();
        }
        self.open(form);
    }

    pub fn new_alert(&mut self, symbol: &str, source: AlertSource, price: Option<f64>) {
        self.open_alert(symbol, vec![Draft::new(source, price)], None);
    }

    /// Asks for an alert on a price of the active chart, its last one unless another is given.
    pub fn new_price_alert(&mut self, price: Option<f64>) {
        if self.is_open::<AlertForm>() {
            return;
        }
        let pane = self.active();
        let (symbol, last) = (pane.settings.symbol.clone(), pane.last_price());
        if let Some(price) = price.or(last) {
            self.new_alert(&symbol, AlertSource::default(), Some(price));
        }
    }

    pub fn edit_alert(&mut self, id: &str) {
        if let Some(alert) = self.alerting.get(id).cloned() {
            let drafts = alert.terms.iter().map(Draft::of).collect();
            self.open_alert(&alert.symbol.clone(), drafts, Some(alert));
        }
    }

    pub fn edit_bell(&mut self, drawing: &str) {
        let is_its =
            |a: &&Alert| a.terms.iter().any(|t| t.line().is_some_and(|l| l.drawing.as_deref() == Some(drawing)));
        if let Some(id) = self.alerting.alerts.iter().find(is_its).map(|a| a.id.clone()) {
            self.edit_alert(&id);
        }
    }

    pub fn edit_portfolio_alert(&mut self) {
        if !self.alerting.is_connected {
            let why = "It knows your trades and prices, so they fire with tickr closed.";
            self.toast("Portfolio alerts need the tickr server", why);
            return;
        }
        let editing = self.alerting.portfolio.clone();
        let words = |v: Option<f64>| v.map_or(String::new(), number_text);
        self.open(PortfolioForm {
            loss: words(editing.as_ref().and_then(|a| a.loss_over)),
            moved: words(editing.as_ref().and_then(|a| a.move_over)),
            message: editing.as_ref().and_then(|a| a.message.clone()).unwrap_or_default(),
            editing,
            error: String::new(),
        });
    }
}
