//! Three well-known scores of a company's books.

use crate::companies::{Fact, Facts, NET_INCOME, REVENUE, trailing};
use tickr_base::date::Date;
use tickr_base::json::Json;
use tickr_base::object;

const ASSETS: &[&str] = &["Assets"];
const CURRENT_ASSETS: &[&str] = &["AssetsCurrent"];
const CURRENT_LIABILITIES: &[&str] = &["LiabilitiesCurrent"];
const ALL_EQUITY: &[&str] =
    &["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest", "StockholdersEquity"];
const RETAINED: &[&str] = &["RetainedEarningsAccumulatedDeficit"];
const OPERATING_INCOME: &[&str] = &["OperatingIncomeLoss"];
const OPERATING_CASH: &[&str] = &["NetCashProvidedByUsedInOperatingActivities"];
const COST: &[&str] = &["CostOfRevenue", "CostOfGoodsAndServicesSold"];
const RECEIVABLES: &[&str] =
    &["AccountsReceivableNetCurrent", "ReceivablesNetCurrent", "AccountsNotesAndLoansReceivableNetCurrent"];
const PLANT: &[&str] = &[
    "PropertyPlantAndEquipmentNet",
    "PropertyPlantAndEquipmentAndFinanceLeaseRightOfUseAssetAfterAccumulatedDepreciationAndAmortization",
];
const DEPRECIATION: &[&str] = &[
    "DepreciationDepletionAndAmortization",
    "DepreciationAmortizationAndAccretionNet",
    "DepreciationAndAmortization",
    "Depreciation",
];
const SELLING: &[&str] = &["SellingAndMarketingExpense", "MarketingExpense"];
const OVERHEAD: &[&str] = &["SellingGeneralAndAdministrativeExpense"];
const ADMIN: &[&str] = &["GeneralAndAdministrativeExpense"];
const DEBT: &[&str] = &["LongTermDebtNoncurrent", "LongTermDebt", "LongTermDebtAndCapitalLeaseObligations"];
const SHARES: &[&str] =
    &["WeightedAverageNumberOfSharesOutstandingBasic", "WeightedAverageNumberOfDilutedSharesOutstanding"];

/// A figure this year and the year before.
type Pair = [Option<f64>; 2];

fn both(a: Pair, b: Pair, f: impl Fn(f64, f64) -> f64) -> Pair {
    [0, 1].map(|k| a[k].zip(b[k]).map(|(a, b)| f(a, b)).filter(|v| v.is_finite()))
}

fn over(a: Pair, b: Pair) -> Pair {
    both(a, b, |a, b| a / b)
}

fn either(a: Pair, b: Pair) -> Pair {
    if a.iter().all(Option::is_some) { a } else { b }
}

/// This year's figure against last year's.
fn growth([now, before]: Pair) -> Option<f64> {
    now.zip(before).map(|(now, before)| now / before).filter(|v| v.is_finite())
}

/// The figures on these dates, all under one name, as companies rename things between years and the names differ in what
/// they count.
fn figures(gaap: &Facts, names: &[&str], ends: &[i64], unit: &str, fits: fn(&Fact) -> bool) -> Option<Vec<f64>> {
    names.iter().find_map(|name| {
        let all = gaap.series(&[name], unit, None);
        let on = |end: &i64| all.iter().rfind(|f| fits(f) && f.end == *end).map(|f| f.value);
        ends.iter().map(on).collect()
    })
}

fn held(gaap: &Facts, names: &[&str], ends: &[i64]) -> Option<Vec<f64>> {
    figures(gaap, names, ends, "USD", |f| f.start.is_none())
}

pub fn scores(gaap: &Facts, sic: i64) -> Json {
    // Banks and insurers keep books these weren't made for.
    if (6000..6800).contains(&sic) {
        return Json::Null;
    }
    let z = altman(gaap);
    let ends = gaap.year_ends(NET_INCOME);
    let [.., last, year] = ends[..] else {
        return object! { "year" => Json::Null, "z" => z, "f" => Json::Null, "m" => Json::Null };
    };
    let years = [year, last];
    let pair = |found: Option<Vec<f64>>| found.map_or([None; 2], |v| [Some(v[0]), Some(v[1])]);
    let during = |names: &[&str]| pair(figures(gaap, names, &years, "USD", Fact::is_year));
    let at = |names: &[&str]| pair(held(gaap, names, &years));

    let (revenue, income, cash) = (during(REVENUE), during(NET_INCOME), during(OPERATING_CASH));
    let gross = either(during(&["GrossProfit"]), both(revenue, during(COST), |r, c| r - c));
    let assets = at(ASSETS);
    let first = ends.len().checked_sub(3).map(|k| ends[k]);
    let opening = first.map_or([None; 2], |first| pair(held(gaap, ASSETS, &[last, first])));
    let (current, due, debt) = (at(CURRENT_ASSETS), at(CURRENT_LIABILITIES), at(DEBT));
    let shares = pair(figures(gaap, SHARES, &years, "shares", Fact::is_year));

    let returns = over(income, opening);
    let margin = over(gross, revenue);
    let rose = |now: f64, before: f64| now > before;
    let test = |name: &str, [now, before]: Pair, passes: fn(f64, f64) -> bool| {
        object! { "name" => name, "pass" => now.zip(before).map(|(now, before)| passes(now, before)) }
    };
    let f = vec![
        test("Profitable", [income[0], Some(0.0)], rose),
        test("Cash flow from operations is positive", [cash[0], Some(0.0)], rose),
        test("Return on assets rose", returns, rose),
        test("Cash flow is above net income", [over(cash, opening)[0], returns[0]], rose),
        test("Long-term debt fell against assets", over(debt, assets), |now, before| {
            now < before || (now == 0.0 && before == 0.0)
        }),
        test("Current ratio rose", over(current, due), rose),
        test("No new shares on balance", shares, |now, before| now <= before),
        test("Gross margin rose", margin, rose),
        test("Sales rose against assets", over(revenue, opening), rose),
    ];

    let plant = at(PLANT);
    let admin = during(ADMIN);
    let overhead = either(during(OVERHEAD), either(both(during(SELLING), admin, |a, b| a + b), admin));
    let owed = both(due, either(debt, [Some(0.0); 2]), |c, d| c + d);
    let hard = both(current, plant, |c, p| c + p);
    let worn = both(during(DEPRECIATION), plant, |d, p| d / (p + d));
    let accruals = income[0].zip(cash[0]).zip(assets[0]).map(|((n, c), a)| (n - c) / a);
    // Beneish (1999): receivables, gross margin, asset quality, sales growth, depreciation, overhead, accruals, debt.
    let parts = [
        (0.92, growth(over(at(RECEIVABLES), revenue))),
        (0.528, growth([margin[1], margin[0]])),
        (0.404, growth(both(hard, assets, |h, a| 1.0 - h / a))),
        (0.892, growth(revenue)),
        (0.115, growth([worn[1], worn[0]])),
        (-0.172, growth(over(overhead, revenue))),
        (4.679, accruals.filter(|v| v.is_finite())),
        (-0.327, growth(over(owed, assets))),
    ];
    let m = parts.iter().try_fold(-4.84, |sum, (weight, part)| Some(sum + weight * (*part)?));
    object! { "year" => Date::from_days(year).to_string(), "z" => z, "f" => f, "m" => m }
}

/// Altman (1968), but for its fourth term, 0.6 × market value over liabilities, which moves with the price.
fn altman(gaap: &Facts) -> Option<Json> {
    let end = gaap.series(ASSETS, "USD", None).iter().rfind(|f| f.start.is_none())?.end;
    let at = |names: &[&str]| held(gaap, names, &[end]).map(|v| v[0]);
    let assets = at(ASSETS).filter(|v| *v != 0.0)?;
    let liabilities = at(&["Liabilities"]).or_else(|| Some(assets - at(ALL_EQUITY)?)).filter(|v| *v != 0.0)?;
    let (current, due, retained) = (at(CURRENT_ASSETS)?, at(CURRENT_LIABILITIES)?, at(RETAINED)?);
    let operating = trailing(&gaap.series(OPERATING_INCOME, "USD", None))?;
    let sales = trailing(&gaap.series(REVENUE, "USD", None))?;
    let rest = (1.2 * (current - due) + 1.4 * retained + 3.3 * operating + sales) / assets;
    Some(object! { "rest" => rest, "liabilities" => liabilities })
}
