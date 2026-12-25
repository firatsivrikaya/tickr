//! The settings of every indicator, bundled script and drawing tool: what their windows say, and what each field alone does.

mod common;

use common::{plain, shell};
use tickr_app::act::Act;
use tickr_app::app::App;
use tickr_app::settings::read_studies;
use tickr_app::study_form::StudyForm;
use tickr_base::json::Json;
use tickr_chart::drawing::Drawing;
use tickr_chart::saved::study_json;
use tickr_ui::{Node, Told};

fn shown(node: &Node<Act>) -> Vec<Json> {
    let one = |t: Told<Act>| match t {
        Told::Words(words) => vec!["words".into(), words.into()],
        Told::Tick(is_on, _) => vec!["tick".into(), is_on.into()],
        Told::Field(value, _) => vec!["field".into(), value.into()],
        Told::Choice(at, options) => {
            let names: Vec<Json> = options.iter().map(|(name, _)| name.as_str().into()).collect();
            vec!["choice".into(), at.map_or(-1.0, |k| k as f64).into(), names.into()]
        }
        Told::Hint(hint, _) if hint.starts_with('#') => vec!["color".into(), hint.into()],
        Told::Hint(hint, _) => vec!["hint".into(), hint.into()],
    };
    node.told().into_iter().map(|t| Json::List(one(t))).collect()
}

/// Does to one of the things in a window what the answers did to it.
fn change(app: &mut App, view: &Node<Act>, at: usize) {
    let mut color = false;
    let act = match view.told().into_iter().nth(at) {
        Some(Told::Tick(_, act)) => act.cloned(),
        Some(Told::Field(value, change)) => {
            let next = value.trim().parse::<f64>().map_or_else(|_| format!("{value}x"), |v| (v + 1.0).to_string());
            Some(change(next))
        }
        Some(Told::Choice(chosen, options)) => {
            Some(options[(chosen.unwrap_or(options.len() - 1) + 1) % options.len()].1.clone())
        }
        Some(Told::Hint(_, act)) => {
            color = true;
            act.cloned()
        }
        _ => None,
    };
    act.expect("something to change").on(app);
    // As leaving the field does.
    app.typed = None;
    if color {
        let picker = app.dialog_views().pop().expect("colours");
        let typed = picker.told().into_iter().find_map(|t| match t {
            Told::Field(_, change) => Some(change("#123456".to_string())),
            _ => None,
        });
        typed.expect("digits").on(app);
        press_last(app);
    }
}

/// Presses the last button of the window on top, which is the one that takes what it says.
fn press_last(app: &mut App) {
    let view = app.dialog_views().pop().expect("a window");
    view.last_press().cloned().expect("a button").on(app);
}

fn is_empty(v: &Json) -> bool {
    matches!(v, Json::Object(all) if all.is_empty())
}

/// Without empty places before a changed line and without what isn't hidden, which say nothing either way.
fn filled(v: &Json) -> Json {
    match v {
        Json::Object(all) => {
            let is_said = |k: &str, v: &Json| !(k.to_lowercase().ends_with("hidden") && v.bool() == Some(false));
            let all = all.iter().filter(|(k, v)| is_said(k, v)).map(|(k, v)| (k.clone(), filled(v)));
            Json::Object(all.filter(|(_, v)| !is_empty(v)).collect())
        }
        Json::List(all) => {
            let one = |v: Json| if is_empty(&v) { Json::Null } else { v };
            Json::List(all.iter().map(|v| one(filled(v))).collect())
        }
        other => other.clone(),
    }
}

/// What differs in one from another, with nothing for what is gone.
fn differing(was: &Json, now: &Json) -> Json {
    let (Json::Object(a), Json::Object(b)) = (was, now) else { return now.clone() };
    let mut keys: Vec<&String> = a.iter().map(|(k, _)| k).collect();
    keys.extend(b.iter().map(|(k, _)| k).filter(|k| was.get(k).is_null()));
    let changed = keys.into_iter().filter(|k| plain(was.get(k)) != plain(now.get(k)));
    Json::Object(changed.map(|k| (k.clone(), differing(was.get(k), now.get(k)))).collect())
}

struct Tally {
    same: usize,
    different: Vec<String>,
}

impl Tally {
    fn compare(&mut self, what: &str, own: &Json, answer: &Json) {
        let (own, answer) = (&filled(&plain(own)), &filled(&plain(answer)));
        if plain(own) == plain(answer) {
            self.same += 1;
        } else {
            self.different.push(format!("{what}\n  here  {}\n  today {}", plain(own), plain(answer)));
        }
    }

    fn lines(&mut self, what: &str, own: &[Json], answer: &[Json]) -> bool {
        let k = (0..own.len().max(answer.len())).find(|k| own.get(*k).map(plain) != answer.get(*k).map(plain));
        let Some(k) = k else {
            self.same += 1;
            return true;
        };
        let near =
            |all: &[Json]| Json::List(all.iter().skip(k.saturating_sub(1)).take(4).cloned().collect()).to_string();
        self.different.push(format!("{what} at {k}\n  here  {}\n  today {}", near(own), near(answer)));
        false
    }
}

fn studies(app: &mut App, row: &Json, tally: &mut Tally) {
    let pane = app.active_id();
    let own = row.get("study");
    if let Some(source) = row.get("source").text() {
        app.scripts.put(Some("mine".to_string()), "Mine", source);
    }
    let others = Json::parse(
        r#"[{"uid":"e","id":"ema","params":{"length":21,"source":3}},{"uid":"m","id":"macd","params":{"fast":12,"slow":26,"signal":9}}]"#,
    )
    .expect("others");
    let list = Json::List(vec![others.list()[0].clone(), own.clone(), others.list()[1].clone()]);
    let list = read_studies(&list);
    let before = study_json(&list[1]);
    for tab in row.get("tabs").list() {
        let is_style = tab.get("tab").text() == Some("style");
        let open = |app: &mut App| {
            app.set_studies(pane, list.clone());
            app.open_study_settings(pane, "u");
            app.with(|d: &mut StudyForm, _| d.is_style = is_style);
            app.dialog_views().pop().expect("a window")
        };
        let what = format!("{} {}", own.get("id").text().unwrap_or(""), tab.get("tab").text().unwrap_or(""));
        let view = open(app);
        let is_same = tally.lines(&what, &shown(&view), tab.get("said").list());
        app.close_dialog();
        if !is_same {
            continue;
        }
        for one in tab.get("changes").list() {
            let at = one.list()[0].number().unwrap_or(0.0) as usize;
            let view = open(app);
            change(app, &view, at);
            app.close_dialog();
            let made = app.pane(pane).and_then(|p| p.settings.studies.iter().find(|i| i.uid == "u")).map(study_json);
            tally.compare(&format!("{what} {at}"), &differing(&before, &made.expect("it")), &one.list()[1]);
        }
    }
}

fn drawings(app: &mut App, row: &Json, tally: &mut Tally) {
    let pane = app.active_id();
    let own = Drawing::read(row.get("drawing")).expect("a drawing");
    let before = own.json();
    let open = |app: &mut App| {
        if let Some(pane) = app.pane_mut(pane) {
            pane.chart.set_drawings(vec![own.clone()]);
        }
        app.edit_drawing(pane, "d");
        app.dialog_views().pop()
    };
    let what = plain(row.get("drawing")).to_string();
    let Some(view) = open(app) else {
        tally.compare(&what, &Json::Null, row.get("said"));
        return;
    };
    let is_same = tally.lines(&what, &shown(&view), row.get("said").list());
    app.close_dialog();
    if !is_same {
        return;
    }
    for one in row.get("changes").list() {
        let view = open(app).expect("a window");
        if let Some(at) = one.list()[0].number() {
            change(app, &view, at as usize);
        }
        press_last(app);
        assert!(!app.has_dialog());
        let made = app.pane(pane).and_then(|p| p.chart.drawing("d")).map(Drawing::json).expect("it");
        tally.compare(&format!("{what} {}", one.list()[0]), &differing(&before, &made), &one.list()[1]);
    }
}

#[test]
fn every_settings_window_says_and_does_as_todays() {
    let (mut shell, home) = shell("windows");
    let app = &mut shell.app;
    let answers = Json::parse(include_str!("windows.json")).expect("answers");
    let mut tally = Tally { same: 0, different: Vec::new() };
    for row in answers.list() {
        if row.get("study").is_null() {
            drawings(app, row, &mut tally);
        } else {
            studies(app, row, &mut tally);
        }
    }
    let _ = std::fs::remove_dir_all(home);
    let first: Vec<&String> = tally.different.iter().take(40).collect();
    for one in &first {
        println!("{one}");
    }
    println!("{} the same", tally.same);
    assert!(tally.different.is_empty(), "{} differ", tally.different.len());
}
