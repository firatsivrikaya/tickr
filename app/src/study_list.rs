//! Every indicator there is, to be put on the chart, and those that are on it.

use crate::act::act;
use crate::app::{App, Dialog, on};
use crate::bundled::{BUNDLED, Bundled};
use crate::rule_form::setting;
use crate::scripts::{Read, study_id};
use crate::settings::{Template, save_templates};
use crate::store::ON_CHART_FOLDED;
use crate::study_form::{source_field, with_source};
use crate::widgets::{View, button, check, dialog, icons, input, pic, primary, small_icon, usable};
use tickr_base::json::Json;
use tickr_chart::drawing::new_id;
use tickr_study::catalog::{self, POPULAR};
use tickr_study::def::{Def, InputKind};
use tickr_study::instance::{self, Defs, Instance};
use tickr_ui::{column, row, scroll, text};

pub struct StudyList {
    words: String,
    /// The indicator whose line new ones are to read, and which line.
    on: Option<(String, usize)>,
}

const COPY: &str = r#"<rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M3.5 10.5h-1v-8h8v1" />"#;

fn matches(def: &Def, words: &str) -> bool {
    let has = |text: &str| text.to_lowercase().contains(words);
    has(&def.name)
        || def.id.contains(words)
        || has(&(def.label)(&def.defaults(), &Default::default()))
        || has(def.group.name())
}

fn matches_bundled(b: &Bundled, words: &str) -> bool {
    [b.name, b.id, b.legend, b.author, b.group.name()].iter().any(|t| t.to_lowercase().contains(words))
}

impl StudyList {
    /// Adds an indicator by its id, reading the chosen line if there is one.
    fn add(&mut self, app: &mut App, id: &str) {
        let Some(def) = app.scripts.find(id) else {
            app.toast("This script can’t be used", "It needs a fix first.");
            return;
        };
        let source = def.inputs.iter().find(|i| i.source).map(|i| i.key.clone());
        let mut one = Instance { uid: new_id(), id: def.id.clone(), params: def.defaults(), ..Instance::default() };
        if let (Some((uid, line)), Some(key)) = (&self.on, source) {
            one = with_source(&def, one, &key, Some((uid.clone(), *line)));
        }
        let pane = app.active();
        let (id, mut all) = (pane.id, pane.settings.studies.clone());
        instance::add(&mut all, one);
        app.set_studies(id, all);
    }

    /// Whether an indicator can read a line, when it has to.
    fn fits(&self, def: &Def) -> bool {
        self.on.is_none() || def.inputs.iter().any(|i| i.source)
    }

    fn active_row(&self, app: &App, all: &[Instance], own: &Instance, def: &Def) -> View {
        let p = &app.palette;
        let pane = app.active_id();
        let params = def.params(&own.params);
        let shown = def.inputs.iter().filter(|i| !i.style && !matches!(i.kind, InputKind::Color | InputKind::Text(_)));
        let field = |i: &tickr_study::def::Input| {
            let id = format!("list:{}:{}", own.uid, i.key);
            let (uid, key, low) = (own.uid.clone(), i.key.clone(), i.min);
            let value = params.get(&i.key).unwrap_or(i.value);
            let view = if i.source {
                source_field(app, &id, i, own, all, def, move |app, next| {
                    app.change_study(pane, &next.uid.clone(), |i| *i = next);
                })
            } else {
                setting(app, &id, i, value, move |app, v| {
                    let v = v.max(low.unwrap_or(f64::NEG_INFINITY));
                    app.change_study(pane, &uid, |i| i.params.set(&key, v));
                })
            };
            let view = if matches!(i.kind, InputKind::Number) { view.width(64.0) } else { view };
            row().gap(5.0).child(text(i.label.clone()).size(12.0).color(p.muted)).child(view.height(26.0))
        };
        let uid = own.uid.clone();
        let remove = act(move |app| {
            let mut all = app.active().settings.studies.clone();
            all.retain(|i| i.uid != uid);
            app.set_studies(pane, all);
        });
        let fields = row().wraps().gaps(10.0, 5.0).grow().shrink().children(shown.map(field));
        row()
            .across(tickr_ui::Across::Start)
            .gap(10.0)
            .pads(5.0, 0.0, 5.0, 0.0)
            .child(row().height(26.0).width(150.0).child(text(app.study_label(all, own)).bold().shrink()))
            .child(fields)
            .child(small_icon(p, icons::CLOSE, "Remove", remove))
    }

    fn active_view(&self, app: &App) -> View {
        let p = &app.palette;
        let all = &app.active().settings.studies;
        let is_folded = app.store.read(ON_CHART_FOLDED).bool() == Some(true);
        let count = if all.is_empty() { String::new() } else { format!(" ({})", all.len()) };
        let fold = act(move |app: &mut App| {
            app.store.write(ON_CHART_FOLDED, &Json::Bool(!is_folded));
            app.save_soon();
        });
        let head = row().height(26.0).gap(4.0).size(12.0).color(p.muted).hover_color(p.text).press(fold);
        let chevron = pic(if is_folded { icons::RIGHT } else { icons::FOLD }).height(12.0);
        let head = head.child(chevron).child(text(format!("On chart{count}")).bold());
        let own = column().pads(8.0, 16.0, 8.0, 16.0).line_below(p.border).child(head);
        if is_folded {
            return own;
        }
        let volume = check(p, "Volume bars", app.settings.volume, |app, is_on| {
            app.settings.volume = is_on;
            app.persist();
            app.panes.iter_mut().for_each(|p| p.chart.set_volume_shown(is_on));
        });
        let rows = all.iter().filter_map(|i| Some(self.active_row(app, all, i, &app.scripts.find(&i.id)?)));
        let none = all.is_empty().then(|| text("No indicators yet. Pick one below.").size(12.0).color(p.muted));
        let template = |t: &Template| {
            let (used, gone) = (t.id.clone(), t.id.clone());
            let apply = act(move |app: &mut App| app.use_template(&used));
            let forget = act(move |app: &mut App| app.delete_template(&gone));
            let own = row().height(24.0).round(12.0).ring(p.border).size(12.0);
            let name = row().height(24.0).pads(0.0, 4.0, 0.0, 10.0).hover_color(p.accent).child(text(t.name.clone()));
            own.child(name.hint(format!("Apply {}", t.name)).press(apply))
                .child(small_icon(p, icons::CLOSE, format!("Delete {}", t.name), forget).width(20.0))
        };
        let save = button(p, "Save as template…", act(App::save_template)).height(24.0).size(12.0);
        let templates = row()
            .wraps()
            .gaps(6.0, 6.0)
            .pads(6.0, 0.0, 0.0, 0.0)
            .child(row().height(24.0).child(text("Templates").size(12.0).color(p.muted)))
            .children(app.templates.iter().map(template))
            .child(usable(save, !all.is_empty()));
        own.child(row().height(30.0).child(volume)).children(rows).maybe(none).child(templates)
    }

    fn item(&self, app: &App, id: String, name: &str, note: String, hint: &str, more: Option<View>) -> View {
        let p = &app.palette;
        let add = on(move |d: &mut StudyList, app| d.add(app, &id));
        let own = row().height(30.0).pad_xy(8.0, 0.0).gap(8.0).round(6.0).hover_back(p.hover).grow().shrink();
        let own = own.child(text(name.to_string()).shrink()).child(text(note).size(12.0).color(p.muted).shrink());
        row().gap(2.0).child(own.hint(hint.to_string()).press(add)).maybe(more)
    }

    fn built_in(&self, app: &App, def: &Def) -> View {
        self.item(app, def.id.clone(), &def.name, String::new(), "", None)
    }

    fn bundled(&self, app: &App, b: &'static Bundled) -> View {
        if b.is_own() {
            return self.item(app, study_id(b.id), b.name, String::new(), b.about, None);
        }
        let copy = act(move |app: &mut App| {
            let mine = app.scripts.put(None, &format!("{} (my copy)", b.name), b.source);
            app.changed_settings();
            app.open_script(Some(&mine.id));
        });
        let more = small_icon(&app.palette, COPY, "Copy to My scripts to read or edit its source", copy);
        self.item(app, study_id(b.id), b.name, format!("by {}", b.author), b.about, Some(more))
    }

    fn catalog(&self, app: &App) -> Vec<View> {
        let p = &app.palette;
        let words = self.words.trim().to_lowercase();
        let is_searching = !words.is_empty();
        let head =
            |name: &str| row().pads(12.0, 8.0, 4.0, 8.0).child(text(name.to_string()).size(12.0).bold().color(p.muted));
        let mut out = Vec::new();
        let mine: Vec<_> = app.scripts.all().into_iter().filter(|s| s.name.to_lowercase().contains(&words)).collect();
        if !is_searching || !mine.is_empty() {
            out.push(head("My scripts"));
            for s in mine {
                let state = match app.scripts.read(&s.id) {
                    Some(Read::Study(def)) if self.fits(&def) => "",
                    Some(Read::Study(_)) => continue,
                    Some(Read::Library) => "library",
                    _ => "needs a fix",
                };
                let id = s.id.clone();
                let edit = act(move |app: &mut App| app.open_script(Some(&id)));
                let edit = small_icon(p, icons::EDIT, "Edit script", edit);
                out.push(self.item(app, study_id(&s.id), &s.name, state.to_string(), "", Some(edit)));
            }
            if !is_searching {
                let new = row().height(30.0).pad_xy(8.0, 0.0).round(6.0).color(p.accent).hover_back(p.hover);
                let new = new.child(text("New script… (paste a Pine Script indicator)"));
                out.push(new.press(act(|app| app.open_script(None))));
            }
        }
        let built_in = || catalog::built_in().iter().filter(|d| self.fits(d));
        // Whether someone's script reads a line is only known once it is read, so all are offered when searched for.
        let bundled =
            || BUNDLED.iter().filter(|b| self.on.is_none() || !b.is_own() || b.source.contains("input.source("));
        if !is_searching {
            out.push(head("Popular"));
            let popular = POPULAR.iter().filter_map(|id| catalog::find(id)).filter(|d| self.fits(d));
            out.extend(popular.map(|d| self.built_in(app, d)));
            if self.on.is_none() {
                out.push(head("Community scripts"));
                out.extend(bundled().filter(|b| !b.is_own()).map(|b| self.bundled(app, b)));
            }
        }
        let mut groups: Vec<&'static str> = Vec::new();
        for name in built_in().map(|d| d.group.name()).chain(BUNDLED.iter().map(|b| b.group.name())) {
            if !groups.contains(&name) {
                groups.push(name);
            }
        }
        for group in groups {
            let own = built_in().filter(|d| d.group.name() == group && matches(d, &words));
            let mut rows: Vec<View> = own.map(|d| self.built_in(app, d)).collect();
            let own = bundled().filter(|b| b.group.name() == group && matches_bundled(b, &words));
            let own = own.filter(|b| self.on.is_none() || is_searching || b.is_own());
            rows.extend(own.map(|b| self.bundled(app, b)));
            if !rows.is_empty() {
                out.push(head(group));
                out.extend(rows);
            }
        }
        if out.is_empty() {
            out.push(row().pad(8.0).child(text("No matches").color(p.muted)));
        }
        out
    }

    /// The first one that fits what is searched for.
    fn first(&self, app: &App) -> Option<String> {
        let words = self.words.trim().to_lowercase();
        let own = app.scripts.all().into_iter().find(|s| s.name.to_lowercase().contains(&words));
        let built_in = || catalog::built_in().iter().find(|d| self.fits(d) && matches(d, &words)).map(|d| d.id.clone());
        let bundled = || BUNDLED.iter().find(|b| matches_bundled(b, &words)).map(|b| study_id(b.id));
        own.map(|s| study_id(&s.id)).or_else(built_in).or_else(bundled).filter(|_| !words.is_empty())
    }
}

impl Dialog for StudyList {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let all = &app.active().settings.studies;
        let hint = match &self.on {
            Some((uid, line)) => {
                let on = all.iter().find(|i| i.uid == *uid);
                let name = on.map_or(String::new(), |on| instance::line_label(&*app.scripts, all, on, *line));
                format!("Add an indicator on {name}")
            }
            None => "Search indicators, e.g. supertrend, kama, rsi".to_string(),
        };
        let search = input(p, "studies", &self.words, |app, words| {
            app.with(|d: &mut StudyList, _| d.words = words.to_string());
            app.wants.push(crate::app::Want::ScrollTo("studies:list", 0.0));
        });
        let enter = on(|d: &mut StudyList, app| {
            if let Some(id) = d.first(app) {
                d.add(app, &id);
            }
        });
        let search = search.placeholder(hint).focused().submit(enter).height(48.0).size(15.0).pad_xy(16.0, 0.0);
        let search = search.ring(tickr_base::color::Color(0)).back(p.panel).line_below(p.border);
        let active = self.words.trim().is_empty().then(|| self.active_view(app));
        let list = column().maybe(active).child(column().pads(0.0, 8.0, 8.0, 8.0).children(self.catalog(app)));
        let done = row().along(tickr_ui::Along::End).pad_xy(16.0, 10.0).line_above(p.border);
        dialog(p, 560.0)
            .child(search)
            .child(column().height((app.size.1 * 0.62).max(240.0)).child(scroll("studies:list", list)))
            .child(done.child(primary(p, "Done", act(App::close_dialog))))
    }
}

impl App {
    /// Opens the list, for indicators on the chart or on a line of the one named.
    pub fn open_studies(&mut self, on: Option<&str>) {
        let own = on.and_then(|uid| self.active().settings.studies.iter().find(|i| i.uid == uid));
        let line = own.and_then(|own| {
            let def = self.scripts.find(&own.id)?;
            Some((own.uid.clone(), *instance::readable_lines(&def, own).first()?))
        });
        self.open(StudyList { words: String::new(), on: line });
    }

    fn save_template(&mut self) {
        let all = self.active().settings.studies.clone();
        if all.is_empty() {
            return;
        }
        let names: Vec<String> = all.iter().map(|i| self.study_label(&all, i)).collect();
        self.ask_words("Save indicators as template", &names.join(" + "), "Save", move |app, name| {
            app.templates.push(Template { id: new_id(), name: name.to_string(), studies: all.clone() });
            save_templates(&app.store, &app.templates);
            app.changed_settings();
        });
    }

    fn use_template(&mut self, id: &str) {
        let Some(template) = self.templates.iter().find(|t| t.id == id).cloned() else { return };
        let pane = self.active();
        let (id, before) = (pane.id, pane.settings.studies.clone());
        self.set_studies(id, instance::with_new_ids(&template.studies, new_id));
        self.undo_toast(&format!("Applied {}", template.name), move |app| app.set_studies(id, before.clone()));
    }

    fn delete_template(&mut self, id: &str) {
        let Some(at) = self.templates.iter().position(|t| t.id == id) else { return };
        let removed = self.templates.remove(at);
        save_templates(&self.store, &self.templates);
        self.changed_settings();
        self.undo_toast(&format!("Deleted template {}", removed.name), move |app| {
            if !app.templates.iter().any(|t| t.id == removed.id) {
                let at = at.min(app.templates.len());
                app.templates.insert(at, removed.clone());
                save_templates(&app.store, &app.templates);
                app.changed_settings();
            }
        });
    }
}
