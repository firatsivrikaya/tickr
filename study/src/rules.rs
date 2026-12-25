//! The rules a screener and a watchlist alert go by: one line of an indicator, or the price, against another or a number.

use crate::catalog;
use crate::def::{Def, InputKind, Params, Profile, Setup, Shown, Texts};
use crate::instance::Defs;
use tickr_base::bar::Bar;
use tickr_base::json::Json;
use tickr_base::number::number_text;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Comparison {
    Above,
    Below,
    CrossesAbove,
    CrossesBelow,
}

impl Comparison {
    pub const ALL: [(Comparison, &'static str, &'static str); 4] = [
        (Comparison::Above, "above", "above"),
        (Comparison::Below, "below", "below"),
        (Comparison::CrossesAbove, "crosses-above", "crosses above"),
        (Comparison::CrossesBelow, "crosses-below", "crosses below"),
    ];

    fn named(name: &str) -> Option<Comparison> {
        Comparison::ALL.iter().find(|c| c.1 == name).map(|c| c.0)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Operand {
    Price,
    Plot(usize),
    Value(f64),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Rule {
    pub id: String,
    pub params: Params,
    pub left: Operand,
    pub op: Comparison,
    pub right: Operand,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Outcome {
    pub pass: bool,
    pub value: f64,
}

const SCRIPT_BARS: f64 = 500.0;

fn rule(id: &str, changes: &[(&str, f64)], left: Operand, op: Comparison, right: Operand) -> Rule {
    let mut params = catalog::find(id).map(Def::defaults).unwrap_or_default();
    changes.iter().for_each(|(key, v)| params.set(key, *v));
    Rule { id: id.to_string(), params, left, op, right }
}

/// Rules ready to pick.
pub fn presets() -> Vec<Rule> {
    use Comparison::{Above, Below, CrossesAbove};
    use Operand::{Plot, Price, Value};
    vec![
        rule("rsi", &[], Plot(0), Below, Value(30.0)),
        rule("rsi", &[], Plot(0), Above, Value(70.0)),
        rule("ema", &[("length", 200.0)], Price, Above, Plot(0)),
        rule("ema", &[("length", 200.0)], Price, Below, Plot(0)),
        rule("sma", &[("length", 50.0)], Price, Above, Plot(0)),
        rule("sma", &[("length", 50.0)], Price, CrossesAbove, Plot(0)),
        rule("macd", &[], Plot(1), Above, Plot(2)),
        rule("macd", &[], Plot(1), CrossesAbove, Plot(2)),
        rule("dmi", &[], Plot(0), Above, Value(25.0)),
        rule("stoch", &[], Plot(0), Below, Value(20.0)),
        rule("bb", &[], Price, Above, Plot(0)),
        rule("bb", &[], Price, Below, Plot(2)),
        rule("supertrend", &[], Price, Above, Plot(0)),
        rule("mfi", &[], Plot(0), Below, Value(20.0)),
    ]
}

/// The lines a rule can go by, with their names.
pub fn plots(def: &Def, params: &Params) -> Vec<(usize, String)> {
    let lines = (def.lines)(params);
    lines.into_iter().enumerate().filter(|(_, l)| !l.hidden).map(|(k, l)| (k, l.label)).collect()
}

/// The built-in indicators a rule can be made of.
pub fn indicators() -> impl Iterator<Item = &'static Def> {
    let usable = |d: &&Def| d.profile == Profile::No && !d.from_outside() && !plots(d, &d.defaults()).is_empty();
    catalog::built_in().iter().filter(usable)
}

/// The signal of a script: true while one of its alert conditions holds.
pub fn signal(id: &str, params: Params, series: usize) -> Rule {
    let (left, op, right) = (Operand::Plot(series), Comparison::Above, Operand::Value(0.0));
    Rule { id: id.to_string(), params, left, op, right }
}

impl Rule {
    pub fn is_script(&self) -> bool {
        self.id.starts_with("script:")
    }

    /// The name of the signal it waits for, when it is a script's.
    fn signal_name(&self, def: &Def) -> Option<String> {
        let Operand::Plot(plot) = self.left else {
            return None;
        };
        let alert = def.alerts.iter().find(|a| a.series == plot).filter(|_| self.is_script())?;
        Some(alert.title.clone())
    }

    fn operand_name(&self, def: Option<&Def>, operand: Operand) -> String {
        let (plot, def) = match (operand, def) {
            (Operand::Price, _) => return "Price".to_string(),
            (Operand::Value(v), _) => return number_text(v),
            (Operand::Plot(plot), Some(def)) => (plot, def),
            (Operand::Plot(_), None) => return "?".to_string(),
        };
        let all = plots(def, &self.params);
        let label = def.title(&self.params, &Texts::default());
        let series = all.iter().find(|p| p.0 == plot).map_or("?", |p| p.1.as_str());
        let says_so = all.len() == 1 || label.starts_with(&format!("{series} "));
        if says_so { label } else { format!("{label} {series}") }
    }

    pub fn describe(&self, defs: &dyn Defs) -> String {
        let def = defs.find(&self.id);
        if let Some(def) = &def
            && let Some(signal) = self.signal_name(def)
        {
            return format!("{}: {signal}", def.name);
        }
        let verb = Comparison::ALL[self.op as usize].2;
        let (left, right) = (self.operand_name(def.as_ref(), self.left), self.operand_name(def.as_ref(), self.right));
        format!("{left} {verb} {right}")
    }

    /// The line whose value a result shows.
    fn shown(&self) -> Option<usize> {
        [self.left, self.right].into_iter().find_map(|o| if let Operand::Plot(k) = o { Some(k) } else { None })
    }

    pub fn shown_label(&self, defs: &dyn Defs) -> String {
        let Some(def) = defs.find(&self.id) else {
            return String::new();
        };
        let plot = self.shown().and_then(|k| plots(&def, &self.params).into_iter().find(|p| p.0 == k));
        self.signal_name(&def).or(plot.map(|p| p.1)).unwrap_or_default()
    }

    /// How many bars it needs to have settled.
    pub fn bars_needed(&self, defs: &dyn Defs) -> usize {
        let mut need = if self.is_script() { SCRIPT_BARS } else { 120.0 };
        for i in defs.find(&self.id).iter().flat_map(|d| &d.inputs) {
            if i.kind == InputKind::Number && i.step.unwrap_or(1.0) >= 1.0 {
                need = need.max(self.params.get(&i.key).unwrap_or(i.value) * 5.0);
            }
        }
        need.ceil().min(1000.0) as usize
    }

    /// What it says about the last of some bars. None when that can't be told yet.
    pub fn evaluate(&self, bars: &[Bar], values: &LastValues) -> Option<Outcome> {
        let last = bars.len().checked_sub(1).filter(|k| *k > 0)?;
        let at = |o: Operand, now: bool| {
            let v = match o {
                Operand::Price => bars[if now { last } else { last - 1 }].close,
                Operand::Value(v) => v,
                Operand::Plot(k) => *if now { &values.now } else { &values.before }.get(k)?,
            };
            Some(v).filter(|v| v.is_finite())
        };
        let (a, b) = (at(self.left, true)?, at(self.right, true)?);
        let pass = match self.op {
            Comparison::Above => a > b,
            Comparison::Below => a < b,
            Comparison::CrossesAbove => at(self.left, false)? <= at(self.right, false)? && a > b,
            Comparison::CrossesBelow => at(self.left, false)? >= at(self.right, false)? && a < b,
        };
        let value = self.shown().map_or(a, |k| values.now.get(k).copied().unwrap_or(f64::NAN));
        Some(Outcome { pass, value })
    }

    /// What its indicator comes to on the last two bars, for this and every rule of the same settings.
    pub fn values(&self, defs: &dyn Defs, bars: &[Bar], setup: &Setup) -> Option<LastValues> {
        let def = defs.find(&self.id).filter(|_| bars.len() > 1)?;
        let mut study = (def.create)(&self.params, setup, &Texts::default());
        let mut out = LastValues::default();
        let mut shown = Shown::default();
        for (k, c) in bars.iter().enumerate() {
            shown.clear();
            study.step(c, k + 1 < bars.len(), &[], &mut shown);
            if k + 2 >= bars.len() {
                out.before = std::mem::replace(&mut out.now, shown.values.clone());
            }
        }
        Some(out)
    }

    pub fn json(&self) -> Json {
        let operand = |o: Operand| match o {
            Operand::Price => tickr_base::object! { "kind" => "price" },
            Operand::Plot(k) => tickr_base::object! { "kind" => "plot", "plot" => k as f64 },
            Operand::Value(v) => tickr_base::object! { "kind" => "value", "value" => v },
        };
        let params = self.params.entries().iter().map(|(k, v)| (k.clone(), Json::from(*v))).collect();
        tickr_base::object! {
            "id" => self.id.as_str(),
            "params" => Json::Object(params),
            "left" => operand(self.left),
            "op" => Comparison::ALL[self.op as usize].1,
            "right" => operand(self.right),
        }
    }

    /// Reads a saved rule, in today's form or the first one. None when it can't be right.
    pub fn read(v: &Json, find: &dyn Fn(&str) -> Option<Def>) -> Option<Rule> {
        if v.has("kind") {
            return Rule::from_first_form(v);
        }
        let def = find(v.get("id").text()?)?;
        if !matches!(v.get("params"), Json::Object(_)) {
            return None;
        }
        let mut params = def.defaults();
        for i in &def.inputs {
            if let Some(n) = v.get("params").get(&i.key).number().filter(|n| n.is_finite()) {
                params.set(&i.key, n.max(i.min.unwrap_or(f64::NEG_INFINITY)).min(i.max.unwrap_or(f64::INFINITY)));
            }
        }
        let count = (def.lines)(&params).len() as f64;
        let operand = |v: &Json| match v.get("kind").text()? {
            "price" => Some(Operand::Price),
            "value" => v.get("value").number().filter(|n| n.is_finite()).map(Operand::Value),
            "plot" => {
                let k = v.get("plot").number().filter(|k| k.fract() == 0.0 && (0.0..count).contains(k))?;
                Some(Operand::Plot(k as usize))
            }
            _ => None,
        };
        let op = Comparison::named(v.get("op").text()?)?;
        let (left, right) = (operand(v.get("left"))?, operand(v.get("right"))?);
        (!matches!(left, Operand::Value(_))).then_some(Rule { id: def.id, params, left, op, right })
    }

    fn from_first_form(v: &Json) -> Option<Rule> {
        let op = Comparison::named(v.get("op").text()?);
        let op = op.filter(|op| matches!(op, Comparison::Above | Comparison::Below))?;
        let value = v.get("value").number().filter(|n| n.is_finite())?;
        Some(match v.get("kind").text()? {
            "rsi" => rule("rsi", &[], Operand::Plot(0), op, Operand::Value(value)),
            kind @ ("ema" | "sma") => rule(kind, &[("length", value)], Operand::Price, op, Operand::Plot(0)),
            "macd" => rule("macd", &[], Operand::Plot(1), op, Operand::Plot(2)),
            _ => return None,
        })
    }
}

/// An indicator's values on the last bar and the one before.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LastValues {
    pub before: Vec<f64>,
    pub now: Vec<f64>,
}
