//! Stored settings, layouts, groups, alerts on drawings and changes on two devices, as today's app sees them.

use std::collections::{BTreeMap, HashSet};
use tickr_app::drawing_alerts::{Target, follow_drawings, targets};
use tickr_app::groups::{Groups, Picked, Row};
use tickr_app::layouts::{Layout, Plan, Zone, plan_close, plan_drop, zone_at};
use tickr_app::merge::merged;
use tickr_app::settings::Settings;
use tickr_app::store::Entries;
use tickr_app::sync::{Agreed, fingerprint, plan};
use tickr_app::trades::{Outbox, all_json, read_all};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_chart::drawing::Drawing;
use tickr_shared::alerts::{Alert, AlertLine, Condition, Term, Watches};
use tickr_shared::trades::Trade;

fn texts(v: &Json) -> Entries {
    v.entries().iter().map(|(k, v)| (k.clone(), v.text().unwrap_or("").to_string())).collect()
}

fn words(v: &Json) -> Vec<String> {
    v.list().iter().filter_map(|v| v.text().map(str::to_string)).collect()
}

/// In one order, without what stands for nothing, so that only what is said is compared.
fn plain(v: &Json) -> Json {
    match v {
        Json::Object(all) => {
            let all: BTreeMap<String, Json> =
                all.iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k.clone(), plain(v))).collect();
            Json::Object(all.into_iter().collect())
        }
        Json::List(all) => Json::List(all.iter().map(plain).collect()),
        other => other.clone(),
    }
}

fn plan_json(plan: Option<Plan>, count: usize) -> Json {
    let slot = |s: &Option<usize>| s.map_or(Json::from("new"), |k| (k as f64).into());
    plan.map_or(Json::Null, |p| {
        assert!(p.slots.iter().flatten().all(|k| *k < count));
        object! { "layout" => p.layout.def().name.as_str(), "slots" => p.slots.iter().map(slot).collect::<Vec<Json>>() }
    })
}

fn picked_json(p: &Picked) -> Json {
    object! { "groups" => p.groups.clone(), "drawings" => p.drawings.clone() }
}

fn target_json(t: &Target) -> Json {
    let line = AlertLine {
        from: t.shape.from,
        to: t.shape.to,
        reach: t.shape.reach,
        offset: t.shape.offset,
        log: false,
        hours: None,
        daily: false,
        drawing: None,
        part: None,
        label: "x".to_string(),
    };
    let term = Term { condition: Condition::Cross, price: 1.0, watches: Watches::Line(line) };
    let alert = Alert {
        id: "a".into(),
        symbol: "NYSE:KO".into(),
        terms: vec![term],
        repeat: false,
        active: true,
        message: None,
        created: 1.0,
        fired: None,
        expires: None,
    };
    let mut shape = alert.json().take("line");
    shape.take("label");
    let mut out = object! { "label" => t.label.as_str(), "shape" => shape };
    if let Some(part) = &t.part {
        out.set("part", part.as_str());
    }
    out
}

fn zone(name: &str) -> Zone {
    match name {
        "left" => Zone::Left,
        "right" => Zone::Right,
        "top" => Zone::Top,
        "bottom" => Zone::Bottom,
        _ => Zone::Center,
    }
}

fn answer(kind: &str, row: &Json) -> Json {
    let at = |k: usize| row.at(k);
    let layout = || Layout::named(at(1).text().unwrap_or("")).expect("a layout");
    let index = || at(2).number().unwrap_or(0.0) as usize;
    match kind {
        "layout" => {
            let def = layout().def();
            let cell = |c: &tickr_app::layouts::Cell| Json::from(vec![c.x, c.y, c.w, c.h]);
            vec![def.title.as_str().into(), Json::from(def.cells.iter().map(cell).collect::<Vec<Json>>())].into()
        }
        "drop" => plan_json(plan_drop(layout(), index(), zone(at(3).text().unwrap_or(""))), layout().count()),
        "close" => plan_json(plan_close(layout(), index()), layout().count()),
        "zone" => {
            let found = zone_at(at(1).number().unwrap_or(0.0), at(2).number().unwrap_or(0.0));
            format!("{found:?}").to_lowercase().into()
        }
        "merge" => merged(at(1), at(2), at(3)),
        "fingerprint" => fingerprint(at(1).text().unwrap_or("")).into(),
        "plan" => {
            let state = at(2);
            let agreed =
                state.get("version").number().map(|v| Agreed { version: v, hashes: texts(state.get("hashes")) });
            let entries = Some(at(3)).filter(|e| !e.is_null()).map(texts);
            let p = plan(&texts(at(1)), agreed.as_ref(), entries.as_ref(), &texts(at(4)));
            let set = p.set.into_iter().map(|(k, v)| (k, v.into())).collect();
            let take = p.take.into_iter().map(|(k, v)| (k, v.map_or("gone".into(), Json::from))).collect();
            object! { "set" => Json::Object(set), "remove" => p.remove, "take" => Json::Object(take) }
        }
        "groups" => {
            let held = Groups::read(at(1));
            let ids: Vec<String> = (0..8).map(|k| format!("d{k}")).collect();
            let drawings: Vec<&str> = ids.iter().map(String::as_str).collect();
            let set = |k: usize| words(at(k)).into_iter().collect::<HashSet<String>>();
            let row = |r: Row| -> Json {
                match r {
                    Row::Drawing { depth, index } => vec![(depth as f64).into(), Json::from(drawings[index])].into(),
                    Row::Group { depth, id, drawings: own, is_folded } => {
                        let own: Vec<String> = own.into_iter().map(|k| drawings[k].to_string()).collect();
                        vec![(depth as f64).into(), Json::from(id), own.into(), is_folded.into()].into()
                    }
                }
            };
            let rows: Vec<Json> = held.rows(&drawings, &set(2)).into_iter().map(row).collect();
            let picked = held.picked(&drawings, &set(3));
            let (mut moved, mut apart) = (held.clone(), held.clone());
            moved.move_to(&picked, at(4).text().map(str::to_string).as_ref());
            apart.ungroup(at(5).text().unwrap_or(""));
            let name = held.free_name();
            let groups = [held.json(), rows.into(), picked_json(&picked), moved.json(), apart.json(), name.into()];
            groups.to_vec().into()
        }
        "targets" => {
            let d = Drawing::read(at(1)).expect("a drawing");
            targets(&d).iter().map(target_json).collect::<Vec<Json>>().into()
        }
        "follow" => {
            let mut alerts: Vec<Alert> = at(1).list().iter().map(|a| Alert::read(a).expect("an alert")).collect();
            follow_drawings(&mut alerts, "NASDAQ:AAPL", &[Drawing::read(at(2)).expect("a drawing")]);
            alerts.iter().map(Alert::json).collect::<Vec<Json>>().into()
        }
        "settings" => {
            let (own, chart) = Settings::read(at(1).clone(), true).json();
            vec![own, chart].into()
        }
        "outbox" => {
            let all = |k: usize| read_all::<Trade>(at(k));
            let mut held = Outbox { items: Vec::new() };
            held.record(&all(2), &all(1));
            let first = held.clone();
            held.record(&all(3), &all(2));
            let second = held.clone();
            held.settle(&first);
            let over = all_json(&held.over(&all(4)));
            vec![first.json(), second.json(), held.json(), over].into()
        }
        other => panic!("nothing answers {other}"),
    }
}

/// How many places at the end of a row are its answer.
fn expected(kind: &str, row: &Json) -> Json {
    let all = row.list();
    let count = match kind {
        "layout" | "settings" => 2,
        "groups" => 6,
        "outbox" => 4,
        _ => return all[all.len() - 1].clone(),
    };
    all[all.len() - count..].to_vec().into()
}

/// Ids made up on the way differ each time.
fn without_ids(v: &mut Json) {
    match v {
        Json::Object(all) => {
            let is_study = |all: &[(String, Json)]| all.iter().any(|(k, _)| k == "params");
            let is_list = |all: &[(String, Json)]| all.iter().any(|(k, _)| k == "symbols");
            if is_study(all) {
                all.retain(|(k, _)| k != "uid");
            }
            if is_list(all) {
                all.retain(|(k, _)| k != "id");
            }
            // What was moved elsewhere stays behind there, a tool that doesn't exist is passed along by today's app, and hidden is only said when it is so.
            all.retain(|(k, v)| {
                k != "activeWatchlist" && k != "lineTool" && !(k == "hidden" && v.bool() == Some(false))
            });
            all.iter_mut()
                .filter(|(k, v)| k == "shape" && v.text() == Some("nothing"))
                .for_each(|(_, v)| *v = "rect".into());
            all.iter_mut().for_each(|(_, v)| without_ids(v));
        }
        Json::List(all) => all.iter_mut().for_each(without_ids),
        _ => {}
    }
}

#[test]
fn everything_remembered_is_understood_the_same() {
    let rows = Json::parse(include_str!("remembered.json")).expect("answers");
    let mut wrong = Vec::new();
    for row in rows.list() {
        let kind = row.at(0).text().unwrap_or("");
        let (mut mine, mut theirs) = (answer(kind, row), expected(kind, row));
        if kind == "settings" {
            without_ids(&mut mine);
            without_ids(&mut theirs);
        }
        if kind == "plan" {
            // Null means that it goes away, which `plain` would leave out.
            if let Json::Object(all) = &mut theirs {
                for (_, v) in all.iter_mut().filter(|(k, _)| k == "take") {
                    if let Json::Object(take) = v {
                        take.iter_mut().filter(|(_, v)| v.is_null()).for_each(|(_, v)| *v = "gone".into());
                    }
                }
            }
        }
        if plain(&mine) != plain(&theirs) {
            wrong.push(format!("{kind}\n  {}\n  mine   {}\n  theirs {}", row.at(1), plain(&mine), plain(&theirs)));
        }
    }
    let shown: String = wrong.iter().take(6).map(|w| w.chars().take(1800).collect::<String>() + "\n").collect();
    assert!(wrong.is_empty(), "{} of {} differ:\n{shown}", wrong.len(), rows.list().len());
}
