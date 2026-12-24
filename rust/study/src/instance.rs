//! An indicator as a person has it on a chart.

use crate::catalog;
use crate::color::{Color, next_hue};
use crate::def::{Def, Params, Profile, Texts};
use tickr_base::interval::Interval;

/// How a person changed one of an indicator's lines.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LineStyle {
    pub color: Option<Color>,
    pub width: Option<f64>,
    pub hidden: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct LevelStyle {
    pub value: Option<f64>,
    pub color: Option<Color>,
    pub hidden: bool,
}

/// Another indicator's line that an input reads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Source {
    pub input: String,
    pub uid: String,
    pub line: usize,
}

/// The intervals something is shown on. An end left out goes all the way.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Frames {
    pub from: Option<Interval>,
    pub to: Option<Interval>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Instance {
    pub uid: String,
    pub id: String,
    pub params: Params,
    pub texts: Texts,
    pub hidden: bool,
    pub frames: Frames,
    pub styles: Vec<LineStyle>,
    pub levels: Vec<LevelStyle>,
    pub band: LevelStyle,
    pub gradient_hidden: bool,
    /// How far its colours are turned, so that two of a kind can be told apart.
    pub hue: f64,
    pub timeframe: Option<Interval>,
    /// The share of the chart its pane takes.
    pub size: Option<f64>,
    pub sources: Vec<Source>,
}

/// A horizontal line across an indicator's pane.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Guide {
    pub value: f64,
    pub color: Option<Color>,
    pub hidden: bool,
    pub middle: bool,
}

pub fn guides(def: &Def, levels: &[LevelStyle]) -> Vec<Guide> {
    let base = def.levels.iter().map(|v| (*v, false)).chain(def.midline.map(|v| (v, true)));
    let guide = |(k, (value, middle)): (usize, (f64, bool))| {
        let own = levels.get(k).cloned().unwrap_or_default();
        let color = own.color.or_else(|| def.level_colors.get(k).copied());
        Guide { value: own.value.unwrap_or(value), color, hidden: own.hidden, middle }
    };
    base.enumerate().map(guide).collect()
}

impl Frames {
    /// Bars of trades have no length, so they come by count before one second, the shortest bar that has one.
    pub fn rank(interval: Interval) -> f64 {
        if interval.is_ticks() { interval.count as f64 / 100.0 } else { interval.ms() as f64 }
    }

    pub fn shows(&self, interval: Interval) -> bool {
        let at = Frames::rank(interval);
        self.from.is_none_or(|f| at >= Frames::rank(f)) && self.to.is_none_or(|t| at <= Frames::rank(t))
    }

    pub fn label(&self) -> String {
        match (self.from, self.to) {
            (Some(a), Some(b)) if Frames::rank(a) == Frames::rank(b) => format!("{} only", a.label()),
            (Some(a), Some(b)) => format!("{} to {}", a.label(), b.label()),
            (Some(a), None) => format!("{} and longer", a.label()),
            (None, Some(b)) => format!("{} and shorter", b.label()),
            (None, None) => "All timeframes".to_string(),
        }
    }
}

/// Finds an indicator by its id: a built-in one, or one of the scripts a person has.
pub trait Defs {
    fn find(&self, id: &str) -> Option<Def>;
}

/// Just the built-in ones.
pub struct BuiltIn;

impl Defs for BuiltIn {
    fn find(&self, id: &str) -> Option<Def> {
        catalog::find(id).cloned()
    }
}

/// Puts each after those whose lines it reads. One that reads a line that isn't there, or its own, is left out.
pub fn source_order(all: &[Instance]) -> Vec<usize> {
    let mut placed: Vec<usize> = Vec::new();
    loop {
        let is_placed = |uid: &str| placed.iter().any(|k| all[*k].uid == uid);
        let ready = |k: &usize| !placed.contains(k) && all[*k].sources.iter().all(|s| is_placed(&s.uid));
        let next: Vec<usize> = (0..all.len()).filter(ready).collect();
        if next.is_empty() {
            return placed;
        }
        placed.extend(next);
    }
}

/// Drops every indicator that reads a line that is gone.
pub fn keep_sourced(all: &mut Vec<Instance>) {
    let kept = source_order(all);
    let mut k = 0;
    all.retain(|_| {
        k += 1;
        kept.contains(&(k - 1))
    });
}

/// Copies of indicators under ids of their own, reading each other as the first ones did.
pub fn with_new_ids(all: &[Instance], mut new_id: impl FnMut() -> String) -> Vec<Instance> {
    let ids: Vec<(String, String)> = all.iter().map(|i| (i.uid.clone(), new_id())).collect();
    let renamed = |uid: &String| ids.iter().find(|(old, _)| old == uid).map_or(uid.clone(), |(_, new)| new.clone());
    let source = |s: &Source| Source { uid: renamed(&s.uid), ..s.clone() };
    all.iter()
        .zip(&ids)
        .map(|(i, (_, uid))| Instance {
            uid: uid.clone(),
            sources: i.sources.iter().map(source).collect(),
            ..i.clone()
        })
        .collect()
}

/// Adds one, turning its colours when there is another of its kind.
pub fn add(all: &mut Vec<Instance>, one: Instance) {
    let used: Vec<f64> = all.iter().filter(|i| i.id == one.id).map(|i| i.hue).collect();
    all.push(Instance { hue: next_hue(&used), ..one });
}

fn title(defs: &dyn Defs, all: &[Instance], one: &Instance) -> String {
    let Some(def) = defs.find(&one.id) else {
        return one.id.clone();
    };
    let timeframe = one.timeframe.map(|t| format!(" · {}", t.label())).unwrap_or_default();
    format!("{}{timeframe}{}", def.title(&def.params(&one.params), &one.texts), reads(defs, all, one))
}

/// Its name in the legend.
pub fn label(defs: &dyn Defs, all: &[Instance], one: &Instance) -> String {
    title(defs, all, one)
}

/// ` (EMA 20)` for one that reads that line.
pub fn reads(defs: &dyn Defs, all: &[Instance], one: &Instance) -> String {
    let name = |s: &Source| all.iter().find(|i| i.uid == s.uid).map(|on| line_label(defs, all, on, s.line));
    let names: Vec<String> = one.sources.iter().filter_map(name).collect();
    if names.is_empty() { String::new() } else { format!(" ({})", names.join(", ")) }
}

pub fn line_label(defs: &dyn Defs, all: &[Instance], on: &Instance, line: usize) -> String {
    let lines = defs.find(&on.id).map(|def| (def.lines)(&def.params(&on.params))).unwrap_or_default();
    let name = lines.get(line).map_or("", |l| l.label.as_str());
    title(defs, all, on) + &if lines.len() > 1 { format!(": {name}") } else { String::new() }
}

/// The lines of an indicator that others can read.
pub fn readable_lines(def: &Def, one: &Instance) -> Vec<usize> {
    if def.strategy || def.profile != Profile::No {
        return Vec::new();
    }
    let lines = (def.lines)(&def.params(&one.params));
    lines.iter().enumerate().filter(|(_, l)| !l.hidden).map(|(k, _)| k).collect()
}
