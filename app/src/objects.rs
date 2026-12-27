//! What is on the chart: its indicators and drawings as lists, and every value at the bar the pointer is on.

use crate::act::{Act, act};
use crate::app::App;
use crate::groups::{Groups, Picked, Row};
use crate::menu::{Item, item};
use crate::pane::Pane;
use crate::panels::Tab;
use crate::tools::{icon_of, info_of};
use crate::widgets::{View, icons, pic, text_badge};
use std::collections::HashSet;
use tickr_base::number::{format_price, price_precision};
use tickr_chart::drawing::{Drawing, Family, Kind, Tool};
use tickr_chart::tell::Figure;
use tickr_market::symbol::ticker_of;
use tickr_ui::{Drag, DragPhase, column, row, scroll, text};

const ROW: f64 = 32.0;
const UNLOCKED: &str =
    r#"<rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 0 1 4.9-.7"/>"#;

#[derive(Default)]
pub struct Objects {
    folded: HashSet<String>,
    selected: HashSet<String>,
    /// The row a range is selected from.
    anchor: String,
    /// An indicator that is dragged, and before which row it would go.
    dragged: Option<(String, usize)>,
    /// Drawings that are dragged, and the group they would go in.
    moved: Option<(Picked, Option<Option<String>>)>,
}

fn price(v: f64) -> String {
    format_price(v, price_precision(v))
}

/// What a kind of drawing is called.
pub fn drawing_name(kind: Kind) -> &'static str {
    info_of(Tool::Draw(kind)).map_or(kind.title(), |t| t.label)
}

fn row_id<'a>(own: &'a Row, drawings: &'a [Drawing]) -> &'a str {
    match own {
        Row::Group { id, .. } => id,
        Row::Drawing { index, .. } => &drawings[*index].id,
    }
}

fn ids_of(own: &Row, drawings: &[Drawing]) -> Vec<String> {
    let id = |k: &usize| drawings[*k].id.clone();
    match own {
        Row::Group { drawings, .. } => drawings.iter().map(id).collect(),
        Row::Drawing { index, .. } => vec![id(index)],
    }
}

impl App {
    /// The drawings of the active chart, the newest first, and the groups they are in.
    fn drawn(&self) -> (Vec<Drawing>, Groups) {
        let pane = self.active();
        let drawings = pane.chart.drawings().iter().rev().cloned().collect();
        (drawings, Groups::load(&self.store, pane.symbol()))
    }

    fn drawn_rows(&self, drawings: &[Drawing], held: &Groups) -> Vec<Row> {
        let ids: Vec<&str> = drawings.iter().map(|d| d.id.as_str()).collect();
        held.rows(&ids, &self.objects.folded)
    }

    fn drawing_detail(&self, pane: &Pane, d: &Drawing) -> String {
        if d.kind.is_note() {
            return d.text.lines().next().unwrap_or("").to_string();
        }
        let when = || self.time_text(pane, d.points[0].0 as i64);
        match d.kind.family() {
            Family::Level => price(d.points[0].1),
            Family::LevelFrom => format!("{} · {}", price(d.points[0].1), when()),
            Family::Position => format!("Entry {} · {}", price(d.points[0].1), when()),
            _ => when(),
        }
    }

    /// Other drawings were selected on the chart.
    pub fn drawings_selected(&mut self, ids: Vec<String>) {
        if ids.is_empty() {
            // What isn't on the chart can't be selected there, but stays so here.
            let own = self.objects.selected.clone();
            let pane = self.active();
            let is_away = |id: &String| {
                let shows = |d: &Drawing| !d.hidden && d.frames.shows(pane.settings.interval);
                pane.chart.drawing(id).is_some_and(|d| !shows(d))
            };
            if own.iter().all(is_away) {
                return;
            }
        }
        self.objects.selected = ids.into_iter().collect();
    }

    fn pick_drawings(&mut self, id: &str) {
        let (drawings, held) = self.drawn();
        let rows = self.drawn_rows(&drawings, &held);
        let at = |id: &str| rows.iter().position(|r| row_id(r, &drawings) == id);
        let Some(own) = at(id) else { return };
        let ids = ids_of(&rows[own], &drawings);
        let selected = &mut self.objects.selected;
        if let Some(anchor) = at(&self.objects.anchor).filter(|_| self.mods.shift) {
            let range = anchor.min(own)..=anchor.max(own);
            *selected = rows[range].iter().flat_map(|r| ids_of(r, &drawings)).collect();
        } else {
            self.objects.anchor = id.to_string();
            if self.mods.ctrl {
                let was_on = ids.iter().all(|d| selected.contains(d));
                selected.retain(|d| !ids.contains(d));
                if !was_on {
                    selected.extend(ids);
                }
            } else {
                *selected = ids.into_iter().collect();
            }
        }
        let all: Vec<String> = self.objects.selected.iter().cloned().collect();
        self.active_mut().chart.select_drawings(&all);
    }

    /// What is selected, or just this row when it isn't among that.
    fn picked_with(&self, id: &str, drawings: &[Drawing], held: &Groups) -> Picked {
        let ids: Vec<&str> = drawings.iter().map(|d| d.id.as_str()).collect();
        let picked = held.picked(&ids, &self.objects.selected);
        if picked.groups.iter().chain(&picked.drawings).any(|own| own == id) {
            return picked;
        }
        let own = vec![id.to_string()];
        match held.group(id) {
            Some(_) => Picked { groups: own, drawings: Vec::new() },
            None => Picked { groups: Vec::new(), drawings: own },
        }
    }

    fn change_groups(&mut self, change: impl FnOnce(&mut Groups)) {
        let symbol = self.active().settings.symbol.clone();
        let mut held = Groups::load(&self.store, &symbol);
        change(&mut held);
        held.save(&self.store, &symbol);
        self.changed_settings();
    }

    fn new_group(&mut self, items: Picked) {
        let (_, held) = self.drawn();
        self.ask_words("New group", &held.free_name(), "Create", move |app, name| {
            let existing: HashSet<String> = app.active().chart.drawings().iter().map(|d| d.id.clone()).collect();
            app.change_groups(|held| _ = held.group_up(&items, name, &existing));
        });
    }

    pub fn group_drawings(&mut self, drawings: Vec<String>) {
        self.new_group(Picked { drawings, ..Picked::default() });
    }

    fn group_items(&self, id: &str) -> Vec<Item> {
        let (drawings, held) = self.drawn();
        let picked = self.picked_with(id, &drawings, &held);
        let homes: HashSet<Option<String>> = picked
            .groups
            .iter()
            .map(|g| held.group(g).and_then(|g| g.parent.clone()))
            .chain(picked.drawings.iter().map(|d| held.members.get(d).cloned()))
            .collect();
        let ids: Vec<&str> = drawings.iter().map(|d| d.id.as_str()).collect();
        let everything = held.rows(&ids, &HashSet::new());
        let path = |g: &str| {
            let own = g.to_string();
            let up = |id: &String| held.group(id).and_then(|g| g.parent.clone());
            let mut names: Vec<String> =
                std::iter::successors(Some(own), up).filter_map(|id| held.group(&id).map(|g| g.name.clone())).collect();
            names.reverse();
            names.join(" / ")
        };
        let items = picked.clone();
        let mut out: Vec<Item> = vec![item("New group…", move |app| app.new_group(items.clone())).into()];
        if held.group(id).is_some() {
            let (own, gone) = (id.to_string(), id.to_string());
            let name = held.group(id).map_or(String::new(), |g| g.name.clone());
            let rename = move |app: &mut App| {
                let id = own.clone();
                app.ask_words("Rename group", &name, "Save", move |app, name| {
                    app.change_groups(|held| held.rename(&id, name));
                });
            };
            out.push(item("Rename…", rename).into());
            out.push(item("Ungroup", move |app| app.change_groups(|held| held.ungroup(&gone))).into());
        }
        let is_target = |own: &Row| match own {
            Row::Group { id, .. } if !picked.groups.iter().any(|g| held.is_within(Some(id), g)) => Some(id.clone()),
            _ => None,
        };
        let all: Vec<String> = everything.iter().filter_map(is_target).collect();
        if !all.is_empty() {
            out.push(Item::Heading("Move to".to_string()));
            let to = |home: Option<String>, label: String| -> Item {
                let is_on = homes.len() == 1 && homes.contains(&home);
                let items = picked.clone();
                let go = move |app: &mut App| app.change_groups(|held| held.move_to(&items, home.as_ref()));
                item(label, go).checked(is_on).into()
            };
            out.extend(all.into_iter().map(|g| to(Some(g.clone()), path(&g))));
            out.push(to(None, "No group".to_string()));
        }
        let inside = everything.iter().filter(|r| match r {
            Row::Group { id, .. } => picked.groups.contains(id),
            Row::Drawing { .. } => false,
        });
        let mut ids = picked.drawings.clone();
        ids.extend(inside.flat_map(|r| ids_of(r, &drawings)));
        if let Some(frames) = self.drawing_frames(self.active_id(), ids) {
            out.extend([Item::Line, frames]);
        }
        out
    }

    fn drag_study(&mut self, uid: &str, at: usize, d: Drag) {
        let all = self.active().settings.studies.clone();
        let to = (at as f64 + (d.y / ROW).floor()).clamp(0.0, all.len().saturating_sub(1) as f64) as usize;
        match d.phase {
            DragPhase::Move => self.objects.dragged = Some((uid.to_string(), to)),
            DragPhase::End => {
                self.objects.dragged = None;
                let mut all = all;
                if to != at {
                    let own = all.remove(at);
                    all.insert(to, own);
                    self.set_studies(self.active_id(), all);
                }
            }
            _ => {}
        }
    }

    fn drag_drawing(&mut self, id: &str, at: usize, d: Drag) {
        let (drawings, held) = self.drawn();
        let rows = self.drawn_rows(&drawings, &held);
        let to = at as f64 + (d.y / ROW).floor();
        // Over nothing, a drawing leaves its group.
        let home = match rows.get(to.max(0.0) as usize) {
            Some(Row::Group { id, .. }) => Some(id.clone()),
            Some(Row::Drawing { index, .. }) => held.members.get(&drawings[*index].id).cloned(),
            None => None,
        };
        match d.phase {
            DragPhase::Move => {
                let picked = self.picked_with(id, &drawings, &held);
                let is_inside = picked.groups.iter().any(|g| held.is_within(home.as_ref(), g));
                self.objects.moved = Some((picked, (!is_inside).then_some(home)));
            }
            DragPhase::End => {
                if let Some((picked, Some(home))) = self.objects.moved.take() {
                    self.change_groups(|held| held.move_to(&picked, home.as_ref()));
                }
            }
            _ => {}
        }
    }

    fn object_button(&self, markup: &'static str, hint: &'static str, is_on: bool, on: Act) -> View {
        let p = &self.palette;
        let own = row().width(24.0).height(24.0).centered().round(6.0).hover_color(p.text).hover_back(p.hover);
        let own = own.color(if is_on { p.accent } else { p.muted }).child(pic(markup).height(13.0));
        let own = own.hint(hint).press(on).unfocusable();
        if is_on { own } else { own.dim_until_hover() }
    }

    fn study_row(&self, pane: &Pane, k: usize) -> View {
        let p = &self.palette;
        let all = &pane.settings.studies;
        let own = &all[k];
        let id = pane.id;
        let is_away = !own.frames.shows(pane.settings.interval);
        let mut label = self.study_label(all, own);
        if is_away {
            label = format!("{label} · {}", own.frames.label());
        }
        let of = |job: fn(&mut App, u64, &str)| {
            let uid = own.uid.clone();
            act(move |app| job(app, id, &uid))
        };
        let (eye, hint) = if own.hidden { (icons::EYE_OFF, "Show") } else { (icons::EYE, "Hide") };
        let toggle = of(|app, id, uid| app.change_study(id, uid, |i| i.hidden = !i.hidden));
        let remove = of(|app, id, uid| app.remove_studies(id, &[uid.to_string()]));
        let name = text(label).grow().shrink().when(own.hidden || is_away, |n| n.alpha(0.45));
        let (menu, dragged) = (own.uid.clone(), own.uid.clone());
        let is_target = self.objects.dragged.as_ref().is_some_and(|(_, to)| *to == k);
        let is_dragged = self.objects.dragged.as_ref().is_some_and(|(uid, _)| *uid == own.uid);
        row()
            .height(ROW)
            .pads(0.0, 6.0, 0.0, 12.0)
            .gap(2.0)
            .hover_back(p.hover)
            .when(is_target, |n| n.ring(p.accent))
            .when(is_dragged, |n| n.back(p.accent.faded(0.14)))
            .child(name)
            .child(self.object_button(eye, hint, own.hidden, toggle))
            .child(self.object_button(icons::SETTINGS, "Settings", false, of(App::open_study_settings)))
            .child(self.object_button(icons::CLOSE, "Remove", false, remove))
            .press(of(App::open_study_settings))
            .menu(move |x, y| {
                let uid = menu.clone();
                act(move |app| app.open_menu(x, y, app.study_items(id, &uid)))
            })
            .drag(move |d| {
                let uid = dragged.clone();
                Some(act(move |app| app.drag_study(&uid, k, d)))
            })
    }

    fn drawn_row(&self, pane: &Pane, k: usize, own: &Row, drawings: &[Drawing], held: &Groups) -> View {
        let p = &self.palette;
        let id = row_id(own, drawings).to_string();
        let ids = ids_of(own, drawings);
        let all: Vec<&Drawing> = drawings.iter().filter(|d| ids.contains(&d.id)).collect();
        let is_hidden = all.iter().all(|d| d.hidden);
        let is_locked = all.iter().all(|d| d.locked);
        let is_dim = all.iter().all(|d| d.hidden || !d.frames.shows(pane.settings.interval));
        let is_selected = ids.iter().all(|d| self.objects.selected.contains(d));
        let is_target = matches!(&self.objects.moved, Some((_, Some(Some(home)))) if *home == id);
        let (depth, lead, name, detail) = match own {
            Row::Group { depth, is_folded, .. } => {
                let fold = id.clone();
                let toggle = act(move |app| {
                    if !app.objects.folded.remove(&fold) {
                        app.objects.folded.insert(fold.clone());
                    }
                });
                let markup = if *is_folded { icons::RIGHT } else { icons::FOLD };
                let lead = row().width(20.0).height(24.0).centered().color(p.muted).child(pic(markup).height(13.0));
                let name = held.group(&id).map_or(String::new(), |g| g.name.clone());
                (*depth, lead.press(toggle), text(name).bold(), all.len().to_string())
            }
            Row::Drawing { depth, index } => {
                let d = &drawings[*index];
                let icon = pic(icon_of(Tool::Draw(d.kind))).height(15.0);
                let lead = row().width(21.0).color(p.muted).child(icon);
                let framed = d.frames.from.is_some() || d.frames.to.is_some();
                let frames = if framed { format!("{} · ", d.frames.label()) } else { String::new() };
                let detail = format!("{frames}{}", self.drawing_detail(pane, d));
                (*depth, lead, text(drawing_name(d.kind)), detail)
            }
        };
        let change = |job: fn(&mut Drawing, bool), to: bool| {
            let ids = ids.clone();
            act(move |app| app.active_mut().chart.change_drawings(&ids, |d| job(d, to)))
        };
        let gone = ids.clone();
        let remove = act(move |app| {
            if !is_locked {
                app.active_mut().chart.delete_drawings(&gone);
            }
        });
        let (eye, eye_hint) = if is_hidden { (icons::EYE_OFF, "Show") } else { (icons::EYE, "Hide") };
        let (lock, lock_hint) = if is_locked { (icons::LOCK, "Unlock") } else { (UNLOCKED, "Lock") };
        let group_hint = if matches!(own, Row::Group { .. }) { "Group options" } else { "Move to a group" };
        let (by_button, by_menu, dragged, pressed) = (id.clone(), id.clone(), id.clone(), id);
        let group = self.object_button(icons::FOLDER, group_hint, false, act(|_| {})).press_at(move |area| {
            let id = by_button.clone();
            act(move |app| app.open_menu(area.x, area.bottom(), app.group_items(&id)))
        });
        let words = row().gap(6.0).grow().shrink().when(is_dim, |n| n.alpha(0.45));
        let words = words.child(name).child(text(detail).size(12.0).color(p.muted).shrink());
        let remove_hint = if is_locked { "Unlock it to delete" } else { "Delete" };
        row()
            .height(ROW)
            .pads(0.0, 6.0, 0.0, 12.0 + depth as f64 * 16.0)
            .gap(2.0)
            .hover_back(p.hover)
            .when(is_selected, |n| n.back(p.accent.faded(0.14)))
            .when(is_target, |n| n.ring(p.accent))
            .child(lead)
            .child(words)
            .child(group)
            .child(self.object_button(eye, eye_hint, is_hidden, change(|d, to| d.hidden = to, !is_hidden)))
            .child(self.object_button(lock, lock_hint, is_locked, change(|d, to| d.locked = to, !is_locked)))
            .child(self.object_button(icons::CLOSE, remove_hint, false, remove))
            .press(act(move |app| app.pick_drawings(&pressed)))
            .menu(move |x, y| {
                let id = by_menu.clone();
                act(move |app| app.open_menu(x, y, app.group_items(&id)))
            })
            .drag(move |d| {
                let id = dragged.clone();
                Some(act(move |app| app.drag_drawing(&id, k, d)))
            })
            .unfocusable()
    }

    pub fn objects_view(&self) -> View {
        let p = &self.palette;
        let pane = self.active();
        let count = pane.settings.studies.len();
        let head = |name: &'static str, count: usize| {
            let own = row().height(34.0).pads(4.0, 10.0, 4.0, 12.0).gap(6.0).size(12.0).color(p.muted);
            own.child(text(name).bold()).child(text_badge(p, count.to_string()))
        };
        let none =
            |words: &'static str| row().pads(2.0, 12.0, 8.0, 12.0).child(text(words).size(12.0).color(p.muted).flows());
        let studies = column().pads(0.0, 0.0, 6.0, 0.0).children((0..count).map(|k| self.study_row(pane, k)));
        let studies = if count == 0 { studies.child(none("No indicators. Press / to add one.")) } else { studies };
        let (drawings, held) = self.drawn();
        let rows = self.drawn_rows(&drawings, &held);
        let small = |label: &'static str, hint: &'static str, on: Act| {
            let own = row().height(22.0).pad_xy(8.0, 0.0).round(6.0).hover_back(p.hover).hover_color(p.text);
            own.child(text(label).size(11.0)).hint(hint).press(on)
        };
        let group = (!self.objects.selected.is_empty()).then(|| {
            const HINT: &str = "Put the selected drawings in a group (Ctrl or Shift selects several)";
            small(
                "Group",
                HINT,
                act(|app| {
                    let (drawings, held) = app.drawn();
                    let ids: Vec<&str> = drawings.iter().map(|d| d.id.as_str()).collect();
                    let picked = held.picked(&ids, &app.objects.selected);
                    app.new_group(picked);
                }),
            )
        });
        let id = pane.id;
        let clear = (!drawings.is_empty()).then(|| {
            const HINT: &str = "Remove every unlocked drawing on this symbol";
            small("Remove all", HINT, act(move |app| app.clear_drawings(id)))
        });
        let drawn = head("Drawings", drawings.len()).line_above(p.border).child(row().grow()).maybe(group).maybe(clear);
        let notice = (self.settings.drawings_hidden && !drawings.is_empty()).then(|| {
            let show = text("Show them").color(p.accent).press(act(|app| app.show_drawings(true)));
            let words = text("All drawings are hidden.").color(p.muted);
            row().gap(4.0).size(12.0).pads(0.0, 12.0, 6.0, 12.0).child(words).child(show)
        });
        let list = rows.iter().enumerate().map(|(k, own)| self.drawn_row(pane, k, own, &drawings, &held));
        let list = column().pads(0.0, 0.0, 6.0, 0.0).children(list);
        let list = if drawings.is_empty() { list.child(none("No drawings on this symbol.")) } else { list };
        let all = column().child(head("Indicators", count)).child(studies).child(drawn).maybe(notice).child(list);
        scroll("objects", all).grow().shrink()
    }

    pub fn data_view(&self) -> View {
        let p = &self.palette;
        let pane = self.active();
        let Some(data) = pane.chart.data_window() else {
            return row().pads(4.0, 12.0, 8.0, 12.0).child(text("No data yet.").size(12.0).color(p.muted));
        };
        let line = |f: &Figure| {
            let name = text(f.label.clone()).color(p.muted).grow().shrink();
            row().gap(12.0).child(name).child(text(f.word.text.clone()).color(f.word.color))
        };
        let section = |label: String, all: &[Figure], is_hidden: bool| {
            let own = column().gap(2.0).pads(4.0, 12.0, 8.0, 12.0).size(12.0).figures();
            let own =
                own.child(row().pad_xy(0.0, 4.0).child(text(label).bold().shrink())).children(all.iter().map(line));
            own.when(is_hidden, |n| n.alpha(0.5))
        };
        let time = text(data.time.clone()).size(12.0).color(p.muted).figures();
        let mut all = column().pads(6.0, 0.0, 12.0, 0.0).child(row().pads(4.0, 12.0, 8.0, 12.0).child(time));
        all = all.child(section(ticker_of(pane.symbol()).to_string(), &data.bar, false));
        for group in data.groups.iter().filter(|g| !g.figures.is_empty()) {
            all = all.child(section(group.label.clone(), &group.figures, group.hidden).line_above(p.border));
        }
        scroll("data", all).grow().shrink()
    }

    /// Whether what the legend tells is told in the panel too.
    pub fn is_telling_data(&self) -> bool {
        self.is_tab_open(Tab::Chart) && self.panels.shows_data
    }
}
