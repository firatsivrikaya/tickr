//! A Pine script as one of tickr's indicators.

use crate::ast::Script;
use crate::broker::Config;
use crate::compile::{Given, InputKind, Program, build};
use crate::heap::Object;
use crate::licence;
use crate::link::{link, split};
use crate::machine::{Instance, Stop};
use crate::requests::{Asked, MAGNIFIER, Magnifier};
use crate::runtime::{BOXES, LABELS, LINES, Runtime, Source, TABLES};
use crate::value::Value;
use crate::{Problem, parse};
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use tickr_base::bar::Bar;
use tickr_base::date::{HOUR, Time};
use tickr_base::interval::Zone;
use tickr_base::number::{number_text, round};
use tickr_study::color::Color;
use tickr_study::def::{
    self, Def, Drawings, Fill, Group, Input, Line, Lines, Params, Setup, Shown, Stopped, Study, Texts,
};
use tickr_study::report::Report;

pub use crate::compile::InputSpec;

const FILL_ON_CLOSE: &str = "_fill_on_close";
const MAGNIFY: &str = "_magnify";
/// How many settings the legend names before it leaves the rest out.
const LEGEND_VALUES: usize = 4;

/// A program and the settings it was built for.
struct Built {
    colors: Vec<f64>,
    program: Arc<Program>,
}

/// A script that has been read and found right.
#[derive(Clone)]
pub struct Compiled {
    pub title: String,
    pub library: bool,
    pub short_title: Option<String>,
    pub overlay: bool,
    pub version: u32,
    pub licence: Option<String>,
    pub warnings: Vec<Problem>,
    source: Arc<str>,
    script: Arc<Script>,
    program: Arc<Program>,
}

pub fn compile(source: &str) -> Result<Compiled, Vec<Problem>> {
    let (main, libraries) = split(source);
    let script = parse(main).and_then(|s| link(s, &libraries, &[])).map_err(|problem| vec![problem])?;
    let program = build(&script, None);
    if !program.problems.is_empty() {
        return Err(program.problems);
    }
    Ok(Compiled {
        title: program.title.clone(),
        library: program.library,
        short_title: program.short_title.clone(),
        overlay: program.overlay,
        version: program.version,
        licence: licence::detect(&script.comments),
        warnings: program.warnings.clone(),
        source: source.into(),
        script: Arc::new(script),
        program: Arc::new(program),
    })
}

fn color_number(v: &Value) -> f64 {
    v.as_color().map_or(-1.0, |c| f64::from(c.0))
}

fn input_for(i: &InputSpec) -> Input {
    let make = |value: f64, kind: def::InputKind| Input::new(&i.key, &i.label, value, kind);
    let ends = |input: Input, last: f64| Input { min: Some(0.0), max: Some(last), step: Some(1.0), ..input };
    let choice = |value: usize, names: Vec<String>| {
        let last = names.len() as f64 - 1.0;
        ends(make(value as f64, def::InputKind::Choice(names)), last)
    };
    let input = if let Some(options) = &i.options {
        let at = options.iter().position(|o| o.equals(&i.default)).unwrap_or(0);
        choice(at, i.labels.clone().unwrap_or_else(|| options.iter().map(said).collect()))
    } else {
        match i.kind {
            InputKind::Bool => ends(make(f64::from(u8::from(i.default.is_true())), def::InputKind::Toggle), 1.0),
            InputKind::Text => make(0.0, def::InputKind::Text(said(&i.default))),
            InputKind::Color => make(color_number(&i.default), def::InputKind::Color),
            InputKind::Source => {
                let names = &Source::ALL[..Source::PRICES];
                let at = names.iter().position(|(_, n)| Some(*n) == i.default.as_text()).unwrap_or(0);
                Input { source: true, ..choice(at, names.iter().map(|(_, n)| n.to_string()).collect()) }
            }
            InputKind::Whole | InputKind::Number => {
                let step = i.step.or((i.kind == InputKind::Whole).then_some(1.0));
                Input { min: i.min, max: i.max, step, ..make(i.default.number(), def::InputKind::Number) }
            }
        }
    };
    Input {
        legacy_key: Some(i.legacy_key.clone()),
        group: i.group.clone(),
        inline: i.inline.clone(),
        tooltip: i.tooltip.clone(),
        ..input
    }
}

/// A setting as JavaScript's `String` writes it.
fn said(v: &Value) -> String {
    if let Value::Number(x) = v { number_text(*x) } else { v.written(None) }
}

/// What a person's settings give an input.
fn value_of(i: &InputSpec, p: &Params, texts: &Texts) -> Value {
    if i.kind == InputKind::Text && i.options.is_none() {
        let chosen = texts.get(&i.key).or_else(|| texts.get(&i.legacy_key));
        return chosen.map_or_else(|| i.default.clone(), Value::text);
    }
    let Some(raw) = p.get(&i.key).or_else(|| p.get(&i.legacy_key)).filter(|v| !v.is_nan()) else {
        return i.default.clone();
    };
    let place = |count: usize| round(raw).clamp(0.0, count as f64 - 1.0) as usize;
    if let Some(options) = i.options.as_ref().filter(|o| !o.is_empty()) {
        return options[place(options.len())].clone();
    }
    match i.kind {
        InputKind::Bool => (raw != 0.0).into(),
        InputKind::Source => Value::text(Source::ALL[place(Source::PRICES)].1),
        InputKind::Color if raw < 0.0 => Value::Na,
        InputKind::Color => Value::Color(Color(round(raw) as u32)),
        InputKind::Whole => Value::Number(round(raw)),
        _ => Value::Number(raw),
    }
}

/// Builds the script again for a person's own colours, which are constants to it.
struct Builder {
    script: Arc<Script>,
    base: Arc<Program>,
    last: Mutex<Option<Built>>,
}

impl Builder {
    fn colors(&self, p: &Params) -> Vec<f64> {
        let picked = self.base.inputs.iter().filter(|i| i.kind == InputKind::Color && i.options.is_none());
        picked.map(|i| p.get(&i.key).unwrap_or_else(|| color_number(&i.default))).collect()
    }

    fn at(&self, p: &Params) -> Arc<Program> {
        let colors = self.colors(p);
        if colors == self.colors(&Params::default()) {
            return self.base.clone();
        }
        let Ok(mut last) = self.last.lock() else {
            return self.base.clone();
        };
        if let Some(built) = last.as_ref().filter(|b| b.colors == colors) {
            return built.program.clone();
        }
        let inputs = self.base.inputs.iter().map(|i| value_of(i, p, &Texts::default())).collect();
        let program = Arc::new(build(&self.script, Some(&Given { inputs, ..Given::default() })));
        let program = if program.problems.is_empty() { program } else { self.base.clone() };
        *last = Some(Built { colors, program: program.clone() });
        program
    }

    fn lines(&self, p: &Params) -> Vec<Line> {
        let program = self.at(p);
        let mut lines = program.series.clone();
        if program.offsets.is_empty() {
            return lines;
        }
        // An offset worked out from settings is known once the script has run, on any bar.
        let inputs = program.inputs.iter().map(|i| value_of(i, p, &Texts::default())).collect();
        let rt = Runtime::new(Setup::new(HOUR, Zone::Utc));
        let mut run = Instance::new(program.clone(), rt, inputs, None);
        let nan = f64::NAN;
        let blank = Bar { time: 0, open: nan, high: nan, low: nan, close: nan, volume: nan, bought: nan };
        if run.step(&blank, false, &[]).is_ok() {
            for (k, reg) in &program.offsets {
                let v = run.register(*reg).number().trunc();
                if v.is_finite() && v != 0.0 {
                    lines[*k].offset = v as i32;
                }
            }
        }
        lines
    }

    fn fills(&self, p: &Params) -> Vec<Fill> {
        self.at(p).fills.clone()
    }
}

impl Compiled {
    pub fn inputs(&self) -> &[InputSpec] {
        &self.program.inputs
    }

    pub fn def(&self, id: &str) -> Def {
        let program = self.program.clone();
        let builder = Arc::new(Builder { script: self.script.clone(), base: program.clone(), last: Mutex::default() });
        let toggle = |key: &str, label: &str, on: bool| {
            let input = Input::new(key, label, f64::from(u8::from(on)), def::InputKind::Toggle);
            Input { min: Some(0.0), max: Some(1.0), step: Some(1.0), ..input }
        };
        let mut inputs: Vec<Input> = program.inputs.iter().map(input_for).collect();
        if let Some(strategy) = &program.strategy {
            inputs.push(toggle(FILL_ON_CLOSE, "Fill orders on bar close", strategy.process_on_close));
            inputs.push(toggle(MAGNIFY, "Bar magnifier (fill orders along smaller bars)", strategy.magnify));
        }
        inputs.extend(program.shapes.iter().map(|s| Input { style: true, ..toggle(&s.key, &s.label, true) }));

        let label = |full: bool| {
            let program = program.clone();
            move |p: &Params, texts: &Texts| {
                let numbers = |i: &&InputSpec| matches!(i.kind, InputKind::Whole | InputKind::Number);
                let mut parts = vec![program.short_title.clone().unwrap_or_else(|| program.title.clone())];
                parts.extend(program.inputs.iter().filter(numbers).map(|i| said(&value_of(i, p, texts))));
                if !full && parts.len() > LEGEND_VALUES + 1 {
                    parts.truncate(LEGEND_VALUES + 1);
                    parts.push("…".to_string());
                }
                parts.join(" ")
            }
        };
        let (lines, fills) = (builder.clone(), builder.clone());
        Def {
            overlay: program.overlay,
            inputs,
            label: Arc::new(label(false)),
            full_label: Some(Arc::new(label(true))),
            lines: Arc::new(move |p| lines.lines(p)),
            fills: Arc::new(move |p| fills.fills(p)),
            levels: program.levels.clone(),
            bar_colors: program.bar_colors,
            backgrounds: program.backgrounds.clone(),
            price_scale: program.price_scale,
            alerts: program.alerts.clone(),
            source: Some(self.source.clone()),
            strategy: program.strategy.is_some(),
            create: Arc::new(move |p, setup, texts| Box::new(Running::new(&builder, p, setup, texts))),
            ..Def::new(id, &program.title, Group::Scripts)
        }
    }

    /// The shorter intervals it always needs.
    pub fn intrabars(&self) -> &[String] {
        &self.program.intrabars
    }
}

/// A script at work on a chart.
struct Running {
    run: Instance,
    magnifier: Option<Magnifier>,
    stopped: Option<Stopped>,
}

impl Running {
    fn new(builder: &Builder, p: &Params, setup: &Setup, texts: &Texts) -> Running {
        let base = &builder.base;
        let inputs: Vec<Value> = base.inputs.iter().map(|i| value_of(i, p, texts)).collect();
        let hidden: HashSet<String> =
            base.shapes.iter().filter(|s| p.get(&s.key) == Some(0.0)).map(|s| s.key.clone()).collect();
        let given = Given { inputs: inputs.clone(), hidden, secured_only: false };
        let program =
            if given.hidden.is_empty() { builder.at(p) } else { Arc::new(build(&builder.script, Some(&given))) };
        let trades = program.strategy.map(|strategy| Config {
            process_on_close: p.get(FILL_ON_CLOSE).map_or(strategy.process_on_close, |v| v == 1.0),
            magnify: p.get(MAGNIFY).map_or(strategy.magnify, |v| v == 1.0),
            ..strategy
        });
        let mut rt = Runtime::new(setup.clone());
        if program.securities > 0 {
            rt.requests = Some(Box::new(Asked::new(builder.script.clone(), given, setup.clone())));
        }
        let magnifier = trades.filter(|t| t.magnify).map(|_| Magnifier::default());
        Running { run: Instance::new(program, rt, inputs, trades), magnifier, stopped: None }
    }
}

impl Study for Running {
    fn step(&mut self, c: &Bar, commit: bool, lines: Lines, out: &mut Shown) {
        if self.stopped.is_some() {
            return;
        }
        let rt = &mut self.run.rt;
        rt.lines.clear();
        rt.lines.extend_from_slice(lines);
        let within = match &mut self.magnifier {
            Some(m) if commit => m.within(c.time, &rt.setup),
            _ => Vec::new(),
        };
        if let Err(Stop { message, pos }) = self.run.step(c, commit, &within) {
            self.stopped = Some(Stopped { message, line: pos.line, column: pos.column });
            return;
        }
        let rt = &self.run.rt;
        out.values.extend_from_slice(&rt.values);
        if self.run.program.dynamic_colors {
            out.colors.extend_from_slice(&rt.colors);
        }
        out.marks.extend_from_slice(&rt.marks);
    }

    fn drawings(&self) -> Option<Arc<Drawings>> {
        let heap = &self.run.rt.heap;
        let mut out = Drawings::default();
        for list in [LINES, LABELS, BOXES, TABLES] {
            let all = heap.array(self.run.rt.drawings[list]).map_or(&[][..], |a| a.items());
            for object in all.iter().filter_map(|v| v.handle().and_then(|h| heap.get(h))) {
                match object {
                    Object::Line(d) => out.lines.push(*d),
                    Object::Label(d) => out.labels.push(d.clone()),
                    Object::Box(d) => out.boxes.push(d.clone()),
                    Object::Table(d) => out.tables.push(d.clone()),
                    _ => {}
                }
            }
        }
        Some(Arc::new(out))
    }

    fn asks(&self) -> Vec<String> {
        let mut keys = self.run.rt.requests.as_ref().map(|r| r.keys()).unwrap_or_default();
        keys.extend(self.magnifier.as_ref().map(|_| MAGNIFIER.to_string()));
        keys
    }

    fn problem(&self) -> Option<Stopped> {
        self.stopped.clone()
    }

    fn report(&self) -> Option<Report> {
        self.run.rt.broker.as_ref().map(crate::broker::Broker::report)
    }

    fn expect(&mut self, last_index: usize, last_time: Time) {
        self.run.rt.last_bar = Some((last_index, last_time));
    }
}
