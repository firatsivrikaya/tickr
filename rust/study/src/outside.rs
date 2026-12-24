use crate::color::{Color, DOWN, UP};
use crate::common::titled;
use crate::def::{Def, Derivative, Fundamentals, Group, Line, Needs, Shape, study};

const NAN: f64 = f64::NAN;
const BILLION: f64 = 1e9;

fn derivative(kind: Derivative, id: &str, name: &str, short: &'static str, line: Line) -> Def {
    Def::new(id, name, Group::Derivatives)
        .label(titled(short, &[]))
        .lines(vec![line])
        .needs(Needs::Derivative(kind))
        .create(move |_, setup| {
            let points = setup.outside.derivatives(kind);
            let length = setup.interval_ms;
            let (mut next, mut last) = (0, NAN);
            study(move |c, commit, out| {
                let told = points[next..].iter().take_while(|p| p.time <= c.time + length).count();
                let v = if told > 0 { points[next + told - 1].value } else { last };
                if commit {
                    (next, last) = (next + told, v);
                }
                out.put(&[v]);
                if kind == Derivative::Funding {
                    out.color(if v < 0.0 { DOWN } else { UP });
                }
            })
        })
}

fn fundamental(id: &str, name: &str, short: &'static str, color: u32, value: fn(&Fundamentals, f64) -> f64) -> Def {
    Def::new(id, name, Group::Fundamentals)
        .label(titled(short, &[]))
        .lines(vec![Line::new(short, Color::rgb(color))])
        .needs(Needs::Fundamentals)
        .create(move |_, setup| {
            let points = setup.outside.fundamentals();
            let length = setup.interval_ms;
            let mut next = 0;
            study(move |c, commit, out| {
                let i = next + points[next..].iter().take_while(|p| p.time <= c.time + length).count();
                if commit {
                    next = i;
                }
                let v = if i > 0 { value(&points[i - 1], c.close) } else { NAN };
                out.put(&[if v.is_finite() { v } else { NAN }]);
            })
        })
}

fn ratio(a: f64, b: f64) -> f64 {
    if b > 0.0 { a / b } else { NAN }
}

pub fn all() -> Vec<Def> {
    vec![
        derivative(
            Derivative::Funding,
            "funding",
            "Funding rate (perpetual)",
            "Funding %",
            Line::new("Funding", UP).shape(Shape::Histogram),
        )
        .levels(&[0.0]),
        derivative(
            Derivative::OpenInterest,
            "openInterest",
            "Open interest (perpetual)",
            "Open interest",
            Line::new("OI", Color::rgb(0xf0b429)),
        ),
        derivative(
            Derivative::LongShort,
            "longShort",
            "Long/short account ratio",
            "Long/short",
            Line::new("Ratio", Color::rgb(0x5b8def)),
        )
        .levels(&[1.0]),
        fundamental("pe", "Price to earnings (P/E, TTM)", "P/E", 0x2962ff, |f, close| ratio(close, f.eps)),
        fundamental("ps", "Price to sales (P/S, TTM)", "P/S", 0x7e57c2, |f, close| ratio(close * f.shares, f.revenue)),
        fundamental("pb", "Price to book (P/B)", "P/B", 0x00897b, |f, close| ratio(close * f.shares, f.equity)),
        fundamental("marketcap", "Market cap (billions)", "Market cap B", 0xf57c00, |f, close| {
            close * f.shares / BILLION
        }),
        fundamental("eps", "Earnings per share (EPS, TTM)", "EPS", 0x43a047, |f, _| f.eps),
        fundamental("revenue", "Revenue (TTM, billions)", "Revenue B", 0x1e88e5, |f, _| f.revenue / BILLION),
        fundamental("netmargin", "Net margin (TTM, %)", "Net margin %", 0xe91e63, |f, _| {
            ratio(f.net_income, f.revenue) * 100.0
        }),
    ]
}
