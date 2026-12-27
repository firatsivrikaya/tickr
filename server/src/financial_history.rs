//! Every year and quarter of a company's figures there are, for comparing companies.

use crate::companies::{EPS, EQUITY, Fact, Facts, NET_INCOME, PER_SHARE, REVENUE, day_text, tidy};
use std::collections::BTreeMap;
use tickr_base::json::Json;
use tickr_base::object;

/// How a figure is counted.
#[derive(Clone, Copy, PartialEq)]
enum Way {
    /// Earned or spent over a while.
    Over,
    /// The mean of a while, as counts of shares are.
    Mean,
    /// Held on a day.
    Held,
}

/// The names companies have filed each figure under, any of which may cover only some years.
const SOURCES: [(&str, &[&str], &str, Way); 11] = [
    ("grossProfit", &["GrossProfit"], "USD", Way::Over),
    ("operatingIncome", &["OperatingIncomeLoss"], "USD", Way::Over),
    ("netIncome", NET_INCOME, "USD", Way::Over),
    ("eps", EPS, PER_SHARE, Way::Over),
    (
        "dividendPerShare",
        &["CommonStockDividendsPerShareDeclared", "CommonStockDividendsPerShareCashPaid"],
        PER_SHARE,
        Way::Over,
    ),
    (
        "operatingCashFlow",
        &[
            "NetCashProvidedByUsedInOperatingActivities",
            "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
        ],
        "USD",
        Way::Over,
    ),
    ("capex", &["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"], "USD", Way::Over),
    ("research", &["ResearchAndDevelopmentExpense"], "USD", Way::Over),
    (
        "cash",
        &["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"],
        "USD",
        Way::Held,
    ),
    ("equity", EQUITY, "USD", Way::Held),
    (
        "shares",
        &["WeightedAverageNumberOfDilutedSharesOutstanding", "WeightedAverageNumberOfSharesOutstandingBasic"],
        "shares",
        Way::Mean,
    ),
];
/// Alpaca knows splits from 2015 on, so what was filed before can't be put in today's shares.
const SPLITS_FROM: i64 = 16_436;
const OLD_REVENUE: [&str; 2] = ["RevenuesNetOfInterestExpense", "SalesRevenueGoodsNet"];

#[derive(Clone, Copy, Debug, PartialEq)]
struct Point {
    end: i64,
    value: f64,
}

fn point(f: &Fact, value: f64) -> Point {
    Point { end: f.end, value }
}

/// An average can't be taken apart by subtraction: the last quarter is what brings the other three to the year's.
fn last_quarters(facts: &[Fact], known: &[Point]) -> Vec<Point> {
    let last = |year: &Fact| {
        let is_within = |p: &&Point| Some(p.end) > year.start && p.end < year.end;
        let others: Vec<f64> = known.iter().filter(is_within).map(|p| p.value).collect();
        let is_missing = !known.iter().any(|p| (p.end - year.end).abs() < 45);
        let last = 4.0 * year.value - others.iter().sum::<f64>();
        // Far from the year's, it is a split that the year was restated for and its quarters weren't.
        let is_near = (last / year.value - 1.0).abs() < 0.25;
        (is_missing && others.len() == 3 && is_near).then(|| point(year, last))
    };
    facts.iter().filter(|f| f.is_year()).filter_map(last).collect()
}

/// Quarters as filed, and those worked out from figures for the year so far, which is all a cash flow statement has.
fn quarters(facts: &[Fact], way: Way) -> Vec<Point> {
    let filed = facts.iter().filter(|f| f.is_quarter()).map(|f| (f.end, point(f, f.value)));
    let mut out: BTreeMap<i64, Point> = filed.collect();
    if way == Way::Mean {
        let known: Vec<Point> = out.into_values().collect();
        let mut all = [known.clone(), last_quarters(facts, &known)].concat();
        all.sort_by_key(|p| p.end);
        return all;
    }
    for (k, f) in facts.iter().enumerate().filter(|(_, f)| f.start.is_some()) {
        let so_far = facts[..k].iter().filter(|b| b.start == f.start);
        let before = so_far.into_iter().find(|b| (80..=100).contains(&(f.end - b.end)));
        if let Some(before) = before {
            out.entry(f.end).or_insert_with(|| point(f, tidy(f.value - before.value)));
        }
    }
    out.into_values().collect()
}

/// Companies change the name they file a figure under, so what the newest name lacks comes from the others.
fn joined(lists: Vec<Vec<Point>>) -> Vec<Point> {
    let mut lists: Vec<Vec<Point>> = lists.into_iter().filter(|l| !l.is_empty()).collect();
    lists.sort_by_key(|l| std::cmp::Reverse(l.last().map(|p| p.end)));
    let mut all: Vec<Point> = Vec::new();
    for list in lists {
        let is_missing = |p: &Point| !all.iter().any(|had| (had.end - p.end).abs() < 45);
        let missing: Vec<Point> = list.into_iter().filter(is_missing).collect();
        all.extend(missing);
        all.sort_by_key(|p| p.end);
    }
    all
}

/// Some file a count in thousands or millions as if it were whole, which its other counts give away.
fn whole_counts(points: Vec<Point>) -> Vec<Point> {
    let mut values: Vec<f64> = points.iter().map(|p| p.value).collect();
    values.sort_by(f64::total_cmp);
    let Some(usual) = values.get(values.len() / 2).copied() else { return points };
    let is_usual = |v: f64| v / usual > 0.5 && v / usual < 2.0;
    let whole = |p: Point| {
        let scale = [1e3, 1e6].into_iter().find(|k| is_usual(p.value * k)).unwrap_or(1.0);
        Point { value: p.value * scale, ..p }
    };
    points.into_iter().map(whole).collect()
}

fn json(points: &[Point]) -> Json {
    let one = |p: &Point| Json::List(vec![day_text(p.end).into(), p.value.into()]);
    Json::List(points.iter().map(one).collect())
}

/// None for a company without any.
pub fn read(symbol: &str, name: &str, gaap: &Facts) -> Option<Json> {
    let ends = gaap.year_ends(&[REVENUE, NET_INCOME].concat());
    let revenue = [REVENUE, &OLD_REVENUE].concat();
    let figure = |names: &[&str], unit: &str, way: Way| {
        let is_known = |f: &Fact| unit == "USD" || f.filed.is_some_and(|day| day >= SPLITS_FROM);
        let series = |name: &&str| gaap.series(&[name], unit, None).into_iter().filter(is_known).collect();
        let lists: Vec<Vec<Fact>> = names.iter().map(series).collect();
        let is_held = |f: &&Fact| f.start.is_none();
        let years = |l: &Vec<Fact>| {
            let own = l.iter().filter(|f| ends.contains(&f.end));
            own.filter(|f| if way == Way::Held { is_held(f) } else { f.is_year() }).map(|f| point(f, f.value)).collect()
        };
        let quarters = |l: &Vec<Fact>| match way {
            Way::Held => l.iter().filter(is_held).map(|f| point(f, f.value)).collect(),
            way => quarters(l, way),
        };
        let (years, quarters) =
            (joined(lists.iter().map(years).collect()), joined(lists.iter().map(quarters).collect()));
        let (years, quarters) =
            if way == Way::Mean { (whole_counts(years), whole_counts(quarters)) } else { (years, quarters) };
        let has_any = !years.is_empty() || !quarters.is_empty();
        has_any.then(|| object! { "years" => json(&years), "quarters" => json(&quarters) })
    };
    let first = figure(&revenue, "USD", Way::Over).map(|v| ("revenue".to_string(), v));
    let others =
        SOURCES.iter().filter_map(|(id, names, unit, way)| Some(((*id).to_string(), figure(names, unit, *way)?)));
    let figures: Vec<(String, Json)> = first.into_iter().chain(others).collect();
    (!figures.is_empty()).then(|| object! { "symbol" => symbol, "name" => name, "figures" => Json::Object(figures) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tickr_base::date::Date;

    fn day(text: &str) -> i64 {
        Date::parse(text).expect("a day").days()
    }

    fn fact(start: &str, end: &str, value: f64) -> Fact {
        Fact { start: Some(day(start)), end: day(end), value, filed: Some(day(end)), ..Fact::default() }
    }

    fn told(points: &[Point]) -> Vec<(String, f64)> {
        points.iter().map(|p| (day_text(p.end), p.value)).collect()
    }

    #[test]
    fn quarters_are_worked_out_from_the_year_so_far() {
        let ends = [("2023-03-31", 10.0), ("2023-06-30", 25.0), ("2023-09-30", 45.0), ("2023-12-31", 70.0)];
        let facts = ends.map(|(end, v)| fact("2023-01-01", end, v));
        let values: Vec<f64> = quarters(&facts, Way::Over).iter().map(|p| p.value).collect();
        assert_eq!(values, [10.0, 15.0, 20.0, 25.0]);
    }

    #[test]
    fn the_last_quarter_of_an_average_comes_from_the_years() {
        let facts = [
            fact("2023-01-01", "2023-03-31", 100.0),
            fact("2023-04-01", "2023-06-30", 100.0),
            fact("2023-07-01", "2023-09-30", 98.0),
            fact("2023-01-01", "2023-12-31", 98.5),
        ];
        let all = told(&quarters(&facts, Way::Mean));
        assert_eq!((all.len(), all[3].clone()), (4, ("2023-12-31".to_string(), 96.0)));
        let mut restated = facts;
        restated[3].value = 197.0;
        assert_eq!(quarters(&restated, Way::Mean).len(), 3);
    }

    #[test]
    fn a_count_filed_in_millions_is_put_right_and_a_split_left_alone() {
        let counts = [4.33e9, 4334.0, 4.32e6, 4.31e9, 2e8, 4.3e9, 4.3e9];
        let points = counts.iter().map(|v| Point { end: 0, value: *v }).collect();
        let values: Vec<f64> = whole_counts(points).iter().map(|p| p.value).collect();
        assert_eq!(values, [4.33e9, 4.334e9, 4.32e9, 4.31e9, 2e8, 4.3e9, 4.3e9]);
    }

    #[test]
    fn what_was_filed_before_a_split_is_put_in_todays_shares() {
        let year = |y: i64, v: f64, filed: &str| {
            format!(r#"{{"start":"{y}-01-01","end":"{y}-12-31","val":{v},"filed":"{filed}","form":"10-K"}}"#)
        };
        let all = |v: [f64; 3]| {
            [year(2012, v[0], "2013-02-01"), year(2022, v[1], "2023-02-01"), year(2023, v[2], "2024-09-01")].join(",")
        };
        let (revenue, eps) = (all([1.0, 1.0, 1.0]), all([9.0, 10.0, 1.5]));
        let shares = year(2022, 100.0, "2023-02-01");
        let facts = format!(
            r#"{{"facts":{{"us-gaap":{{"Revenues":{{"units":{{"USD":[{revenue}]}}}},
            "EarningsPerShareDiluted":{{"units":{{"USD/shares":[{eps}]}}}},
            "WeightedAverageNumberOfDilutedSharesOutstanding":{{"units":{{"shares":[{shares}]}}}}}}}}}}"#
        );
        let facts = Json::parse(&facts).expect("JSON");
        let splits = [crate::companies::Split { day: day("2024-06-10"), ratio: 10.0 }];
        let company = crate::companies::read_company("NASDAQ:X", &facts, &Json::Null, &splits);
        let figures = company.history.expect("a history");
        let values = |id: &str| -> Vec<f64> {
            let years = figures.get("figures").get(id).get("years");
            years.list().iter().filter_map(|p| p.at(1).number()).collect()
        };
        assert_eq!((values("eps"), values("shares"), values("revenue")), (vec![1.0, 1.5], vec![1000.0], vec![1.0; 3]));
    }

    #[test]
    fn a_figure_goes_on_under_whatever_name_it_was_filed() {
        let at = |years: &[(i64, f64)]| -> Vec<Point> {
            years.iter().map(|(y, value)| Point { end: y * 365, value: *value }).collect()
        };
        let all = joined(vec![at(&[(45, 1.0), (46, 2.0), (47, 99.0)]), at(&[(47, 3.0), (49, 5.0)]), at(&[(48, 4.0)])]);
        assert_eq!(all.iter().map(|p| p.value).collect::<Vec<_>>(), [1.0, 2.0, 3.0, 4.0, 5.0]);
    }
}
