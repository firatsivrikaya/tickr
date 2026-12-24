//! The CFTC's Commitments of Traders reports, one column of one contract at a time.

use crate::daily::{DayBars, ask_json};
use crate::web::refuse;
use crate::wire::read_time;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Time};
use tickr_feed::cache::Cache;
use tickr_net::server::HttpError;
use tickr_net::url::escape;

const BASE: &str = "https://publicreporting.cftc.gov";
const MOST_ROWS: usize = 50_000;
const WAIT: Duration = Duration::from_secs(30);
/// Positions are as of a Tuesday and published the Friday after at 3:30 pm New York time, so a daily bar shows a report
/// from its publication day on, never before it was public.
const RELEASE: Time = 3 * DAY;

/// What a ticker's short names stand for in the reports' own column titles, and which reports have them: the Legacy one
/// (1), the Disaggregated one (2) and the Financial one (3).
#[rustfmt::skip]
const POSITIONS: [(&str, &str, &str); 12] = [
    ("OI", "Open_Interest", "123"), ("NCP", "NonComm", "1"), ("CP", "Comm", "1"), ("TRP", "Tot_Rept", "123"),
    ("NRP", "NonRept", "123"), ("PMR", "Prod_Merc", "2"), ("SP", "Swap", "2"), ("MMP", "M_Money", "2"),
    ("ORP", "Other_Rept", "23"), ("DP", "Dealer", "3"), ("AMP", "Asset_Mgr", "3"), ("LMP", "Lev_Money", "3"),
];
#[rustfmt::skip]
const TRADERS: [(&str, &str, &str); 10] = [
    ("TNC", "NonComm", "1"), ("TC", "Comm", "1"), ("TTR", "Tot_Rept", "123"), ("TPM", "Prod_Merc", "2"),
    ("TS", "Swap", "2"), ("TMM", "M_Money", "2"), ("TOR", "Other_Rept", "23"), ("TD", "Dealer", "3"),
    ("TAM", "Asset_Mgr", "3"), ("TLM", "Lev_Money", "3"),
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Column {
    pub dataset: &'static str,
    pub code: String,
    pub title: String,
}

fn title_of(report: char, metric: &str, direction: Option<&str>, kind: &str) -> Option<String> {
    let way = match direction {
        None => None,
        Some("L") => Some("Long"),
        Some("S") => Some("Short"),
        Some(_) => Some("Spread"),
    };
    if let Some(rest) = metric.strip_prefix("CON_") {
        // The Legacy report counts the largest traders "4 or less", as the others do, though some name it LT.
        let (share, count) = rest.split_once("_LE_").or_else(|| rest.split_once("_LT_"))?;
        let share = match share {
            "GROSS" => "Gross",
            "NET" => "Net",
            _ => return None,
        };
        let way = way.filter(|w| *w != "Spread" && matches!(count, "4" | "8"))?;
        return Some(format!("Conc_{share}_LE_{count}_TDR_{way}_{kind}"));
    }
    match (metric, way) {
        ("OI", None) => return Some(format!("Open_Interest_{kind}")),
        ("TT", None) => return Some(format!("Traders_Tot_{kind}")),
        _ => {}
    }
    let find = |table: &[(&str, &'static str, &str)]| {
        let row = table.iter().find(|(name, ..)| *name == metric)?;
        row.2.contains(report).then_some(row.1)
    };
    let way = way.filter(|_| metric != "OI")?;
    find(&POSITIONS)
        .map(|name| format!("{name}_Positions_{way}_{kind}"))
        .or_else(|| find(&TRADERS).map(|name| format!("Traders_{name}_{way}_{kind}")))
}

/// Which column a ticker such as `COT3_13874A_F_LMP_L` names.
pub fn column(ticker: &str) -> Option<Column> {
    let (report, rest) = ticker.split_once('_')?;
    let (code, rest) = rest.split_once('_')?;
    let (options, mut metric) = rest.split_once('_')?;
    let (report, futures, combined) = match report {
        "COT" => ('1', "6dca-aqww", "jun7-fc8e"),
        "COT2" => ('2', "72hh-3qpy", "kh3c-gbw2"),
        "COT3" => ('3', "gpe5-46if", "yw9f-hn96"),
        _ => return None,
    };
    let is_code = code.len() == 6 && code.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit());
    if !is_code || !matches!(options, "F" | "FO") {
        return None;
    }
    let mut kind = "All";
    for (end, name) in [("_OLD", "Old"), ("_OTHER", "Other")] {
        if let Some(rest) = metric.strip_suffix(end) {
            (metric, kind) = (rest, name);
        }
    }
    // The Financial report has no Old and Other crop years, which only commodities have.
    if report == '3' && kind != "All" {
        return None;
    }
    let mut direction = None;
    for way in ["L", "S", "SPREAD"] {
        if let Some(rest) = metric.strip_suffix(way).and_then(|rest| rest.strip_suffix('_')) {
            (metric, direction) = (rest, Some(way));
            break;
        }
    }
    let title = title_of(report, metric, direction, kind)?.to_lowercase();
    Some(Column { dataset: if options == "F" { futures } else { combined }, code: code.to_string(), title })
}

/// The CFTC's titles spell two of their columns "Postions" and "Spead", and some "Swap__".
fn plain_title(title: &str) -> String {
    let mut title = title.to_lowercase().replace("postions", "positions").replace("spead", "spread");
    while title.contains("__") {
        title = title.replace("__", "_");
    }
    title
}

type Fields = Arc<HashMap<String, String>>;

pub struct Cot {
    fields: Cache<Fields, HttpError>,
}

impl Default for Cot {
    fn default() -> Cot {
        Cot { fields: Cache::new(6) }
    }
}

impl Cot {
    /// Columns are found by their titles, which follow one pattern, rather than by their fields' names, which don't.
    fn fields(&self, dataset: &str) -> Result<Fields, HttpError> {
        self.fields.get(dataset, Time::MAX / 4, || {
            let view = ask_json("CFTC", &format!("{BASE}/api/views/{dataset}.json"), WAIT)?;
            let field = |c: &tickr_base::json::Json| {
                Some((plain_title(c.get("name").text()?), c.get("fieldName").text()?.to_string()))
            };
            Ok(Arc::new(view.get("columns").list().iter().filter_map(field).collect()))
        })
    }

    pub fn bars(&self, ticker: &str) -> DayBars {
        let Some(Column { dataset, code, title }) = column(ticker) else {
            return refuse(404, "Unknown COT series");
        };
        let fields = self.fields(dataset)?;
        let Some(field) = fields.get(&title) else {
            return refuse(404, format!("The CFTC report has no {title} column"));
        };
        let day = "report_date_as_yyyy_mm_dd";
        let query = [
            ("$select", format!("{day},{field}")),
            ("$where", format!("cftc_contract_market_code='{code}'")),
            ("$order", day.to_string()),
            ("$limit", MOST_ROWS.to_string()),
        ];
        let query: Vec<String> = query.iter().map(|(k, v)| format!("{}={}", escape(k), escape(v))).collect();
        let rows = ask_json("CFTC", &format!("{BASE}/resource/{dataset}.json?{}", query.join("&")), WAIT)?;
        let mut out: Vec<Bar> = Vec::new();
        for row in rows.list() {
            let time = row.get(day).text().and_then(|d| read_time(d.get(..10)?)).map(|t| t + RELEASE);
            let (Some(time), v) = (time, tickr_feed::figure(row.get(field))) else {
                continue;
            };
            if v.is_finite() && out.last().is_none_or(|b| time > b.time) {
                out.push(Bar { time, open: v, high: v, low: v, close: v, volume: 0.0, bought: f64::NAN });
            }
        }
        if out.is_empty() { refuse(404, format!("The CFTC has no {title} for code {code}")) } else { Ok(out) }
    }
}
