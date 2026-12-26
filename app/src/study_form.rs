//! The settings of one indicator: what it is worked out from, and how it looks.

use crate::act::act;
use crate::app::{App, Dialog, on};
use crate::prompt::color_button;
use crate::rule_form::setting;
use crate::scripts::script_of;
use crate::widgets::{View, button, check, dialog, foot, input, number_input, primary, select, tabs, title};
use tickr_base::color::Color;
use tickr_base::interval::Interval;
use tickr_study::def::{Def, Input, InputKind, Params, Shape};
use tickr_study::instance::{self, Defs, Instance, LevelStyle, LineStyle, Source};
use tickr_study::timeframe;
use tickr_ui::{Palette, column, row, scroll, text};

pub struct StudyForm {
    pane: u64,
    uid: String,
    before: Instance,
    pub is_style: bool,
}

const WIDTHS: [f64; 5] = [1.0, 1.5, 2.0, 3.0, 4.0];
const LEVEL: Color = Color::rgb(0x787b86);

/// A colour among numbers: its red, green and blue times 256, and how strong it is. Negative for none.
fn color_of(n: f64) -> (Color, f64) {
    if n < 0.0 { (Color::rgb(0), 0.0) } else { (Color::rgb((n / 256.0) as u32), (n % 256.0) / 255.0) }
}

fn number_of(color: Color, strength: f64) -> f64 {
    f64::from(color.0 >> 8) * 256.0 + (strength.clamp(0.0, 1.0) * 255.0).round()
}

/// Has an input read a line of another indicator, or one of its usual sources when there is none.
pub fn with_source(def: &Def, mut one: Instance, key: &str, line: Option<(String, usize)>) -> Instance {
    one.sources.retain(|s| s.input != key);
    if let Some((uid, line)) = line {
        let usual = def.inputs.iter().find(|i| i.key == key).map_or(0.0, |i| i.value);
        one.params.set(key, usual);
        one.sources.push(Source { input: key.to_string(), uid, line });
    }
    one
}

/// Which prices an input is worked out from: the bars', or another indicator's line.
pub fn source_field(
    app: &App,
    id: &str,
    input: &Input,
    own: &Instance,
    all: &[Instance],
    def: &Def,
    set: impl Fn(&mut App, Instance) + 'static,
) -> View {
    #[derive(Clone, PartialEq)]
    enum From {
        Bars(usize),
        Line(String, usize),
    }
    let InputKind::Choice(names) = &input.kind else { return row() };
    let mut options: Vec<(From, String)> =
        names.iter().enumerate().map(|(k, name)| (From::Bars(k), name.to_string())).collect();
    let mut others: Vec<Instance> = all.iter().filter(|i| i.uid != own.uid).cloned().collect();
    instance::keep_sourced(&mut others);
    for other in &others {
        let Some(def) = app.scripts.find(&other.id) else { continue };
        for line in instance::readable_lines(&def, other) {
            let label = instance::line_label(&*app.scripts, all, other, line);
            options.push((From::Line(other.uid.clone(), line), label));
        }
    }
    let read = own.sources.iter().find(|s| s.input == input.key);
    let value = def.params(&own.params).get(&input.key).unwrap_or(input.value);
    let chosen = read.map_or(From::Bars(value as usize), |s| From::Line(s.uid.clone(), s.line));
    let (def, own, key) = (def.clone(), own.clone(), input.key.clone());
    select(&app.palette, id, options, &chosen, move |app, from| {
        let next = match from {
            From::Line(uid, line) => with_source(&def, own.clone(), &key, Some((uid, line))),
            From::Bars(k) => {
                let mut next = with_source(&def, own.clone(), &key, None);
                next.params.set(&key, k as f64);
                next
            }
        };
        set(app, next);
    })
    .height(28.0)
}

/// Inputs under the headings of their groups, each where the first of its group is.
fn sections<'a>(inputs: impl Iterator<Item = &'a Input>) -> Vec<(&'a str, Vec<&'a Input>)> {
    let mut out: Vec<(&str, Vec<&Input>)> = Vec::new();
    for i in inputs {
        let group = i.group.as_deref().unwrap_or("");
        let last = out.len().wrapping_sub(1);
        let own = out.iter().position(|(name, _)| *name == group).filter(|_| !group.is_empty());
        match own.or_else(|| out.get(last).filter(|(name, _)| *name == group).map(|_| last)) {
            Some(k) => out[k].1.push(i),
            None => out.push((group, vec![i])),
        }
    }
    out
}

/// Those that belong in one line together, where the first of them is.
fn gathered(all: Vec<&Input>) -> Vec<Vec<&Input>> {
    let mut out: Vec<Vec<&Input>> = Vec::new();
    for i in all {
        match out.iter_mut().find(|row| i.inline.is_some() && row[0].inline == i.inline) {
            Some(row) => row.push(i),
            None => out.push(vec![i]),
        }
    }
    out
}

impl StudyForm {
    fn change(app: &mut App, change: impl FnOnce(&mut Instance)) {
        if let Some((pane, uid)) = app.with(|d: &mut StudyForm, _| (d.pane, d.uid.clone())) {
            app.change_study(pane, &uid, change);
        }
    }

    fn field(&self, app: &App, own: &Instance, all: &[Instance], def: &Def, i: &Input, params: &Params) -> View {
        let p = &app.palette;
        let id = format!("study:{}", i.key);
        let key = i.key.clone();
        let value = params.get(&i.key).unwrap_or(i.value);
        match &i.kind {
            _ if i.source => source_field(app, &id, i, own, all, def, |app, next| {
                StudyForm::change(app, |i| *i = next);
            }),
            InputKind::Text(usual) => {
                let words = own.texts.get(&i.key).unwrap_or(usual).to_string();
                let usual = usual.clone();
                input(p, &id, words, move |app, words| {
                    StudyForm::change(app, |i| {
                        i.texts.0.retain(|(own, _)| *own != key);
                        if words != usual {
                            i.texts.0.push((key.clone(), words.to_string()));
                        }
                    });
                })
                .height(28.0)
            }
            InputKind::Color => {
                let (color, strength) = color_of(value);
                let own = key.clone();
                let shown = color_button(p, color, move |app, color| {
                    let strength = if value < 0.0 { 1.0 } else { strength };
                    StudyForm::change(app, |i| i.params.set(&own, number_of(color, strength)));
                });
                let percent = (strength * 100.0).round();
                let strong = number_input(app, &id, percent, move |app, v| {
                    StudyForm::change(app, |i| i.params.set(&key, number_of(color, v / 100.0)));
                });
                row().gap(6.0).child(shown).child(strong.width(52.0).hint("Opacity, %"))
            }
            _ => {
                let low = i.min.unwrap_or(f64::NEG_INFINITY);
                setting(app, &id, i, value, move |app, v| {
                    StudyForm::change(app, |i| i.params.set(&key, v.max(low)));
                })
            }
        }
    }

    fn inputs(&self, app: &App, own: &Instance, all: &[Instance], def: &Def) -> Vec<View> {
        let p = &app.palette;
        let params = def.params(&own.params);
        let mut out = Vec::new();
        let frames = self.frames(app, def);
        if !frames.is_empty() {
            let mut options: Vec<(Option<Interval>, String)> = vec![(None, "Chart".to_string())];
            options.extend(own.timeframe.filter(|t| !frames.contains(t)).map(|t| (Some(t), t.name())));
            options.extend(frames.into_iter().map(|t| (Some(t), t.name())));
            let chosen = select(p, "study:frame", options, &own.timeframe, |app, frame| {
                StudyForm::change(app, |i| i.timeframe = frame);
            });
            out.push(self.line(p, "Timeframe", chosen.height(28.0).width(FIELD), None));
        }
        let rows = sections(def.inputs.iter().filter(|i| !i.style)).into_iter().flat_map(|(group, all)| {
            let heading = (!group.is_empty()).then_some(group);
            gathered(all).into_iter().enumerate().map(move |(k, row)| (heading.filter(|_| k == 0), row))
        });
        for (heading, together) in rows {
            if let Some(words) = heading {
                let words = text(words.to_string()).size(12.0).bold().color(p.muted);
                out.push(row().pads(8.0, 0.0, 0.0, 0.0).child(words));
            }
            let tip = together.iter().rev().find_map(|o| o.tooltip.clone());
            if let [one] = together[..]
                && one.inline.is_none()
            {
                let field = self.field(app, own, all, def, one, &params);
                out.push(if matches!(one.kind, InputKind::Toggle) {
                    let name = text(one.label.trim().to_string()).grow().shrink();
                    row().gap(8.0).child(field).child(name).child(self.tip(p, tip))
                } else {
                    self.line(p, &one.label, field.width(FIELD), tip)
                });
                continue;
            }
            let cell = |o: &Input| {
                // Scripts pad the names of those in one line with spaces.
                let label = o.label.trim();
                let field = self.field(app, own, all, def, o, &params);
                let field = match o.kind {
                    InputKind::Number | InputKind::Text(_) => field.width(72.0),
                    _ => field,
                };
                let name = (!label.is_empty()).then(|| text(label.to_string()));
                if matches!(o.kind, InputKind::Toggle) {
                    row().gap(8.0).child(field).maybe(name)
                } else {
                    row().gap(8.0).maybe(name).child(field)
                }
            };
            let cells = row().wraps().gaps(14.0, 8.0).grow().shrink().children(together.into_iter().map(cell));
            out.push(row().gap(8.0).child(cells).child(self.tip(p, tip)));
        }
        out
    }

    fn tip(&self, p: &Palette, tip: Option<String>) -> View {
        let own = row().width(18.0).height(18.0);
        let Some(tip) = tip else { return own };
        let own = own.centered().round(9.0).ring(p.field).color(p.muted).hover_color(p.text);
        own.child(text("?").size(11.0)).hint(tip)
    }

    fn line(&self, p: &Palette, name: &str, field: View, tip: Option<String>) -> View {
        let name = text(name.trim().to_string()).grow().shrink();
        row().gap(10.0).child(name).child(field).child(self.tip(p, tip))
    }

    fn frames(&self, app: &App, def: &Def) -> Vec<Interval> {
        if !timeframe::is_supported(def) {
            return Vec::new();
        }
        let own = app.pane(self.pane).map_or(0, |p| p.settings.interval.ms());
        timeframe::choices(own).collect()
    }

    fn looks(&self, app: &App, own: &Instance, def: &Def) -> Vec<View> {
        let p = &app.palette;
        let params = def.params(&own.params);
        let lines = (def.lines)(&params);
        let styled = |name: String, toggle: View, color: Option<View>, last: Option<View>| {
            let empty = || row().width(44.0);
            row()
                .height(28.0)
                .gap(10.0)
                .child(toggle)
                .child(text(name).grow().shrink())
                .child(color.unwrap_or_else(empty))
                .child(row().width(76.0).maybe(last))
        };
        let mut out = Vec::new();
        for (k, line) in lines.iter().enumerate().filter(|(_, l)| !l.hidden) {
            let style = own.styles.get(k).cloned().unwrap_or_default();
            let set = move |app: &mut App, change: &dyn Fn(&mut LineStyle)| {
                StudyForm::change(app, |i| {
                    if i.styles.len() <= k {
                        i.styles.resize(k + 1, LineStyle::default());
                    }
                    change(&mut i.styles[k]);
                });
            };
            let is_on = style.hidden != Some(true);
            let toggle = check(p, "", is_on, move |app, on| set(app, &|s| s.hidden = Some(!on)));
            let color = style.color.unwrap_or_else(|| line.color.turned(own.hue));
            let color = color_button(p, color, move |app, color| set(app, &|s| s.color = Some(color)));
            let width = style.width.or(line.width).unwrap_or(1.5);
            let mut widths = WIDTHS.to_vec();
            if !widths.contains(&width) {
                widths.push(width);
                widths.sort_by(f64::total_cmp);
            }
            let widths = widths.into_iter().map(|w| (w, format!("{w}px"))).collect();
            let wide = (line.shape == Shape::Line).then(|| {
                let own = select(p, &format!("study:width:{k}"), widths, &width, move |app, w| {
                    set(app, &|s| s.width = Some(w));
                });
                own.height(28.0).width(76.0)
            });
            out.push(styled(line.label.clone(), toggle, Some(color), wide));
        }
        for i in def.inputs.iter().filter(|i| i.style) {
            let key = i.key.clone();
            let is_on = params.get(&i.key).unwrap_or(i.value) != 0.0;
            let toggle = check(p, "", is_on, move |app, on| {
                StudyForm::change(app, |i| i.params.set(&key, f64::from(u8::from(on))));
            });
            out.push(styled(i.label.clone(), toggle, None, None));
        }
        out.extend(self.levels(app, own, def, &styled));
        out
    }

    fn levels(
        &self,
        app: &App,
        own: &Instance,
        def: &Def,
        styled: &dyn Fn(String, View, Option<View>, Option<View>) -> View,
    ) -> Vec<View> {
        let p = &app.palette;
        let mut guides: Vec<(usize, instance::Guide)> =
            instance::guides(def, &own.levels).into_iter().enumerate().collect();
        let outer = guides.iter().filter(|(_, g)| !g.middle).map(|(_, g)| g.value);
        let (low, high) = outer.fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), v| (a.min(v), b.max(v)));
        guides.sort_by(|a, b| b.1.value.total_cmp(&a.1.value));
        let mut out = Vec::new();
        for (k, g) in guides {
            let name = match &g {
                _ if def.band.is_none() => "Level",
                g if g.middle => "Middle band",
                g if g.value == high => "Upper band",
                g if g.value == low => "Lower band",
                _ => "Level",
            };
            let set = move |app: &mut App, change: &dyn Fn(&mut LevelStyle)| {
                StudyForm::change(app, |i| {
                    if i.levels.len() <= k {
                        i.levels.resize(k + 1, LevelStyle::default());
                    }
                    change(&mut i.levels[k]);
                });
            };
            let toggle = check(p, "", !g.hidden, move |app, on| set(app, &|l| l.hidden = !on));
            let color = color_button(p, g.color.unwrap_or(LEVEL), move |app, c| set(app, &|l| l.color = Some(c)));
            let value = number_input(app, &format!("study:level:{k}"), g.value, move |app, v| {
                set(app, &|l| l.value = Some(v));
            });
            out.push(styled(name.to_string(), toggle, Some(color), Some(value.width(76.0))));
        }
        if let Some(band) = &def.band {
            let toggle = check(p, "", !own.band.hidden, |app, on| StudyForm::change(app, |i| i.band.hidden = !on));
            let color = color_button(p, own.band.color.unwrap_or(band.color), |app, color| {
                StudyForm::change(app, |i| i.band.color = Some(color));
            });
            out.push(styled("Background".to_string(), toggle, Some(color), None));
            if band.gradient {
                let is_on = !own.gradient_hidden;
                let toggle = check(p, "", is_on, |app, on| StudyForm::change(app, |i| i.gradient_hidden = !on));
                out.push(styled("Overbought and oversold fills".to_string(), toggle, None, None));
            }
        }
        out
    }

    fn cancel(&mut self, app: &mut App) {
        let before = self.before.clone();
        app.change_study(self.pane, &self.uid, |i| *i = before);
    }
}

const FIELD: f64 = 140.0;

impl Dialog for StudyForm {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let all = app.pane(self.pane).map(|pane| pane.settings.studies.clone()).unwrap_or_default();
        let found = all.iter().find(|i| i.uid == self.uid).and_then(|i| Some((i, app.scripts.find(&i.id)?)));
        let Some((own, def)) = found else { return dialog(p, 420.0) };
        let origin = match (&def.author, script_of(&def.id)) {
            (Some(author), _) if author == crate::bundled::TICKR => def.about.clone().unwrap_or_default(),
            (Some(author), _) => format!("By {author}"),
            (None, Some(_)) => "Your script".to_string(),
            _ => "Built into tickr".to_string(),
        };
        let has_inputs = def.inputs.iter().any(|i| !i.style) || !self.frames(app, &def).is_empty();
        let is_style = self.is_style || !has_inputs;
        let names: &[&str] = if has_inputs { &["Inputs", "Style"] } else { &["Style"] };
        let views = tabs(p, names, usize::from(is_style && has_inputs), |app, k| {
            app.with(|d: &mut StudyForm, _| d.is_style = k == 1);
        });
        let rows = if is_style { self.looks(app, own, &def) } else { self.inputs(app, own, &all, &def) };
        let none = rows.is_empty().then(|| text("This indicator has no adjustable lines.").color(p.muted));
        let body = column().gap(8.0).pads(14.0, 16.0, 14.0, 16.0).children(rows).maybe(none);
        let reset = {
            let usual = def.defaults();
            act(move |app| {
                StudyForm::change(app, |i| {
                    let (uid, id) = (i.uid.clone(), i.id.clone());
                    let (frames, hue, size) = (i.frames, i.hue, i.size);
                    let hidden = i.hidden;
                    *i = Instance { uid, id, params: usual.clone(), frames, hue, size, hidden, ..Instance::default() };
                });
            })
        };
        let cancel = on(|d: &mut StudyForm, app| {
            d.cancel(app);
            app.close_dialog();
        });
        let buttons = vec![button(p, "Cancel", cancel), primary(p, "Save", act(App::close_dialog))];
        let foot = foot(Some(button(p, "Reset to defaults", reset)), buttons);
        dialog(p, 440.0)
            .child(
                column()
                    .pads(14.0, 16.0, 4.0, 16.0)
                    .gap(2.0)
                    .child(title(app.study_label(&all, own)))
                    .child(text(origin).size(12.0).color(p.muted)),
            )
            .child(row().pad_xy(8.0, 0.0).line_below(p.border).child(views))
            .child(column().most_height((app.size.1 * 0.55).max(200.0)).child(scroll("study", body)))
            .child(column().pads(0.0, 16.0, 14.0, 16.0).line_above(p.border).child(foot))
    }

    fn key(&mut self, app: &mut App, key: &tickr_ui::Key, _mods: tickr_ui::Mods) -> bool {
        match key {
            tickr_ui::Key::Escape => self.cancel(app),
            tickr_ui::Key::Enter => {
                app.close_dialog();
                return true;
            }
            _ => {}
        }
        false
    }
}

impl App {
    pub fn open_study_settings(&mut self, id: u64, uid: &str) {
        let own = self.pane(id).and_then(|p| p.settings.studies.iter().find(|i| i.uid == uid)).cloned();
        if let Some(before) = own {
            self.legend_at = None;
            self.open(StudyForm { pane: id, uid: uid.to_string(), before, is_style: false });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_color_among_numbers_is_read_back() {
        let (color, strength) = color_of(number_of(Color::rgb(0x12_34_56), 0.5));
        assert_eq!((color, (strength * 100.0).round()), (Color::rgb(0x12_34_56), 50.0));
        assert_eq!(color_of(-1.0).1, 0.0);
    }
}
