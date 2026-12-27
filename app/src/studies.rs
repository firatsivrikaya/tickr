//! What can be done with the indicators and drawings on a chart, and the menus that offer it.

use crate::app::App;
use crate::drawing_alerts::{Target, targets};
use crate::menu::{Item, item, pick, sub};
use crate::pane::Pane;
use crate::prompt::{COLORS, Value};
use crate::scripts::script_of;
use std::rc::Rc;
use tickr_base::color::Color;
use tickr_base::date::DAY;
use tickr_base::interval::Interval;
use tickr_base::number::{format_price, price_precision};
use tickr_chart::chart::{Chart, MenuAt, Pane as Part};
use tickr_chart::drawing::{Drawing, Family, Kind, Style as DrawnStyle, new_id};
use tickr_chart::look::{Dash, hex_text};
use tickr_chart::price_bars::Style;
use tickr_chart::scales::Mode;
use tickr_market::symbol::{Market, market_of};
use tickr_shared::alerts::{AlertLine, AlertStudy, Hours, study_text};
use tickr_shared::hash_script;
use tickr_study::def::{Def, Needs, ScriptAlert};
use tickr_study::instance::{self, Defs, Frames, Instance};

/// Something an alert can be on: a line that is drawn, an indicator, or the signals of a script.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct AlertSource {
    pub line: Option<AlertLine>,
    pub study: Option<AlertStudy>,
    pub signals: Vec<ScriptAlert>,
}

const COMMON: [&str; 18] =
    ["1s", "5s", "15s", "30s", "1m", "3m", "5m", "15m", "30m", "45m", "1h", "2h", "4h", "1d", "1w", "1M", "3M", "12M"];

type SetFrames = Rc<dyn Fn(&mut App, Frames)>;

fn ask_frames(app: &mut App, own: Interval, current: &Frames, set: SetFrames) {
    let mut all: Vec<Interval> = COMMON.iter().filter_map(|i| Interval::exact(i)).collect();
    for i in [Some(own), current.from, current.to].into_iter().flatten() {
        if !all.contains(&i) {
            all.push(i);
        }
    }
    all.sort_by(|a, b| Frames::rank(*a).total_cmp(&Frames::rank(*b)));
    let names: Vec<String> = std::iter::once("any".to_string()).chain(all.iter().map(|i| i.label())).collect();
    let at = |i: Option<Interval>| i.and_then(|i| all.iter().position(|own| *own == i)).map_or(0, |k| k + 1);
    let fields = vec![
        ("Shortest".to_string(), Value::One(names.clone(), at(current.from))),
        ("Longest".to_string(), Value::One(names, at(current.to))),
    ];
    app.ask_fields("Show on timeframes", fields, "Save", "", move |app, answers| {
        let chosen = |v: &Value| v.at().checked_sub(1).map(|k| all[k]);
        let (mut from, mut to) = (chosen(&answers[0]), chosen(&answers[1]));
        if from.zip(to).is_some_and(|(from, to)| Frames::rank(from) > Frames::rank(to)) {
            std::mem::swap(&mut from, &mut to);
        }
        set(app, Frames { from, to });
    });
}

/// Offers on which intervals something shows.
pub fn frames_item(own: Interval, current: &Frames, set: impl Fn(&mut App, Frames) + 'static) -> Item {
    let (current, set): (Frames, SetFrames) = (*current, Rc::new(set));
    sub("Show on", move |_| {
        let quick = [
            Frames::default(),
            Frames { from: Some(own), to: Some(own) },
            Frames { from: Some(own), to: None },
            Frames { from: None, to: Some(own) },
        ];
        let chosen = current.label();
        let is_quick = quick.iter().any(|f| f.label() == chosen);
        let one = |f: &Frames| -> Item {
            let (f, set) = (*f, set.clone());
            let label = f.label();
            let is_on = label == chosen;
            item(label, move |app| set(app, f)).checked(is_on).into()
        };
        let mut out: Vec<Item> = quick.iter().map(one).collect();
        if !is_quick {
            out.push(item(chosen, |_| {}).checked(true).into());
        }
        let (current, set) = (current, set.clone());
        out.push(Item::Line);
        out.push(item("Custom range…", move |app| ask_frames(app, own, &current, set.clone())).into());
        out
    })
}

fn hours_of(pane: &Pane) -> Option<Hours> {
    pane.sessions.as_ref()?;
    Some(if pane.settings.extended_hours { Hours::Extended } else { Hours::Regular })
}

pub fn line_of(pane: &Pane, d: &Drawing, target: &Target) -> AlertLine {
    let shape = &target.shape;
    AlertLine {
        from: shape.from,
        to: shape.to,
        reach: shape.reach,
        offset: shape.offset,
        log: pane.chart.mode() == Mode::Log,
        hours: hours_of(pane),
        daily: pane.settings.interval.ms() >= DAY,
        drawing: Some(d.id.clone()),
        part: target.part.clone(),
        label: target.label.clone(),
    }
}

/// What drawings have in common, if they do.
fn shared<T: PartialEq>(mut all: impl Iterator<Item = T>) -> Option<T> {
    let first = all.next()?;
    all.all(|own| own == first).then_some(first)
}

fn style_items(id: u64, drawings: &[Drawing]) -> Vec<Item> {
    let ids_of = |is_its: fn(&Drawing) -> bool| -> Rc<[String]> {
        drawings.iter().filter(|d| d.kind.is_styled() && is_its(d)).map(|d| d.id.clone()).collect()
    };
    let styled = ids_of(|_| true);
    if styled.is_empty() {
        return Vec::new();
    }
    let styles = |ids: &[String]| {
        let own = drawings.iter().filter(|d| ids.contains(&d.id));
        own.map(|d| d.style.clone()).collect::<Vec<DrawnStyle>>()
    };
    let set = |ids: &Rc<[String]>, change: Rc<dyn Fn(&mut DrawnStyle)>| {
        let ids = ids.clone();
        move |app: &mut App| app.restyle(id, &ids, |s| change(s))
    };
    let mut out = vec![Item::Line];
    let colored = ids_of(|d| !matches!(d.kind, Kind::Fib | Kind::FibExtension));
    if !colored.is_empty() {
        let own = shared(styles(&colored).iter().map(|s| s.color)).flatten();
        let choice = |rgb: u32| {
            let color = Color::rgb(rgb);
            let set = set(&colored, Rc::new(move |s| s.color = Some(color)));
            pick("", own == Some(color), set).color(color).hint(hex_text(color))
        };
        let mut all: Vec<_> = COLORS.into_iter().map(choice).collect();
        let is_other = own.is_some_and(|own| !COLORS.iter().any(|c| Color::rgb(*c) == own));
        let from = own.unwrap_or(Color::rgb(COLORS[0]));
        let any = pick("", is_other, move |app| {
            let ids = colored.clone();
            app.menu = None;
            app.choose_color(from, move |app, color| app.restyle(id, &ids, |s| s.color = Some(color)));
        });
        all.push(any.hint("Custom color…"));
        out.push(Item::Choices { caption: "Color".to_string(), all, closes: false });
    }
    let lines = ids_of(|d| !d.kind.is_note());
    let own = shared(styles(&styled).iter().map(|s| s.width)).flatten();
    let width = |w: u32| {
        let w = f64::from(w);
        pick(format!("{w}"), own == Some(w), set(&styled, Rc::new(move |s| s.width = Some(w))))
    };
    let caption = if lines.is_empty() { "Size" } else { "Width" };
    out.push(Item::Choices { caption: caption.to_string(), all: (1..=4).map(width).collect(), closes: false });
    if !lines.is_empty() {
        let own = shared(styles(&lines).iter().map(|s| s.dash.unwrap_or(Dash::Solid)));
        let all = [(Dash::Solid, "—", "Solid"), (Dash::Dashed, "- -", "Dashed"), (Dash::Dotted, "···", "Dotted")];
        let line = |(dash, label, hint): (Dash, &str, &str)| {
            pick(label, own == Some(dash), set(&lines, Rc::new(move |s| s.dash = Some(dash)))).hint(hint)
        };
        let all = all.into_iter().map(line).collect();
        out.push(Item::Choices { caption: "Line".to_string(), all, closes: false });
    }
    out
}

impl App {
    pub fn change_study(&mut self, id: u64, uid: &str, change: impl FnOnce(&mut Instance)) {
        let Some(pane) = self.pane(id) else { return };
        let mut all = pane.settings.studies.clone();
        if let Some(own) = all.iter_mut().find(|i| i.uid == uid) {
            change(own);
            self.set_studies(id, all);
        }
    }

    pub fn add_study(&mut self, id: u64, def: &Def) {
        let Some(pane) = self.pane(id) else { return };
        let mut all = pane.settings.studies.clone();
        let one = Instance { uid: new_id(), id: def.id.clone(), params: def.defaults(), ..Instance::default() };
        instance::add(&mut all, one);
        self.set_studies(id, all);
    }

    pub fn remove_studies(&mut self, id: u64, uids: &[String]) {
        let Some(pane) = self.pane(id) else { return };
        let before = pane.settings.studies.clone();
        let mut after: Vec<Instance> = before.iter().filter(|i| !uids.contains(&i.uid)).cloned().collect();
        instance::keep_sourced(&mut after);
        let removed: Vec<Instance> = before.iter().filter(|i| !after.iter().any(|a| a.uid == i.uid)).cloned().collect();
        let title = match &removed[..] {
            [] => return,
            [one] => format!("Removed {}", self.study_label(&before, one)),
            all => format!("Removed {} indicators", all.len()),
        };
        self.set_studies(id, after);
        self.undo_toast(&title, move |app| {
            let Some(pane) = app.pane(id) else { return };
            let current = pane.settings.studies.clone();
            let is_wanted = |i: &&Instance| [&current, &removed].iter().any(|all| all.iter().any(|c| c.uid == i.uid));
            let newest = |i: &Instance| current.iter().find(|c| c.uid == i.uid).unwrap_or(i).clone();
            let restored = before.iter().filter(is_wanted).map(newest);
            let added = current.iter().filter(|c| !before.iter().any(|b| b.uid == c.uid)).cloned();
            let all = restored.chain(added).collect();
            app.set_studies(id, all);
        });
    }

    fn is_overlay(&self, one: &Instance) -> bool {
        self.scripts.find(&one.id).is_some_and(|d| d.overlay)
    }

    /// Moves an indicator among those drawn in the same way as it.
    fn move_study(&mut self, id: u64, uid: &str, by: isize) {
        let Some(pane) = self.pane(id) else { return };
        let mut all = pane.settings.studies.clone();
        let Some(own) = all.iter().find(|i| i.uid == uid).cloned() else { return };
        let kind = self.is_overlay(&own);
        let places: Vec<usize> = (0..all.len()).filter(|k| self.is_overlay(&all[*k]) == kind).collect();
        let mut peers: Vec<Instance> = places.iter().map(|k| all[*k].clone()).collect();
        let Some(at) = peers.iter().position(|i| i.uid == uid) else { return };
        let to = at.saturating_add_signed(by).min(peers.len() - 1);
        if to == at {
            return;
        }
        let one = peers.remove(at);
        peers.insert(to, one);
        places.into_iter().zip(peers).for_each(|(k, own)| all[k] = own);
        self.set_studies(id, all);
    }

    pub fn study_items(&self, id: u64, uid: &str) -> Vec<Item> {
        let Some(pane) = self.pane(id) else { return Vec::new() };
        let all = &pane.settings.studies;
        let found = all.iter().find(|i| i.uid == uid).and_then(|i| Some((i, self.scripts.find(&i.id)?)));
        let Some((own, def)) = found else { return Vec::new() };
        let peers: Vec<&Instance> = all.iter().filter(|i| self.is_overlay(i) == def.overlay).collect();
        let is_first = peers.first().is_some_and(|i| i.uid == uid);
        let is_last = peers.last().is_some_and(|i| i.uid == uid);
        let name = Rc::new(uid.to_string());
        let of = |job: fn(&mut App, u64, &str)| {
            let name = name.clone();
            move |app: &mut App| job(app, id, &name)
        };
        let moved = |by: isize| {
            let name = name.clone();
            move |app: &mut App| app.move_study(id, &name, by)
        };
        let mut out: Vec<Item> = vec![
            item("Settings…", of(App::open_study_settings)).into(),
            item(
                if own.hidden { "Show" } else { "Hide" },
                of(|app, id, uid| {
                    app.change_study(id, uid, |i| i.hidden = !i.hidden);
                }),
            )
            .into(),
        ];
        let (framed, interval) = (name.clone(), pane.settings.interval);
        out.push(frames_item(interval, &own.frames, move |app, frames| {
            app.set_frames("Indicator", interval, &frames.clone());
            app.change_study(id, &framed, |i| i.frames = frames);
        }));
        if !instance::readable_lines(&def, own).is_empty() {
            out.push(item("Add indicator on this…", of(|app, _, uid| app.open_studies(Some(uid)))).into());
        }
        out.push(
            item(
                "Duplicate",
                of(|app, id, uid| {
                    let Some(pane) = app.pane(id) else { return };
                    let mut all = pane.settings.studies.clone();
                    if let Some(own) = all.iter().find(|i| i.uid == uid).cloned() {
                        instance::add(&mut all, Instance { uid: new_id(), ..own });
                        app.set_studies(id, all);
                    }
                }),
            )
            .into(),
        );
        if def.overlay {
            let name = name.clone();
            out.push(sub("Visual order", move |_| {
                let step = |label: &str, by: isize, is_usable: bool| -> Item {
                    let name = name.clone();
                    item(label, move |app| app.move_study(id, &name, by)).usable(is_usable).into()
                };
                vec![
                    step("Bring to front", 10_000, !is_last),
                    step("Bring forward", 1, !is_last),
                    step("Send backward", -1, !is_first),
                    step("Send to back", -10_000, !is_first),
                ]
            }));
        } else {
            out.push(item("Move pane up", moved(-1)).usable(!is_first).into());
            out.push(item("Move pane down", moved(1)).usable(!is_last).into());
        }
        let usual = def.defaults();
        let reset = name.clone();
        out.push(
            item("Reset to defaults", move |app| {
                app.change_study(id, &reset, |i| {
                    let (uid, id) = (i.uid.clone(), i.id.clone());
                    *i = Instance { uid, id, params: usual.clone(), timeframe: i.timeframe, ..Instance::default() };
                });
            })
            .into(),
        );
        if !own.sources.is_empty() {
            out.push(item("Alerts work only on indicators of price", |_| {}).usable(false).into());
        } else if let Some(source) = self.study_source(pane, own) {
            let label = source.study.as_ref().map_or("", |s| s.label.as_str());
            let (words, symbol) = (format!("Add alert on {label}…"), pane.settings.symbol.clone());
            out.push(item(words, move |app| app.new_alert(&symbol, source.clone(), None)).into());
        }
        out.push(Item::Line);
        let label = self.study_label(all, own);
        let gone = name.clone();
        out.push(
            item(format!("Remove {label}"), move |app| app.remove_studies(id, &[gone.to_string()])).danger().into(),
        );
        out
    }

    /// Says so when something won't show any more where it was changed.
    fn set_frames(&mut self, what: &str, own: Interval, frames: &Frames) {
        let probe = Instance { frames: *frames, ..Instance::default() };
        if !probe.frames.shows(own) {
            let title = format!("{what} hidden on {}", own.label());
            self.toast(&title, "The Chart tab’s Objects list still has it.");
        }
    }

    fn study_draft(&self, pane: &Pane, own: &Instance, def: &Def) -> Option<AlertStudy> {
        let is_filed = def.needs == Needs::Fundamentals;
        if pane.settings.interval.is_ticks() || def.from_outside() && !is_filed {
            return None;
        }
        let params = def.params(&own.params);
        let series: Vec<String> = (def.lines)(&params).into_iter().map(|l| l.label).collect();
        if series.is_empty() {
            return None;
        }
        let interval = own.timeframe.filter(|t| t.ms() > pane.settings.interval.ms());
        let value = (!def.overlay && !is_filed).then(|| def.levels.last().copied().unwrap_or(0.0));
        Some(AlertStudy {
            id: def.id.clone(),
            label: def.title(&params, &own.texts),
            params: params.entries().to_vec(),
            texts: own.texts.0.clone(),
            series,
            subject: (!def.overlay).then_some(0),
            target: def.overlay.then_some(0),
            value,
            interval: interval.unwrap_or(pane.settings.interval),
            hours: hours_of(pane),
            on_close: !is_filed,
            script: None,
        })
    }

    /// What of an indicator an alert can be on.
    pub fn study_source(&self, pane: &Pane, own: &Instance) -> Option<AlertSource> {
        if !own.sources.is_empty() {
            return None;
        }
        let def = self.scripts.find(&own.id)?;
        let draft = self.study_draft(pane, own, &def)?;
        if script_of(&own.id).is_none() {
            return Some(AlertSource { study: Some(draft), ..AlertSource::default() });
        }
        let source = def.source.as_ref()?;
        let first = def.alerts.first()?;
        let study = AlertStudy {
            label: study_text(&draft.label, "Script"),
            series: draft.series.iter().map(|name| study_text(name, "Series")).collect(),
            subject: Some(first.series),
            target: None,
            value: Some(0.5),
            script: Some(hash_script(source)),
            ..draft
        };
        let signals = def.alerts.iter();
        let signals = signals.map(|s| ScriptAlert { title: study_text(&s.title, "Signal"), ..s.clone() }).collect();
        Some(AlertSource { line: None, study: Some(study), signals })
    }

    // Drawings

    /// Changes how a drawing looks, and those of its kind drawn from now on.
    /// Changes how some drawings look, and what new ones of their kinds will.
    pub fn restyle(&mut self, id: u64, drawings: &[String], change: impl Fn(&mut DrawnStyle)) {
        let Some(pane) = self.pane_mut(id) else { return };
        let mut kinds: Vec<Kind> = Vec::new();
        for d in pane.chart.drawings_of(drawings) {
            if !kinds.contains(&d.kind) {
                kinds.push(d.kind);
            }
        }
        pane.chart.change_drawings(drawings, |d| change(&mut d.style));
        for kind in kinds {
            self.remember_style(kind, &change);
        }
    }

    pub fn remember_style(&mut self, kind: Kind, change: impl Fn(&mut DrawnStyle)) {
        let all = &mut self.settings.drawing_styles;
        if !all.iter().any(|(own, _)| *own == kind) {
            all.push((kind, DrawnStyle::default()));
        }
        all.iter_mut().filter(|(own, _)| *own == kind).for_each(|(_, style)| change(style));
        let all = all.clone();
        self.panes.iter_mut().for_each(|p| p.chart.set_drawing_styles(all.clone()));
        self.persist();
    }

    fn change_drawing(&mut self, id: u64, drawing: &str, change: impl Fn(&mut Drawing)) {
        if let Some(pane) = self.pane_mut(id) {
            pane.chart.change_drawings(&[drawing.to_string()], change);
        }
    }

    pub fn drawing_frames(&self, id: u64, drawings: Vec<String>) -> Option<Item> {
        let pane = self.pane(id)?;
        let first = pane.chart.drawing(drawings.first()?)?;
        let interval = pane.settings.interval;
        let what = if drawings.len() > 1 { "Drawings" } else { "Drawing" };
        Some(frames_item(interval, &first.frames.clone(), move |app, frames| {
            app.set_frames(what, interval, &frames);
            if let Some(pane) = app.pane_mut(id) {
                pane.chart.change_drawings(&drawings, |d| d.frames = frames);
            }
        }))
    }

    /// The menu of what is selected.
    pub fn drawing_items(&self, id: u64, ids: &[String]) -> Vec<Item> {
        let Some(pane) = self.pane(id) else { return Vec::new() };
        let drawings = pane.chart.drawings_of(ids);
        let only = if let [only] = &drawings[..] { Some(only) } else { None };
        let is_locked = drawings.iter().all(|d| d.locked);
        let names: Rc<[String]> = ids.into();
        let of = |job: fn(&mut Chart, &[String])| {
            let names = names.clone();
            move |app: &mut App| {
                if let Some(pane) = app.pane_mut(id) {
                    job(&mut pane.chart, &names);
                }
            }
        };
        let mut out = match only {
            Some(d) => self.own_items(id, d),
            None => vec![Item::Heading(format!("{} drawings", drawings.len()))],
        };
        let clone = of(|chart, ids| {
            let own = chart.drawings_of(ids);
            chart.copy_drawings(&own);
        });
        out.push(item("Clone", clone).into());
        out.push(if is_locked {
            item("Unlock", of(|chart, ids| chart.change_drawings(ids, |d| d.locked = false))).into()
        } else {
            item("Lock", of(|chart, ids| chart.change_drawings(ids, |d| d.locked = true))).into()
        });
        if only.is_none() {
            let names = names.clone();
            out.push(item("Group…", move |app| app.group_drawings(names.to_vec())).into());
        }
        out.extend(self.drawing_frames(id, ids.to_vec()));
        out.extend(style_items(id, &drawings));
        out.extend(only.into_iter().flat_map(|d| self.drawn_alert_items(pane, d)));
        out.push(Item::Line);
        let words = only.map_or(format!("Delete {} drawings", drawings.len()), |_| "Delete drawing".to_string());
        let delete = item(words, of(|chart, ids| chart.delete_drawings(ids)));
        out.push(delete.hint(if is_locked { "Locked" } else { "Del" }).danger().usable(!is_locked).into());
        out
    }

    /// What only one drawing at a time can be asked.
    fn own_items(&self, id: u64, d: &Drawing) -> Vec<Item> {
        let name = Rc::new(d.id.clone());
        let of = |job: fn(&mut App, u64, &str)| {
            let name = name.clone();
            move |app: &mut App| job(app, id, &name)
        };
        let mut out: Vec<Item> = Vec::new();
        if d.kind.is_note() && !d.locked {
            let edit = of(|app, id, name| {
                let note = app.pane(id).and_then(|p| p.chart.drawing(name)).cloned();
                if let Some(note) = note {
                    app.write_note(id, note);
                }
            });
            out.push(item("Edit text…", edit).into());
        }
        if d.kind.family() == Family::Position {
            let other = if d.is_long() { "short" } else { "long" };
            let flip = of(|app, id, name| app.change_drawing(id, name, |d| *d = d.flipped()));
            out.push(item("Position size…", of(App::size_position)).into());
            out.push(item(format!("Flip to {other}"), flip).into());
            out.push(Item::Line);
        }
        if (!d.prices().is_empty() || d.kind.is_labelled() || d.kind.is_styled()) && !d.locked {
            out.push(item("Settings…", of(App::edit_drawing)).into());
        }
        out
    }

    fn drawn_alert_items(&self, pane: &Pane, d: &Drawing) -> Vec<Item> {
        let all = targets(d);
        let mut out = Vec::new();
        if !all.is_empty() {
            out.push(Item::Line);
        }
        for target in &all {
            let on = if all.len() > 1 { format!(" on {}", target.label) } else { String::new() };
            let is_its = |l: &AlertLine| l.drawing.as_ref() == Some(&d.id) && l.part == target.part;
            let of_symbol = self.alerting.alerts.iter().filter(|a| a.symbol == pane.settings.symbol);
            let existing = of_symbol.clone().find(|a| a.terms[0].line().is_some_and(is_its)).map(|a| a.id.clone());
            out.push(match existing {
                Some(alert) => item(format!("Edit alert{on}…"), move |app| app.edit_alert(&alert)).into(),
                None => {
                    let line = Some(line_of(pane, d, target));
                    let source = AlertSource { line, ..AlertSource::default() };
                    let symbol = pane.settings.symbol.clone();
                    item(format!("Add alert{on}…"), move |app| app.new_alert(&symbol, source.clone(), None)).into()
                }
            });
        }
        out
    }

    // The menu of a chart

    fn ask_box_size(&mut self, id: u64) {
        let Some(pane) = self.pane(id) else { return };
        let own = pane.settings.box_size.map_or("ATR".to_string(), tickr_base::number::number_text);
        self.ask_words("Box size, or ATR to size it by the 14-bar ATR", &own, "Apply", move |app, words| {
            if words.eq_ignore_ascii_case("atr") {
                app.set_box_size(id, None);
                return;
            }
            let size = crate::money::read_decimal(words);
            if size > 0.0 {
                app.set_box_size(id, Some(size));
            } else {
                app.toast(&format!("\"{words}\" isn't a box size"), "Use a positive price step, like 50 or 0.5.");
            }
        });
    }

    pub fn open_chart_menu(&mut self, id: u64, at: &MenuAt) {
        self.activate(id);
        let Some((_, area)) = self.pane_areas().into_iter().find(|(own, _)| *own == id) else { return };
        let items = self.chart_items(id, at);
        self.open_menu(area.x + at.x, area.y + at.y, items);
    }

    /// What the button at the crosshair does at its price.
    pub fn open_price_menu(&mut self, id: u64, (x, y): (f64, f64), price: f64) {
        use tickr_shared::paper::Side;
        self.activate(id);
        let Some((_, area)) = self.pane_areas().into_iter().find(|(own, _)| *own == id) else { return };
        let Some(pane) = self.pane(id) else { return };
        let digits = pane.chart.precision();
        let price: f64 = tickr_base::number::fixed(price, digits).parse().unwrap_or(price);
        let words = format_price(price, digits);
        let level = move |app: &mut App| {
            if let Some(pane) = app.pane_mut(id) {
                pane.chart.add_level(price);
            }
        };
        let mut out: Vec<Item> = vec![
            item(format!("Add alert at {words}"), move |app| app.new_price_alert(Some(price))).into(),
            item(format!("Add horizontal line at {words}"), level).into(),
        ];
        let last = pane.chart.bars().last().filter(|_| price > 0.0 && !pane.is_replaying());
        if let Some(last) = last {
            let order = |name: &str, side: Side, is_limit: bool| {
                item(format!("Paper {name} at {words}…"), move |app| app.draft_order(side, is_limit, price)).into()
            };
            out.push(Item::Line);
            out.extend(if price < last.close {
                [order("buy limit", Side::Buy, true), order("sell stop", Side::Sell, false)]
            } else {
                [order("sell limit", Side::Sell, true), order("buy stop", Side::Buy, false)]
            });
        }
        out.push(Item::Line);
        let plain = words.replace(',', "");
        let copy = move |app: &mut App| app.wants.push(crate::app::Want::Copy(plain.clone()));
        out.push(item(format!("Copy price {words}"), copy).into());
        self.open_menu(area.x + x, area.y + y, out);
    }

    fn chart_items(&self, id: u64, at: &MenuAt) -> Vec<Item> {
        use tickr_chart::chart::Region;
        let Some(pane) = self.pane(id) else { return Vec::new() };
        let is_main = matches!(at.region, Region::Plot(Part::Main) | Region::PriceAxis(Part::Main) | Region::TimeAxis);
        let is_axis = matches!(at.region, Region::PriceAxis(_));
        let mut out: Vec<Item> = vec![
            item("Reset chart view", move |app| app.reset_view(id)).hint("Alt+R").into(),
            item("Go to date…", App::ask_date).hint("Alt+G").into(),
            Item::Line,
        ];
        let alert = at.alert.as_ref().and_then(|id| self.alerting.get(id));
        if let Some(alert) = alert {
            let name = Rc::new(alert.id.clone());
            let of = |job: fn(&mut App, &str)| {
                let name = name.clone();
                move |app: &mut App| job(app, &name)
            };
            out.push(item("Edit alert…", of(App::edit_alert)).into());
            let pause = if alert.active { "Pause alert" } else { "Resume alert" };
            out.push(item(pause, of(App::toggle_alert)).into());
            out.push(item("Delete alert", of(App::delete_alert)).danger().into());
            out.push(Item::Line);
        }
        if at.drawing.is_some() {
            out.extend(self.drawing_items(id, &pane.chart.selected_drawings()));
            out.push(Item::Line);
        }
        if let Some(uid) = &at.indicator {
            out.extend(self.study_items(id, uid));
            if !is_main {
                let uid = uid.clone();
                let fit = move |app: &mut App| {
                    if let Some(pane) = app.pane_mut(id) {
                        pane.chart.auto_scale(Some(&uid));
                    }
                };
                out.push(item("Auto-scale pane", fit).into());
            }
            out.push(Item::Line);
        }
        if pane.chart.box_size().is_finite() {
            let size = pane.chart.box_size();
            let size = format_price(size, price_precision(size));
            let label = if pane.settings.style == Style::Kagi { "Reversal amount…" } else { "Box size…" };
            let hint = if pane.settings.box_size.is_none() { format!("ATR {size}") } else { size };
            out.push(item(label, move |app| app.ask_box_size(id)).hint(hint).into());
            out.push(Item::Line);
        }
        if is_axis && is_main {
            let mode = pane.chart.mode();
            let toggle = move |own: Mode| move |app: &mut App| app.toggle_mode(id, own);
            let fit = move |app: &mut App| {
                if let Some(pane) = app.pane_mut(id) {
                    pane.chart.auto_scale(None);
                }
            };
            out.push(item("Auto-scale price", fit).into());
            out.push(item("Logarithmic scale", toggle(Mode::Log)).checked(mode == Mode::Log).into());
            out.push(item("Percent scale", toggle(Mode::Percent)).checked(mode == Mode::Percent).into());
            out.push(item("Indexed to 100", toggle(Mode::Indexed)).checked(mode == Mode::Indexed).into());
            let is_flipped = pane.chart.is_flipped();
            let flip = move |app: &mut App| {
                if let Some(pane) = app.pane_mut(id) {
                    pane.chart.flip(!is_flipped);
                }
            };
            out.push(item("Flip scale", flip).checked(is_flipped).into());
            out.push(Item::Line);
        }
        if let Some(price) = at.price {
            let words = format_price(price, at.precision);
            let is_under_zero = price <= 0.0 && pane.chart.bars().last().is_some_and(|c| c.low > 0.0);
            if is_main && !is_under_zero {
                let add = move |app: &mut App| app.new_price_alert(Some(price));
                out.push(item(format!("Add alert at {words}"), add).hint("Alt+A").into());
                let level = move |app: &mut App| {
                    if let Some(pane) = app.pane_mut(id) {
                        pane.chart.add_level(price);
                    }
                };
                out.push(item(format!("Add horizontal line at {words}"), level).into());
            }
            let plain = words.replace(',', "");
            let copy = move |app: &mut App| app.wants.push(crate::app::Want::Copy(plain.clone()));
            out.push(item(format!("Copy price {words}"), copy).into());
            out.push(Item::Line);
        }
        let settings: Item = item("Chart settings…", App::open_chart_settings).into();
        if is_axis || at.drawing.is_some() || alert.is_some() {
            out.push(settings);
            return out;
        }
        out.extend(self.general_items(id, pane));
        out.push(Item::Line);
        out.push(settings);
        let version = format!("tickr {}", crate::update::version());
        let own = version.clone();
        out.push(item(version, move |app| app.wants.push(crate::app::Want::Copy(own.clone()))).hint("Copy").into());
        out
    }

    fn general_items(&self, id: u64, pane: &Pane) -> Vec<Item> {
        let mut out: Vec<Item> = vec![
            item("Indicators…", |app| app.open_studies(None)).hint("/").into(),
            item("Table of bars…", move |app| app.open_bar_table(id)).into(),
            item("Seasonals…", move |app| app.open_seasonals(id)).into(),
        ];
        if pane.has_extended_hours() {
            let is_on = pane.settings.extended_hours;
            let toggle = item("Extended hours", move |app| app.set_extended_hours(id, !is_on));
            out.push(toggle.checked(is_on).into());
        }
        match market_of(pane.symbol()) {
            Market::Crypto => {
                let is_on = self.settings.order_book;
                let toggle = item("Order book heatmap", move |app| {
                    app.settings.order_book = !is_on;
                    app.persist();
                    let ids: Vec<u64> = app.panes.iter().map(|p| p.id).collect();
                    ids.into_iter().for_each(|id| app.follow_book(id, !is_on));
                });
                out.push(toggle.checked(is_on).into());
            }
            Market::Us => {
                let is_on = pane.takes_dividends();
                let toggle = item("Adjust for dividends", move |app| app.set_dividends(id, !is_on));
                out.push(toggle.checked(is_on).into());
                out.push(item("Options…", move |app| app.open_options(id)).into());
            }
            _ => {}
        }
        if self.panes.len() > 1 {
            out.push(item("Close chart", move |app| app.close_pane(id)).into());
        }
        out.push(item("Command palette…", App::open_palette).hint("Ctrl+K").into());
        out.push(item("Keyboard shortcuts", App::open_shortcuts).hint("?").into());
        out.push(item("Alpaca keys…", App::open_keys).into());
        out.push(item("Server health", App::open_health).into());
        out.push(Item::Line);
        out.extend(self.watch_items(pane.symbol()));
        out.push(Item::Line);
        let export = vec![
            pick("Image", false, App::save_picture).hint("Download chart image (Alt+S)"),
            pick("Copy", false, App::copy_picture).hint("Copy chart image"),
            pick("CSV", false, App::export_bars).hint("Export chart data (CSV)"),
        ];
        out.push(Item::Choices { caption: "Export".to_string(), all: export, closes: true });
        out.push(Item::Line);
        let has_drawings = pane.chart.removable_drawings() > 0;
        out.push(item("Remove all drawings", move |app| app.clear_drawings(id)).danger().usable(has_drawings).into());
        let all: Vec<String> = pane.settings.studies.iter().map(|i| i.uid.clone()).collect();
        let has_studies = !all.is_empty();
        let clear = item("Remove all indicators", move |app| app.remove_studies(id, &all));
        out.push(clear.danger().usable(has_studies).into());
        out
    }
}
