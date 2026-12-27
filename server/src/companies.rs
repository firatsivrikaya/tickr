//! What US companies file with the SEC.

use crate::financial_history;
use crate::scores::scores;
use crate::web::{Reply, from_network, ok, refuse, wrong_method};
use crate::wire::read_time;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard};
use tickr_base::date::{DAY, Date, HOUR, Time};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_base::session::new_york_time;
use tickr_feed::cache::Cache;
use tickr_feed::time::now;
use tickr_feed::{lock, together};
use tickr_market::symbol::{Market, Symbol, market_of};
use tickr_net::client::{Request, Response};
use tickr_net::server::{Answer, Asked, HttpError};
use tickr_study::def::Fundamentals as Filed;

/// A figure as filed. Its days are counted from 1970.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Fact {
    /// None for what is counted on a day rather than over a while.
    pub start: Option<i64>,
    pub end: i64,
    pub value: f64,
    pub filed: Option<i64>,
    pub is_quarterly_report: bool,
    pub accession: String,
}

impl Fact {
    pub fn read(v: &Json) -> Option<Fact> {
        let day = |key| v.get(key).text().and_then(Date::parse).map(Date::days);
        Some(Fact {
            start: day("start"),
            end: day("end")?,
            value: v.get("val").number().filter(|n| n.is_finite())?,
            filed: day("filed"),
            is_quarterly_report: v.get("form").text().is_some_and(|f| f.starts_with("10-Q")),
            accession: v.get("accn").text().unwrap_or("").to_string(),
        })
    }

    fn days(&self) -> i64 {
        self.start.map_or(0, |start| self.end - start)
    }

    pub fn is_year(&self) -> bool {
        (350..=380).contains(&self.days())
    }

    pub fn is_quarter(&self) -> bool {
        (80..=100).contains(&self.days())
    }
}

/// So many shares made of one, from a day on.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Split {
    pub day: i64,
    pub ratio: f64,
}

pub type SplitsOf = Box<dyn Fn(&str) -> Vec<Split> + Send + Sync>;

/// Figures by what they count, then by their unit.
#[derive(Default)]
pub struct Facts(HashMap<String, Vec<(String, Vec<Fact>)>>);

/// As JavaScript's `toPrecision(12)`, which hides what adding and taking away leaves behind.
pub fn tidy(v: f64) -> f64 {
    format!("{v:.11e}").parse().unwrap_or(v)
}

impl Facts {
    pub fn read(v: &Json) -> Facts {
        let units = |v: &Json| {
            let unit =
                |(name, list): &(String, Json)| (name.clone(), list.list().iter().filter_map(Fact::read).collect());
            v.get("units").entries().iter().map(unit).collect()
        };
        Facts(v.entries().iter().map(|(name, v)| (name.clone(), units(v))).collect())
    }

    /// Filings count in the shares of their day, prices in today's.
    fn put_in_todays_shares(&mut self, splits: &[Split]) {
        let units = self.0.values_mut().flatten();
        for (unit, list) in units.filter(|(unit, _)| unit == "shares" || unit == PER_SHARE) {
            for f in list {
                let later = splits.iter().filter(|s| f.filed.is_none_or(|filed| s.day > filed));
                let ratio: f64 = later.map(|s| s.ratio).product();
                if ratio != 1.0 {
                    f.value = tidy(if unit == PER_SHARE { f.value / ratio } else { f.value * ratio });
                }
            }
        }
    }

    fn all(&self, name: &str) -> impl Iterator<Item = &Fact> {
        self.0.get(name).into_iter().flatten().flat_map(|(_, list)| list)
    }

    fn of(&self, name: &str, unit: &str) -> &[Fact] {
        let units = self.0.get(name).into_iter().flatten();
        units.into_iter().find(|(own, _)| own == unit).map_or(&[], |(_, list)| list)
    }

    /// Whichever of `names` has the most recent figure, the earlier name on a tie: companies change what they file under
    /// over the years. Each period comes once, as last filed, since later filings restate earlier ones. With `by`, only
    /// what had been filed by that day.
    pub fn series(&self, names: &[&str], unit: &str, by: Option<i64>) -> Vec<Fact> {
        let mut best: Vec<Fact> = Vec::new();
        for name in names {
            let mut last: BTreeMap<(i64, Option<i64>), &Fact> = BTreeMap::new();
            for f in
                self.of(name, unit).iter().filter(|f| by.is_none_or(|day| f.filed.is_none_or(|filed| filed <= day)))
            {
                let own = last.entry((f.end, f.start)).or_insert(f);
                if f.filed >= own.filed {
                    *own = f;
                }
            }
            let end = last.keys().next_back().map(|(end, _)| *end);
            if end.is_some() && (best.is_empty() || end > best.last().map(|f| f.end)) {
                best = last.into_values().cloned().collect();
            }
        }
        best
    }

    /// The days fiscal years ended on. Some companies also give the twelve months to each quarter's end in their
    /// quarterly reports, which are as long as a year and aren't one.
    pub fn year_ends(&self, names: &[&str]) -> Vec<i64> {
        let years = names.iter().flat_map(|name| self.all(name)).filter(|f| f.is_year() && !f.is_quarterly_report);
        years.map(|f| f.end).collect::<BTreeSet<i64>>().into_iter().collect()
    }

    fn on_a_day(&self, names: &[&str], by: Option<i64>) -> Option<Fact> {
        self.series(names, "USD", by).into_iter().rfind(|f| f.start.is_none())
    }
}

/// The last twelve months: the last year, with this year's part so far in place of the same part of that one.
pub fn trailing(list: &[Fact]) -> Option<f64> {
    let year = list.iter().rfind(|f| f.is_year())?;
    // Figures for the year to date start the day after the fiscal year ends. A lone quarter ending then doesn't.
    let begins_after = |f: &Fact| f.start.is_some_and(|start| (1..8).contains(&(start - year.end)));
    let Some(so_far) = list.iter().rfind(|f| !f.is_year() && f.end > year.end && begins_after(f)) else {
        return Some(year.value);
    };
    let is_same_part = |f: &&Fact| (f.days() - so_far.days()).abs() < 8 && (f.end - (so_far.end - 365)).abs() < 8;
    let before = list.iter().find(is_same_part);
    Some(before.map_or(year.value, |before| tidy(year.value + so_far.value - before.value)))
}

/// Each quarter's figure by its last day. The fourth is what nine months leave of the year.
fn quarters(list: &[Fact]) -> BTreeMap<i64, f64> {
    let mut out: BTreeMap<i64, f64> = list.iter().filter(|f| f.is_quarter()).map(|f| (f.end, f.value)).collect();
    for year in list.iter().filter(|f| f.is_year()) {
        let nine = list.iter().find(|f| f.start == year.start && (255..=285).contains(&f.days()));
        if let Some(nine) = nine {
            out.entry(year.end).or_insert_with(|| tidy(year.value - nine.value));
        }
    }
    out
}

pub const REVENUE: &[&str] = &[
    "RevenueFromContractWithCustomerExcludingAssessedTax",
    "Revenues",
    "SalesRevenueNet",
    "RevenueFromContractWithCustomerIncludingAssessedTax",
];
pub const NET_INCOME: &[&str] = &["NetIncomeLoss", "ProfitLoss", "NetIncomeLossAvailableToCommonStockholdersBasic"];
pub const EPS: &[&str] = &["EarningsPerShareDiluted", "EarningsPerShareBasic"];
pub const EQUITY: &[&str] =
    &["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"];
pub const PER_SHARE: &str = "USD/shares";

/// The cover page's count, its share classes added up when each is reported for the same date. Where a company reports
/// them only by class, the SEC leaves them out there, so the balance sheet's count stands in, or else the latest
/// quarter's diluted average.
fn shares(gaap: &Facts, cover: &Facts, by: Option<i64>) -> Option<f64> {
    let counts = cover.of("EntityCommonStockSharesOutstanding", "shares").iter();
    let counts: Vec<&Fact> = counts.filter(|f| by.is_none_or(|day| f.filed.is_none_or(|filed| filed <= day))).collect();
    let last = counts.iter().rev().max_by_key(|f| (f.end, f.filed));
    if let Some(last) = last {
        let same = counts.iter().filter(|f| f.end == last.end && f.accession == last.accession);
        return Some(same.map(|f| f.value).sum());
    }
    let sheet = gaap.series(&["CommonStockSharesOutstanding"], "shares", by);
    let average = gaap.series(&["WeightedAverageNumberOfDilutedSharesOutstanding"], "shares", by);
    let sheet = sheet.iter().rfind(|f| f.start.is_none());
    sheet.or_else(|| average.iter().rfind(|f| f.is_quarter())).map(|f| f.value)
}

/// What was known of a company once it had filed on a day.
#[derive(Clone, Debug, PartialEq)]
pub struct Known {
    pub filed: i64,
    figures: [Option<f64>; 5],
}

pub fn day_text(day: i64) -> String {
    Date::from_days(day).to_string()
}

impl Known {
    fn json(&self) -> Json {
        let [revenue, net_income, eps, shares, equity] = self.figures;
        object! {
            "filed" => day_text(self.filed), "revenue" => revenue, "netIncome" => net_income, "eps" => eps,
            "shares" => shares, "equity" => equity,
        }
    }

    /// As an indicator sees it, from that day's evening on.
    pub fn point(&self) -> Filed {
        let [revenue, net_income, eps, shares, equity] = self.figures.map(|v| v.unwrap_or(f64::NAN));
        let time = new_york_time(&day_text(self.filed), "20:00").unwrap_or(self.filed * DAY);
        Filed { time, revenue, net_income, eps, shares, equity }
    }
}

fn known(gaap: &Facts, cover: &Facts, filed: &BTreeSet<i64>) -> Vec<Known> {
    let mut out: Vec<Known> = Vec::new();
    for day in filed {
        let by = Some(*day);
        let figures = [
            trailing(&gaap.series(REVENUE, "USD", by)),
            trailing(&gaap.series(NET_INCOME, "USD", by)),
            trailing(&gaap.series(EPS, PER_SHARE, by)),
            shares(gaap, cover, by),
            gaap.on_a_day(EQUITY, by).map(|f| f.value),
        ];
        if out.last().is_none_or(|k| k.figures != figures) {
            out.push(Known { filed: *day, figures });
        }
    }
    out
}

/// Results a company gave out, and the quarter they were of.
#[derive(Clone, Debug, PartialEq)]
struct Release {
    time: Time,
    quarter: Option<i64>,
    /// A later release has the quarter's results: Tesla files its delivery counts weeks before them.
    is_early: bool,
}

/// What is known of a company.
pub struct Company {
    pub json: Json,
    pub known: Vec<Known>,
    summary: Json,
    releases: Vec<(Time, Json)>,
    pub history: Option<Json>,
}

/// Three figures for each quarter or year.
struct Periods([BTreeMap<i64, f64>; 3]);

impl Periods {
    fn json(&self, end: i64) -> Json {
        let [revenue, income, eps] = [0, 1, 2].map(|k| self.0[k].get(&end).copied());
        object! { "end" => day_text(end), "revenue" => revenue, "netIncome" => income, "eps" => eps }
    }
}

const RESULTS_WITHIN: i64 = 75;

fn releases(filings: &Json, ends: &BTreeSet<i64>) -> Vec<Release> {
    let recent = filings.get("recent");
    let mut out = Vec::new();
    for (i, form) in recent.get("form").list().iter().enumerate() {
        let items = recent.get("items").at(i).text().unwrap_or("");
        // Item 2.02 is a company's results.
        if form.text() != Some("8-K") || !items.split(',').any(|item| item == "2.02") {
            continue;
        }
        let Some(time) = recent.get("acceptanceDateTime").at(i).text().and_then(read_time) else {
            continue;
        };
        let fits = |end: &&i64| (2 * DAY..=RESULTS_WITHIN * DAY).contains(&(time - **end * DAY));
        out.push(Release { time, quarter: ends.iter().rev().find(fits).copied(), is_early: false });
    }
    out.sort_by_key(|r| r.time);
    for i in 1..out.len() {
        if out[i].quarter.is_some() && out[i - 1].quarter == out[i].quarter {
            out[i - 1].is_early = true;
        }
    }
    out
}

const FORMS: [&str; 10] = ["10-K", "10-Q", "8-K", "20-F", "6-K", "40-F", "DEF 14A", "S-1", "10-K/A", "10-Q/A"];
const MOST_FILINGS: usize = 12;

fn filings(cik: i64, filings: &Json) -> Vec<Json> {
    let recent = filings.get("recent");
    let part = |name: &str, i: usize| recent.get(name).at(i).text().unwrap_or("").to_string();
    let filing = |(i, form): (usize, &Json)| {
        let form = form.text().filter(|f| FORMS.contains(f))?;
        let accession = part("accessionNumber", i).replace('-', "");
        let document = part("primaryDocument", i);
        let url = format!("https://www.sec.gov/Archives/edgar/data/{cik}/{accession}/{document}");
        Some(object! { "form" => form, "date" => part("filingDate", i), "url" => url })
    };
    recent.get("form").list().iter().enumerate().filter_map(filing).take(MOST_FILINGS).collect()
}

/// Works out everything from what the SEC gives: a company's figures and its list of filings.
pub fn read_company(symbol: &str, facts: &Json, company: &Json, splits: &[Split]) -> Company {
    let facts = facts.get("facts");
    let (mut gaap, mut cover) = (Facts::read(facts.get("us-gaap")), Facts::read(facts.get("dei")));
    gaap.put_in_todays_shares(splits);
    cover.put_in_todays_shares(splits);
    let of = |names: &[&str], unit| gaap.series(names, unit, None);
    let (revenue, income, eps) = (of(REVENUE, "USD"), of(NET_INCOME, "USD"), of(EPS, PER_SHARE));
    let year = |names: &[&str]| trailing(&of(names, "USD"));
    let on_a_day = |names: &[&str]| gaap.on_a_day(names, None);
    let value = |names: &[&str]| on_a_day(names).map(|f| f.value);
    let assets = on_a_day(&["Assets"]);

    let filed = [REVENUE, NET_INCOME, EPS].concat();
    let filed: BTreeSet<i64> = filed.iter().flat_map(|name| gaap.all(name)).filter_map(|f| f.filed).collect();
    let known = known(&gaap, &cover, &filed);

    let by_quarter = Periods([quarters(&revenue), quarters(&income), quarters(&eps)]);
    let annual = |list: &[Fact]| list.iter().filter(|f| f.is_year()).map(|f| (f.end, f.value)).collect();
    let by_year = Periods([annual(&revenue), annual(&income), annual(&eps)]);
    let ends = |k: usize, j: usize| -> BTreeSet<i64> {
        by_quarter.0[k].keys().chain(by_quarter.0[j].keys()).copied().collect()
    };
    let last = |ends: Vec<i64>, most: usize| ends[ends.len().saturating_sub(most)..].to_vec();
    let quarter_ends = last(ends(0, 1).into_iter().collect(), 8);
    let is_reported = |end: &i64| by_year.0[0].contains_key(end) || by_year.0[1].contains_key(end);
    let year_ends = gaap.year_ends(&[REVENUE, NET_INCOME].concat()).into_iter().filter(is_reported).collect();
    let year_ends = last(year_ends, 5);

    let release = |r: Release| {
        let quarter = r.quarter.filter(|_| !r.is_early).map(|end| by_quarter.json(end));
        let mut out = object! { "t" => r.time, "quarter" => quarter };
        if r.is_early {
            out.set("early", true);
        }
        (r.time, out)
    };
    let releases: Vec<(Time, Json)> = releases(company.get("filings"), &ends(0, 2)).into_iter().map(release).collect();
    let dividend =
        trailing(&of(&["CommonStockDividendsPerShareDeclared", "CommonStockDividendsPerShareCashPaid"], PER_SHARE));
    let (eps, shares) = (trailing(&eps), shares(&gaap, &cover, None));
    let cik = tickr_feed::figure(company.get("cik")) as i64;
    let sic = company.get("sic").text().and_then(|s| s.parse().ok()).unwrap_or(0);
    let said = |key: &str| company.get(key).text().unwrap_or("").to_string();
    let json = object! {
        "symbol" => symbol,
        "cik" => cik,
        "name" => company.get("name").text().unwrap_or(symbol),
        "industry" => said("sicDescription"),
        "category" => said("category"),
        "fiscalYearEnd" => said("fiscalYearEnd"),
        "ttm" => object! {
            "revenue" => trailing(&revenue),
            "grossProfit" => year(&["GrossProfit"]),
            "operatingIncome" => year(&["OperatingIncomeLoss"]),
            "netIncome" => trailing(&income),
            "eps" => eps,
            "dividendPerShare" => dividend,
            "operatingCashFlow" => year(&["NetCashProvidedByUsedInOperatingActivities"]),
            "capex" => year(&["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"]),
        },
        "shares" => shares,
        "balance" => object! {
            "asOf" => assets.as_ref().map(|f| day_text(f.end)),
            "assets" => assets.as_ref().map(|f| f.value),
            "liabilities" => value(&["Liabilities"]),
            "equity" => value(EQUITY),
            "cash" => value(&[
                "CashAndCashEquivalentsAtCarryingValue",
                "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
            ]),
            "debt" => value(&["LongTermDebt", "LongTermDebtNoncurrent"]),
        },
        "quarters" => quarter_ends.iter().map(|end| by_quarter.json(*end)).collect::<Vec<Json>>(),
        "years" => year_ends.iter().map(|end| by_year.json(*end)).collect::<Vec<Json>>(),
        "filings" => filings(cik, company.get("filings")),
        "scores" => scores(&gaap, sic),
        "known" => known.iter().map(Known::json).collect::<Vec<Json>>(),
        "earnings" => releases.iter().map(|(_, r)| r.clone()).collect::<Vec<Json>>(),
    };
    let summary = object! { "shares" => shares, "eps" => eps, "dividendPerShare" => dividend };
    let name = company.get("name").text().unwrap_or(symbol);
    let history = financial_history::read(symbol, name, &gaap);
    Company { json, known, summary, releases, history }
}

const KEPT: Time = 12 * HOUR;
const MOST_KEPT: usize = 200;
const MOST_AT_ONCE: usize = 100;
/// The SEC takes ten requests a second, and each company needs two.
const SIDE_BY_SIDE: usize = 4;
const RECENT: Time = 100 * DAY;

/// The SEC asks every client to name itself and say how to reach whoever runs it.
pub struct Sec {
    agent: String,
    has_contact: bool,
}

impl Sec {
    pub fn new(contact: Option<&str>) -> Sec {
        let contact = contact.map(|c| c.strip_prefix("mailto:").unwrap_or(c)).filter(|c| !c.is_empty());
        let agent = format!("tickr/1.0 (self-hosted charting app; {})", contact.unwrap_or("contact not set"));
        Sec { agent, has_contact: contact.is_some() }
    }

    /// None for what it doesn't have.
    pub fn get(&self, url: &str) -> Result<Option<Response>, HttpError> {
        let response = Request::get(url).with("User-Agent", &self.agent).send().map_err(from_network)?;
        match response.status {
            404 => Ok(None),
            _ if response.is_ok() => Ok(Some(response)),
            403 if !self.has_contact => refuse(
                502,
                "The SEC asks for a contact address: set TICKR_SEC_CONTACT to your email and start tickr again.",
            ),
            status => refuse(502, format!("SEC EDGAR answered {status}.")),
        }
    }

    pub fn json(&self, url: &str) -> Result<Option<Json>, HttpError> {
        Ok(self.get(url)?.and_then(|r| r.json()))
    }
}

#[derive(Default)]
struct Listed {
    ids: HashMap<String, i64>,
    names: Vec<(String, String)>,
}

type Ids = Arc<Listed>;

pub struct Companies {
    sec: Sec,
    splits: SplitsOf,
    ids: Cache<Ids, HttpError>,
    all: Cache<Option<Arc<Company>>, HttpError>,
}

impl Companies {
    pub fn new(contact: Option<&str>, splits: SplitsOf) -> Arc<Companies> {
        Arc::new(Companies { sec: Sec::new(contact), splits, ids: Cache::new(1), all: Cache::new(MOST_KEPT) })
    }

    /// Every company's newest 8-K reports, newest first, as an Atom feed.
    pub fn newest_reports(&self, start: usize) -> Result<String, HttpError> {
        let url = format!(
            "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&owner=include&start={start}&count=100\
             &output=atom"
        );
        let found = self.sec.get(&url)?.ok_or_else(|| HttpError::new(502, "SEC EDGAR has no list of new filings."))?;
        Ok(found.text().to_string())
    }

    fn listed(&self) -> Result<Ids, HttpError> {
        self.ids.get("", 2 * KEPT, || {
            let rows = self.sec.json("https://www.sec.gov/files/company_tickers.json")?;
            let rows = rows.ok_or_else(|| HttpError::new(502, "SEC EDGAR has no ticker list right now."))?;
            let mut all = Listed::default();
            for (_, r) in rows.entries() {
                let word = |key: &str| r.get(key).text().unwrap_or("");
                if let Some(id) = r.get("cik_str").number() {
                    let ticker = word("ticker").to_uppercase().replace('-', ".");
                    all.names.push((ticker.clone(), word("title").to_string()));
                    all.ids.insert(ticker, id as i64);
                }
            }
            Ok(Arc::new(all))
        })
    }

    pub fn splits_of(&self, symbol: &str) -> Vec<Split> {
        (self.splits)(symbol)
    }

    pub fn id(&self, ticker: &str) -> Result<Option<i64>, HttpError> {
        Ok(self.listed()?.ids.get(&ticker.to_uppercase().replace('-', ".")).copied())
    }

    /// Every company with a ticker, by that, the main one of each company first.
    pub fn legal_names(&self) -> Result<Vec<(String, String)>, HttpError> {
        Ok(self.listed()?.names.clone())
    }

    /// None for a symbol no company files under.
    pub fn get(&self, symbol: &str) -> Result<Option<Arc<Company>>, HttpError> {
        self.all.get(symbol, KEPT, || {
            let Some(id) = self.id(&Symbol::read(symbol).ticker)? else {
                return Ok(None);
            };
            let urls = [
                format!("https://data.sec.gov/submissions/CIK{id:010}.json"),
                format!("https://data.sec.gov/api/xbrl/companyfacts/CIK{id:010}.json"),
            ];
            let mut answers = together(urls.iter().map(|url| || self.sec.json(url)).collect()).into_iter();
            let mut next = || answers.next().unwrap_or(Ok(None));
            let (company, facts) = (next()?, next()?);
            let Some(company) = company else {
                return Ok(None);
            };
            Ok(Some(Arc::new(read_company(symbol, &facts.unwrap_or_default(), &company, &(self.splits)(symbol)))))
        })
    }

    /// When a company filed and what was known then. Empty for anything but a stock.
    pub fn filings(&self, symbol: &str) -> Result<Vec<Filed>, HttpError> {
        if market_of(symbol) != Market::Us {
            return Ok(Vec::new());
        }
        Ok(self.get(symbol)?.map_or_else(Vec::new, |c| c.known.iter().map(Known::point).collect()))
    }

    /// Something of each company. Those that can't be had are left out.
    fn each(&self, symbols: &[String], read: impl Fn(&Company) -> Option<Json> + Sync) -> Json {
        let next = AtomicUsize::new(0);
        let out: Mutex<Vec<(usize, Json)>> = Mutex::default();
        let work = || {
            loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(symbol) = symbols.get(i) else {
                    return;
                };
                let company = self.get(symbol).ok().flatten();
                if let Some(found) = company.and_then(|c| read(&c)) {
                    lock(&out).push((i, found));
                }
            }
        };
        together(vec![work; SIDE_BY_SIDE]);
        let mut out: MutexGuard<Vec<(usize, Json)>> = lock(&out);
        out.sort_by_key(|(i, _)| *i);
        Json::Object(out.drain(..).map(|(i, found)| (symbols[i].clone(), found)).collect())
    }

    pub fn answer(&self, asked: &mut Asked) -> Reply {
        if asked.method != "GET" {
            return wrong_method();
        }
        let is_known = |c: &Company| !c.known.is_empty();
        let is_history = asked.path == "/api/fundamentals/history";
        if asked.path == "/api/fundamentals" || is_history {
            let symbol = asked.query.get("symbol").unwrap_or("");
            if market_of(symbol) != Market::Us {
                return refuse(400, "Fundamentals are for US stocks.");
            }
            if is_history {
                let company = self.get(symbol)?;
                let history = company.as_ref().and_then(|c| c.history.as_ref());
                return Ok(history.map_or_else(|| Answer::empty(204), Answer::ok));
            }
            let company = self.get(symbol)?.filter(|c| is_known(c));
            return Ok(company.map_or_else(|| Answer::empty(204), |c| Answer::ok(&c.json)));
        }
        let mut symbols: Vec<String> = Vec::new();
        for symbol in asked.query.get("symbols").unwrap_or("").split(',') {
            if market_of(symbol) == Market::Us && !symbols.iter().any(|s| s == symbol) {
                symbols.push(symbol.to_string());
            }
        }
        if symbols.len() > MOST_AT_ONCE {
            return refuse(400, format!("At most {MOST_AT_ONCE} symbols."));
        }
        let since = now() - RECENT;
        match asked.path.as_str() {
            "/api/fundamentals/summary" => ok(self.each(&symbols, |c| is_known(c).then(|| c.summary.clone()))),
            "/api/fundamentals/earnings" => ok(self.each(&symbols, |c| {
                let recent = c.releases.iter().filter(|(t, _)| *t >= since);
                Some(recent.map(|(_, r)| r.clone()).collect::<Vec<Json>>().into())
            })),
            _ => refuse(404, "Not found"),
        }
    }
}
