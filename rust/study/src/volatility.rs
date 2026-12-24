use crate::color::{BLUE, BLUE_BAND, Color, PINE_RED};
use crate::common::{length, number, stepped, text, titled};
use crate::def::{Def, Group, Input, InputKind, Line, Lines, Needs, Params, Setup, Shown, Study, Texts, study};
use crate::kernels::*;
use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::DAY;

const NAN: f64 = f64::NAN;
const OTHER: &str = "SPY";

fn volatility(id: &str, name: &str) -> Def {
    Def::new(id, name, Group::Volatility)
}

fn other_symbol(texts: &Texts) -> &str {
    texts.get("symbol").map(str::trim).filter(|t| !t.is_empty()).unwrap_or(OTHER)
}

struct Correlated {
    key: String,
    setup: Setup,
    kernel: Pair,
    next: usize,
}

impl Study for Correlated {
    fn step(&mut self, c: &Bar, commit: bool, _lines: Lines, out: &mut Shown) {
        let other = self.setup.outside.series(&self.key).unwrap_or_default();
        let i = self.next + other[self.next.min(other.len())..].iter().take_while(|b| b.time <= c.time).count();
        if commit {
            self.next = i;
        }
        out.put(&[if i > 0 { self.kernel.step(c.close, other[i - 1].close, commit) } else { NAN }]);
    }

    fn asks(&self) -> Vec<String> {
        vec![self.key.clone()]
    }
}

fn correlation() -> Def {
    let symbol = Input::new("symbol", "Symbol", 0.0, InputKind::Text(OTHER.to_string()));
    Def {
        label: Arc::new(|p, texts| format!("CC {} {}", other_symbol(texts), text(p.n("length")))),
        create: Arc::new(|p: &Params, setup: &Setup, texts: &Texts| {
            let key = format!("{}|", other_symbol(texts));
            Box::new(Correlated { key, setup: setup.clone(), kernel: Pair::correlation(p.len("length")), next: 0 })
        }),
        ..volatility("correlation", "Correlation coefficient")
            .priced(0)
            .inputs(vec![symbol, length(20.0)])
            .lines(vec![Line::new("Correlation", BLUE)])
            .needs(Needs::OtherSymbol)
            .range(-1.0, 1.0)
            .midline(0.0)
    }
}

pub fn all() -> Vec<Def> {
    vec![
        volatility("atr", "Average True Range (ATR)")
            .inputs(vec![length(14.0)])
            .label(titled("ATR", &["length"]))
            .lines(vec![Line::new("ATR", Color::rgb(0xb71c1c))])
            .create(|p, _| {
                let mut atr = Atr::new(p.len("length"));
                study(move |c, commit, out| out.put(&[atr.step(c, commit)]))
            }),
        volatility("bbpct", "Bollinger Bands %B")
            .priced(0)
            .inputs(vec![length(20.0), stepped("mult", "StdDev", 2.0, 0.1)])
            .label(titled("%B", &["length", "mult"]))
            .lines(vec![Line::new("%B", BLUE)])
            .levels(&[0.0, 1.0])
            .midline(0.5)
            .band(BLUE_BAND, false)
            .create(|p, _| {
                let (mut mid, mut dev) = (Sma::new(p.len("length")), Stdev::new(p.len("length")));
                let mult = p.n("mult");
                study(move |c, commit, out| {
                    let m = mid.step(c.close, commit);
                    let d = mult * dev.step(c.close, commit);
                    out.put(&[if d == 0.0 { 0.5 } else { (c.close - (m - d)) / (2.0 * d) }]);
                })
            }),
        volatility("bbw", "Bollinger BandWidth")
            .priced(0)
            .inputs(vec![
                length(20.0),
                stepped("mult", "StdDev", 2.0, 0.1),
                number("expansion", "Highest expansion length", 125.0),
                number("contraction", "Lowest contraction length", 125.0),
            ])
            .label(titled("BBW", &["length", "mult"]))
            .lines(vec![
                Line::new("BBW", BLUE),
                Line::new("Highest expansion", PINE_RED.with_alpha(128)),
                Line::new("Lowest contraction", Color::rgb(0x089981).with_alpha(128)),
            ])
            .create(|p, _| {
                let (mut mid, mut dev) = (Sma::new(p.len("length")), Stdev::new(p.len("length")));
                let mut highest = Extremum::highest(p.len("expansion"));
                let mut lowest = Extremum::lowest(p.len("contraction"));
                let mult = p.n("mult");
                study(move |c, commit, out| {
                    let m = mid.step(c.close, commit);
                    let width = (100.0 * 2.0 * mult * dev.step(c.close, commit)) / m;
                    out.put(&[width, highest.step(width, commit), lowest.step(width, commit)]);
                })
            }),
        volatility("hv", "Historical Volatility (annualized %)")
            .priced(0)
            .inputs(vec![length(10.0)])
            .label(titled("HV", &["length"]))
            .lines(vec![Line::new("HV", BLUE)])
            .create(|p, setup| {
                let (mut prev, mut dev) = (Prev::default(), Stdev::new(p.len("length")));
                // A bar counts as a day up to daily charts and as a week above, as on TradingView.
                let days = if setup.interval_ms <= DAY { 1.0 } else { 7.0 };
                let scale = 100.0 * (365.0_f64 / days).sqrt();
                study(move |c, commit, out| {
                    let change = (c.close / prev.step(c.close, commit)).ln();
                    out.put(&[scale * dev.step(change, commit)]);
                })
            }),
        correlation(),
    ]
}
