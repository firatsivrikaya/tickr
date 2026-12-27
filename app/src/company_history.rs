//! What a company reported over the years, as lines to lay beside other companies'.

use std::collections::HashMap;
use tickr_base::date::{DAY, Date, Time};
use tickr_base::json::Json;
use tickr_client::company::Split;

/// Alpaca knows splits from here on, so what was filed before can't be put in today's shares.
const SPLITS_FROM: &str = "2015-01-01";
const SAME_PERIOD: Time = 10 * DAY;
pub const YEAR: f64 = 365.25 * DAY as f64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Span {
    Year,
    LastFour,
    Quarter,
}

pub type Point = (Time, f64);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unit {
    Dollars,
    PerShare,
    Percent,
    Count,
}

enum Read {
    Figure(&'static str),
    Less(&'static str, &'static str),
    OfRevenue(&'static str),
}

pub struct Metric {
    pub id: &'static str,
    pub label: &'static str,
    pub unit: Unit,
    read: Read,
}

const fn figure(id: &'static str, label: &'static str, unit: Unit) -> Metric {
    Metric { id, label, unit, read: Read::Figure(id) }
}

const fn share(id: &'static str, label: &'static str, part: &'static str) -> Metric {
    Metric { id, label, unit: Unit::Percent, read: Read::OfRevenue(part) }
}

pub const METRICS: [Metric; 15] = [
    figure("revenue", "Revenue", Unit::Dollars),
    figure("grossProfit", "Gross profit", Unit::Dollars),
    figure("operatingIncome", "Operating income", Unit::Dollars),
    figure("netIncome", "Net income", Unit::Dollars),
    figure("eps", "Earnings per share", Unit::PerShare),
    figure("operatingCashFlow", "Operating cash flow", Unit::Dollars),
    Metric {
        id: "freeCashFlow",
        label: "Free cash flow",
        unit: Unit::Dollars,
        read: Read::Less("operatingCashFlow", "capex"),
    },
    figure("research", "Research and development", Unit::Dollars),
    figure("dividendPerShare", "Dividends per share", Unit::PerShare),
    share("grossMargin", "Gross margin", "grossProfit"),
    share("operatingMargin", "Operating margin", "operatingIncome"),
    share("netMargin", "Net margin", "netIncome"),
    figure("cash", "Cash", Unit::Dollars),
    figure("equity", "Equity", Unit::Dollars),
    figure("shares", "Shares, diluted", Unit::Count),
];

struct Filed {
    end: Time,
    value: f64,
    filed: String,
}

pub struct History {
    pub name: String,
    /// By figure: its years and its quarters.
    figures: HashMap<String, (Vec<Filed>, Vec<Filed>)>,
    splits: Vec<Split>,
}

fn read_points(v: &Json) -> Vec<Filed> {
    let one = |p: &Json| {
        let end = Date::parse(p.at(0).text()?)?.start();
        Some(Filed { end, value: p.at(1).number()?, filed: p.at(2).text()?.to_string() })
    };
    v.list().iter().filter_map(one).collect()
}

fn together(a: &[Point], b: &[Point], by: impl Fn(f64, f64) -> f64) -> Vec<Point> {
    let near = |t: Time| b.iter().find(|p| (p.0 - t).abs() < SAME_PERIOD).map(|p| p.1);
    a.iter().filter_map(|(t, v)| Some((*t, by(*v, near(*t)?)))).collect()
}

fn last_four(quarters: &[Point]) -> Vec<Point> {
    let is_year = |w: &&[Point]| (251 * DAY..295 * DAY).contains(&(w[3].0 - w[0].0));
    quarters.windows(4).filter(is_year).map(|w| (w[3].0, w.iter().map(|p| p.1).sum())).collect()
}

impl History {
    pub fn read(v: &Json, splits: Vec<Split>) -> History {
        let one =
            |(id, f): &(String, Json)| (id.clone(), (read_points(f.get("years")), read_points(f.get("quarters"))));
        History {
            name: v.get("name").text().unwrap_or("").to_string(),
            figures: v.get("figures").entries().iter().map(one).collect(),
            splits,
        }
    }

    fn figure(&self, id: &str, span: Span) -> Vec<Point> {
        let Some((years, quarters)) = self.figures.get(id) else { return Vec::new() };
        let is_per_share = matches!(id, "eps" | "dividendPerShare");
        let is_counted = is_per_share || id == "shares";
        let own = if span == Span::Year { years } else { quarters }.iter();
        let own = own.filter(|p| !is_counted || p.filed.as_str() >= SPLITS_FROM).map(|p| {
            let later = self.splits.iter().filter(|s| is_counted && s.date > p.filed);
            let ratio: f64 = later.map(|s| s.ratio).product();
            (p.end, if is_per_share { p.value / ratio } else { p.value * ratio })
        });
        let own: Vec<Point> = own.collect();
        // What is held on a day isn't earned over a period, so four quarters don't add up.
        let is_held = matches!(id, "cash" | "equity" | "shares");
        if span == Span::LastFour && !is_held { last_four(&own) } else { own }
    }

    pub fn points(&self, metric: &Metric, span: Span) -> Vec<Point> {
        let of = |id| self.figure(id, span);
        match metric.read {
            Read::Figure(id) => of(id),
            Read::Less(a, b) => together(&of(a), &of(b), |a, b| a - b),
            Read::OfRevenue(id) => {
                let mut revenue = of("revenue");
                revenue.retain(|p| p.1 > 0.0);
                together(&of(id), &revenue, |a, b| a / b * 100.0)
            }
        }
    }
}

/// Growth from where every company has figures, so that all lines start at nothing. A loss has no growth to speak of.
pub fn growth_of(all: &[Vec<Point>]) -> Vec<Vec<Point>> {
    let start = all.iter().filter_map(|p| p.first()).map(|p| p.0).max().unwrap_or(0);
    let grown = |points: &Vec<Point>| {
        let own = || points.iter().filter(|p| p.0 >= start - 45 * DAY);
        let base = own().next().map_or(0.0, |p| p.1);
        if base > 0.0 { own().map(|(t, v)| (*t, (v / base - 1.0) * 100.0)).collect() } else { Vec::new() }
    };
    all.iter().map(grown).collect()
}

/// How much it grew a year on average, between the first and the last. None from or to a loss, or within a year.
pub fn yearly_growth(points: &[Point]) -> Option<f64> {
    let ((from, a), (to, b)) = (*points.first()?, *points.last()?);
    let years = (to - from) as f64 / YEAR;
    (a > 0.0 && b > 0.0 && years > 0.9).then(|| ((b / a).powf(1.0 / years) - 1.0) * 100.0)
}

/// The point nearest to a moment, no further off than `within`.
pub fn closest(points: &[Point], t: Time, within: f64) -> Option<Point> {
    let best = points.iter().min_by_key(|p| (p.0 - t).abs())?;
    ((best.0 - t).abs() as f64 <= within).then_some(*best)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENDS: [&str; 6] = ["2023-03-31", "2023-06-30", "2023-09-30", "2023-12-31", "2024-03-31", "2024-06-30"];

    fn t(day: &str) -> Time {
        Date::parse(day).expect("a day").start()
    }

    type Figure = (String, (Vec<Filed>, Vec<Filed>));

    fn quarters(id: &str, values: &[f64]) -> Figure {
        let one = |(end, value): (&&str, &f64)| Filed { end: t(end), value: *value, filed: "2024-08-01".into() };
        (id.to_string(), (Vec::new(), ENDS.iter().zip(values).map(one).collect()))
    }

    fn history(figures: Vec<Figure>) -> History {
        History { name: "X".into(), figures: figures.into_iter().collect(), splits: Vec::new() }
    }

    fn metric(id: &str) -> &'static Metric {
        METRICS.iter().find(|m| m.id == id).expect("a metric")
    }

    fn values(h: &History, id: &str, span: Span) -> Vec<f64> {
        h.points(metric(id), span).iter().map(|p| p.1).collect()
    }

    #[test]
    fn four_quarters_add_up_and_none_across_a_missing_one() {
        let mut h = history(vec![quarters("revenue", &[1.0, 2.0, 3.0, 4.0, 5.0, 6.0]), quarters("cash", &[7.0, 8.0])]);
        assert_eq!(values(&h, "revenue", Span::LastFour), [10.0, 14.0, 18.0]);
        assert_eq!(values(&h, "cash", Span::LastFour), [7.0, 8.0]);
        h.figures.get_mut("revenue").expect("revenue").1.remove(2);
        assert!(values(&h, "revenue", Span::LastFour).is_empty());
    }

    #[test]
    fn margins_and_free_cash_flow_need_both_sides() {
        let h = history(vec![
            quarters("operatingCashFlow", &[10.0, 20.0]),
            quarters("capex", &[4.0]),
            quarters("revenue", &[40.0, 0.0]),
            quarters("netIncome", &[10.0, 5.0]),
        ]);
        let of = |id| values(&h, id, Span::Quarter);
        assert_eq!((of("freeCashFlow"), of("netMargin"), of("grossMargin")), (vec![6.0], vec![25.0], vec![]));
    }

    #[test]
    fn what_was_filed_before_a_split_is_put_in_todays_shares() {
        let filed = |end: &str, value: f64, filed: &str| Filed { end: t(end), value, filed: filed.into() };
        let eps = vec![
            filed("2012-12-31", 9.0, "2013-02-01"),
            filed("2022-12-31", 10.0, "2023-02-01"),
            filed("2023-12-31", 1.5, "2024-09-01"),
        ];
        let mut h = history(vec![
            ("eps".into(), (eps, Vec::new())),
            ("shares".into(), (vec![filed("2022-12-31", 100.0, "2023-02-01")], Vec::new())),
        ]);
        h.splits = vec![Split { date: "2024-06-10".into(), ratio: 10.0 }];
        assert_eq!(values(&h, "eps", Span::Year), [1.0, 1.5]);
        assert_eq!(values(&h, "shares", Span::Year), [1000.0]);
    }

    #[test]
    fn growth_is_from_where_all_begin_and_leaves_out_a_loss() {
        let long = vec![(t("2020-12-31"), 1.0), (t("2021-12-31"), 2.0), (t("2022-12-31"), 3.0)];
        let short = vec![(t("2021-12-25"), 10.0), (t("2022-12-25"), 20.0)];
        let loss = vec![(t("2021-12-31"), -5.0), (t("2022-12-31"), 5.0)];
        let grown = growth_of(&[long, short, loss.clone(), Vec::new()]);
        let grown: Vec<Vec<f64>> = grown.iter().map(|l| l.iter().map(|p| p.1).collect()).collect();
        assert_eq!(grown, [vec![0.0, 50.0], vec![0.0, 100.0], vec![], vec![]]);
        let yearly = yearly_growth(&[(t("2020-12-31"), 100.0), (t("2022-12-31"), 121.0)]);
        assert!(yearly.is_some_and(|v| (v - 10.0).abs() < 0.1) && yearly_growth(&loss).is_none());
    }
}
