//! Writing a Pine script, which is read as it is written.

use crate::act::act;
use crate::app::{App, Dialog, on};
use crate::scripts::{Script, study_id};
use crate::widgets::{View, button, danger, dialog, foot, input, labelled, primary, title, usable};
use std::time::Duration;
use tickr_base::color::Color;
use tickr_pine::Problem;
use tickr_study::instance::{Defs, Instance};
use tickr_ui::{Key, Mods, column, field, row, scroll, text};

/// What reading the script came to.
#[derive(Default)]
struct Checked {
    headline: String,
    problems: Vec<Problem>,
    warnings: Vec<Problem>,
    is_right: bool,
    is_library: bool,
    title: String,
    /// None before it could be read, and then the licence it names, if any.
    licence: Option<Option<String>>,
}

pub struct ScriptForm {
    editing: Option<Script>,
    name: String,
    /// Whether the name was written by the person rather than taken from the script.
    has_own_name: bool,
    source: String,
    checked: Checked,
}

const EXAMPLE: &str = "//@version=5\nindicator(\"My indicator\", overlay = true)\nplot(ta.ema(close, 21))";

fn licence_note(licence: Option<&str>) -> String {
    match licence {
        Some("MPL-2.0") => "Mozilla Public License 2.0. Keep the licence notice and credit in the script.".to_string(),
        Some("MIT") => "MIT licence. Keep the copyright notice.".to_string(),
        Some(other) => format!("{other}. Follow its terms when reusing this script."),
        None => "Only use scripts you have the right to use: look for an open licence such as MPL-2.0 in the header."
            .to_string(),
    }
}

impl ScriptForm {
    fn check(&mut self, app: &App) {
        if self.source.trim().is_empty() {
            let headline = "Paste an open-licensed Pine Script indicator (v4–v6) or write your own.".to_string();
            self.checked = Checked { headline, ..Checked::default() };
            return;
        }
        self.checked = match app.scripts.compile(&self.source).1 {
            Err(problems) => {
                let count = problems.len();
                let count = if count == 1 { "One problem".to_string() } else { format!("{count} problems") };
                Checked { headline: format!("{count} to fix:"), problems, ..Checked::default() }
            }
            Ok(s) => {
                let count = s.inputs().len();
                let inputs = match count {
                    0 => String::new(),
                    1 => " · 1 input".to_string(),
                    n => format!(" · {n} inputs"),
                };
                let name = &s.title;
                let headline = if s.library {
                    format!("Ready: library {name}. Scripts use it with import <author>/{name}/<version>")
                } else {
                    let place = if s.overlay { "on the price chart" } else { "in its own pane" };
                    format!("Ready: {name} · {place}{inputs}")
                };
                if !self.has_own_name {
                    self.name.clone_from(name);
                }
                Checked {
                    headline,
                    problems: Vec::new(),
                    is_right: true,
                    is_library: s.library,
                    title: s.title.clone(),
                    licence: Some(s.licence.clone()),
                    warnings: s.warnings,
                }
            }
        };
    }

    fn save(&mut self, app: &mut App, adds: bool) {
        self.check(app);
        if !self.checked.is_right {
            return;
        }
        let name = [self.name.trim(), &self.checked.title, "Untitled script"].into_iter().find(|n| !n.is_empty());
        let id = self.editing.as_ref().map(|s| s.id.clone());
        let script = app.scripts.put(id, name.unwrap_or(""), &self.source);
        app.close_dialog();
        app.changed_settings();
        app.rebuild_scripts();
        if let Some(def) = app.scripts.find(&study_id(&script.id)).filter(|_| adds) {
            app.add_study(app.active_id(), &def);
        }
    }
}

impl Dialog for ScriptForm {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let c = &self.checked;
        let head = title(self.editing.as_ref().map_or("New script".to_string(), |s| format!("Edit {}", s.name)));
        let licence = c.licence.as_ref().map(|own| {
            let (back, color) =
                if own.is_some() { (p.up.faded(0.15), p.up_text) } else { (Color::rgb(0xe0a030).faded(0.18), p.text) };
            let words = own.clone().unwrap_or_else(|| "No licence found".to_string());
            let badge = row().pad_xy(8.0, 2.0).round(10.0).back(back).color(color);
            badge.child(text(words).size(11.0).bold()).hint(licence_note(own.as_deref()))
        });
        let name = input(p, "script:name", &self.name, |app, words| {
            app.with(|d: &mut ScriptForm, _| {
                d.name = words.to_string();
                d.has_own_name = !words.trim().is_empty();
            });
        });
        let code = field("script:code", self.source.clone(), |words| {
            act(move |app| {
                app.with(|d: &mut ScriptForm, _| d.source.clone_from(&words));
                app.after("script", Duration::from_millis(250), |app| {
                    app.with(|d: &mut ScriptForm, app| d.check(app));
                });
            })
        });
        let code = code.lines().focused().code().size(12.5).line_height(19.0).pad_xy(12.0, 10.0).round(6.0);
        let code = code.back(p.back).ring(p.field).height((app.size.1 * 0.5).clamp(160.0, 460.0));
        let told = |own: &Problem, is_problem: bool| {
            let (line, column) = (own.pos.line, own.pos.column);
            let at = text(format!("Line {line}:{column}")).code().bold();
            let own = row()
                .gap(8.0)
                .pad_xy(4.0, 3.0)
                .round(4.0)
                .hover_back(p.hover)
                .child(at)
                .child(text(own.message.clone()).flows().grow().shrink());
            let own = own.when(!is_problem, |n| n.color(p.muted));
            own.press(act(move |app| {
                app.wants.push(crate::app::Want::CaretTo("script:code", line as usize, column as usize));
            }))
        };
        let headline = text(c.headline.clone()).flows();
        let headline = headline.color(if c.problems.is_empty() { p.muted } else { p.down_text });
        let status = column()
            .gap(2.0)
            .size(12.0)
            .child(headline)
            .children(c.problems.iter().map(|own| told(own, true)))
            .children(c.warnings.iter().map(|own| told(own, false)));
        let delete = self.editing.as_ref().map(|s| {
            let id = s.id.clone();
            danger(
                p,
                "Delete",
                act(move |app| {
                    app.close_dialog();
                    app.delete_script(&id);
                }),
            )
        });
        let save = |adds: bool| on(move |d: &mut ScriptForm, app| d.save(app, adds));
        let buttons = vec![
            button(p, "Cancel", act(App::close_dialog)),
            usable(button(p, "Save", save(false)), c.is_right),
            usable(primary(p, "Save and add to chart", save(true)), c.is_right && !c.is_library),
        ];
        dialog(p, 760.0)
            .pad(16.0)
            .gap(10.0)
            .child(row().child(head.grow()).maybe(licence))
            .child(labelled(p, "Name", 60.0, name.placeholder("Taken from the script's title").height(30.0)))
            .child(code.placeholder(EXAMPLE))
            .child(column().most_height(140.0).child(scroll("script:status", status)))
            .child(foot(delete, buttons))
    }

    fn key(&mut self, app: &mut App, key: &Key, mods: Mods) -> bool {
        let is_enter = *key == Key::Enter && mods.ctrl;
        let is_save = mods.ctrl && matches!(key, Key::Text(t) if t.eq_ignore_ascii_case("s"));
        if is_enter || is_save {
            self.save(app, is_enter && !self.checked.is_library);
            return true;
        }
        false
    }

    fn top(&self) -> Option<f64> {
        None
    }
}

impl App {
    pub fn open_script(&mut self, id: Option<&str>) {
        let editing = id.and_then(|id| self.scripts.get(id));
        let mut form = ScriptForm {
            name: editing.as_ref().map_or(String::new(), |s| s.name.clone()),
            has_own_name: editing.is_some(),
            source: editing.as_ref().map_or(String::new(), |s| s.source.clone()),
            editing,
            checked: Checked::default(),
        };
        form.check(self);
        self.open(form);
    }

    /// Reads the scripts on every chart anew, as they may be others now.
    pub fn rebuild_scripts(&mut self) {
        let all: Vec<(u64, Vec<Instance>)> = self.panes.iter().map(|p| (p.id, p.settings.studies.clone())).collect();
        for (id, studies) in all {
            if studies.iter().any(|i| crate::scripts::script_of(&i.id).is_some()) {
                if let Some(pane) = self.pane_mut(id) {
                    pane.chart.set_studies(Vec::new());
                }
                self.set_studies(id, studies);
            }
        }
    }

    fn delete_script(&mut self, id: &str) {
        let Some(script) = self.scripts.get(id) else { return };
        let study = study_id(id);
        let before: Vec<(u64, Vec<Instance>)> = self.panes.iter().map(|p| (p.id, p.settings.studies.clone())).collect();
        self.scripts.remove(id);
        for (pane, all) in &before {
            if all.iter().any(|i| i.id == study) {
                self.set_studies(*pane, all.iter().filter(|i| i.id != study).cloned().collect());
            }
        }
        self.changed_settings();
        self.undo_toast(&format!("Deleted script {}", script.name), move |app| {
            app.scripts.put(Some(script.id.clone()), &script.name, &script.source);
            app.changed_settings();
            for (pane, all) in before.iter().filter(|(_, all)| all.iter().any(|i| i.id == study)) {
                app.set_studies(*pane, all.clone());
            }
        });
    }
}
