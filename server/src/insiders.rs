//! What the people who run a company buy and sell of it, from the Form 4 each of them files within two days.

use crate::companies::{Companies, Sec, Split};
use crate::file::JsonFile;
use crate::funds::tag;
use crate::web::{Reply, ok, refuse, wrong_method};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tickr_base::date::{DAY, Date, MINUTE, Time, iso_text};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::cache::Cache;
use tickr_feed::time::{apart, now};
use tickr_feed::{lock, together};
use tickr_market::symbol::{Market, market_of, ticker_of};
use tickr_net::server::{Answer, Asked, HttpError};

const LIST_KEPT: Time = 30 * MINUTE;
const MOST_COMPANIES: usize = 50;
/// The SEC allows 10 requests a second in all.
const SPACING: Duration = Duration::from_millis(140);
const LANES: usize = 4;
const WAIT: Duration = Duration::from_millis(1200);
const RETRY: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, PartialEq)]
struct Filing {
    id: String,
    filed: String,
    url: String,
    is_correction: bool,
}

/// What one person bought or sold on the open market in a day, from one filing.
#[derive(Clone, Debug, PartialEq)]
struct Trade {
    date: String,
    filed: String,
    owner: i64,
    name: String,
    role: String,
    is_buy: bool,
    shares: f64,
    /// The average of the day.
    price: f64,
    /// Arranged ahead of time, under SEC's rule 10b5-1.
    is_planned: bool,
    url: String,
}

impl Trade {
    fn read(v: &Json) -> Option<Trade> {
        let word = |key: &str| v.get(key).text().map(str::to_string);
        Some(Trade {
            date: word("date")?,
            filed: word("filed")?,
            owner: v.get("owner").number()? as i64,
            name: word("name")?,
            role: word("role")?,
            is_buy: v.get("isBuy").bool()?,
            shares: v.get("shares").number()?,
            price: v.get("price").number()?,
            is_planned: v.get("isPlanned").bool()?,
            url: word("url")?,
        })
    }

    fn json(&self) -> Json {
        object! {
            "date" => self.date.as_str(), "filed" => self.filed.as_str(), "owner" => self.owner,
            "name" => self.name.as_str(), "role" => self.role.as_str(), "isBuy" => self.is_buy,
            "shares" => self.shares, "price" => self.price, "isPlanned" => self.is_planned, "url" => self.url.as_str(),
        }
    }

    fn worth(&self) -> f64 {
        self.shares * self.price
    }

    fn is_same(&self, other: &Trade) -> bool {
        self.owner == other.owner && self.date == other.date && self.is_buy == other.is_buy
    }
}

fn blocks<'a>(xml: &'a str, name: &str) -> Vec<&'a str> {
    let (open, close) = (format!("<{name}>"), format!("</{name}>"));
    xml.split(&open).skip(1).filter_map(|part| part.split_once(&close).map(|(own, _)| own)).collect()
}

fn value_of(xml: &str, name: &str) -> String {
    blocks(xml, name).first().map_or(String::new(), |own| tag(own, "value"))
}

fn is_true(text: &str) -> bool {
    text == "1" || text == "true"
}

/// Names shouted in capitals are written as names are.
fn named(name: &str) -> String {
    if name != name.to_uppercase() {
        return name.to_string();
    }
    let mut begins = true;
    let written = |c: char| {
        let own = if begins { c.to_uppercase().to_string() } else { c.to_lowercase().to_string() };
        begins = c.is_whitespace() || ".'-".contains(c);
        own
    };
    name.chars().map(written).collect()
}

fn role_of(owner: &str) -> String {
    let title = tag(owner, "officerTitle");
    if is_true(&tag(owner, "isOfficer")) && !title.is_empty() {
        return title;
    }
    if is_true(&tag(owner, "isDirector")) {
        return "Director".to_string();
    }
    if is_true(&tag(owner, "isTenPercentOwner")) {
        return "Owns over 10%".to_string();
    }
    Some(tag(owner, "otherText")).filter(|t| !t.is_empty()).unwrap_or("Insider".to_string())
}

fn is_share(title: &str) -> bool {
    let title = title.to_lowercase();
    let is_note =
        title.split(|c: char| !c.is_alphanumeric() && c != '_').any(|w| w.ends_with("note") || w.ends_with("notes"));
    !title.contains("preferred") && !title.contains("bond") && !is_note
}

/// Buys and sells on the open market only: shares given as pay, withheld for tax or given away say little.
fn read_form_4(xml: &str, company: i64, filing: &Filing) -> Vec<Trade> {
    if tag(xml, "issuerCik").parse() != Ok(company) {
        return Vec::new();
    }
    let owners = blocks(xml, "reportingOwner");
    let first = owners.first().copied().unwrap_or("");
    let others = if owners.len() > 1 { format!(" and {} more", owners.len() - 1) } else { String::new() };
    let mut out: Vec<Trade> = Vec::new();
    for t in blocks(xml, "nonDerivativeTransaction") {
        let is_buy = match tag(t, "transactionCode").as_str() {
            "P" => true,
            "S" => false,
            _ => continue,
        };
        let date: String = value_of(t, "transactionDate").chars().take(10).collect();
        let number = |name: &str| value_of(t, name).parse::<f64>().ok().filter(|v| *v > 0.0);
        let Some((shares, price)) = number("transactionShares").zip(number("transactionPricePerShare")) else {
            continue;
        };
        if date.is_empty() || !is_share(&value_of(t, "securityTitle")) {
            continue;
        }
        if let Some(own) = out.iter_mut().find(|own| own.date == date && own.is_buy == is_buy) {
            own.price = (own.price * own.shares + price * shares) / (own.shares + shares);
            own.shares += shares;
            continue;
        }
        out.push(Trade {
            date,
            filed: filing.filed.clone(),
            owner: tag(first, "rptOwnerCik").parse().unwrap_or(0),
            name: named(&tag(first, "rptOwnerName")) + &others,
            role: role_of(first),
            is_buy,
            shares,
            price,
            is_planned: is_true(&tag(xml, "aff10b5One")),
            url: filing.url.clone(),
        });
    }
    out
}

/// Every trade once, the newest first, in today's shares.
fn trades_of(filings: &[Filing], read: &HashMap<String, Vec<Trade>>, since: &str, splits: &[Split]) -> Vec<Trade> {
    let mut filings: Vec<&Filing> = filings.iter().collect();
    filings.sort_by(|a, b| (&a.filed, &a.id).cmp(&(&b.filed, &b.id)));
    let mut out: Vec<Trade> = Vec::new();
    for filing in filings {
        let own = read.get(&filing.id).into_iter().flatten().filter(|t| t.date.as_str() >= since);
        let own: Vec<Trade> = own.cloned().collect();
        if filing.is_correction {
            out.retain(|t| !own.iter().any(|o| o.is_same(t)));
        }
        out.extend(own);
    }
    for t in &mut out {
        let day = Date::parse(&t.date).map_or(0, Date::days);
        let ratio: f64 = splits.iter().filter(|s| s.day > day).map(|s| s.ratio).product();
        (t.shares, t.price) = (t.shares * ratio, t.price / ratio);
    }
    out.sort_by(|a, b| (&b.date, &b.filed).cmp(&(&a.date, &a.filed)).then(b.worth().total_cmp(&a.worth())));
    out
}

#[derive(Default)]
struct Job {
    read: HashMap<String, Vec<Trade>>,
    is_running: bool,
    failed: Option<Instant>,
}

type Jobs = (Mutex<HashMap<i64, Job>>, Condvar);

pub struct Insiders {
    dir: PathBuf,
    sec: Sec,
    companies: Arc<Companies>,
    lists: Cache<Arc<Vec<Filing>>, HttpError>,
    jobs: Jobs,
    /// When the next request may go out.
    next: Mutex<Instant>,
}

fn day_text(time: Time) -> String {
    iso_text(time)[..10].to_string()
}

impl Insiders {
    pub fn new(data: &Path, contact: Option<&str>, companies: Arc<Companies>) -> Arc<Insiders> {
        Arc::new(Insiders {
            dir: data.join("insiders"),
            sec: Sec::new(contact),
            companies,
            lists: Cache::new(MOST_COMPANIES),
            jobs: Jobs::default(),
            next: Mutex::new(Instant::now()),
        })
    }

    fn wait_turn(&self) {
        let at = {
            let mut next = lock(&self.next);
            let at = (*next).max(Instant::now());
            *next = at + SPACING;
            at
        };
        std::thread::sleep(at.saturating_duration_since(Instant::now()));
    }

    fn list(&self, company: i64) -> Result<Arc<Vec<Filing>>, HttpError> {
        self.lists.get(&company.to_string(), LIST_KEPT, || {
            self.wait_turn();
            let body = self.sec.json(&format!("https://data.sec.gov/submissions/CIK{company:010}.json"))?;
            let body = body.ok_or_else(|| HttpError::new(502, "SEC EDGAR answered 404."))?;
            let all = body.get("filings").get("recent");
            let since = day_text(now() - 365 * DAY);
            let filing = |(i, form): (usize, &Json)| {
                let form = form.text()?;
                let word = |key: &str| all.get(key).at(i).text();
                let (id, filed, document) = (word("accessionNumber")?, word("filingDate")?, word("primaryDocument")?);
                if !matches!(form, "4" | "4/A") || filed < since.as_str() || !document.ends_with(".xml") {
                    return None;
                }
                let folder = id.replace('-', "");
                Some(Filing {
                    id: id.to_string(),
                    filed: filed.to_string(),
                    url: format!("https://www.sec.gov/Archives/edgar/data/{company}/{folder}/{document}"),
                    is_correction: form == "4/A",
                })
            };
            Ok(Arc::new(all.get("form").list().iter().enumerate().filter_map(filing).collect()))
        })
    }

    fn file(&self, company: i64) -> JsonFile {
        JsonFile::new(&self.dir, &format!("{company}.json"))
    }

    fn saved(&self, company: i64) -> Job {
        let saved = self.file(company).read().unwrap_or(Json::Null);
        let own = |(id, all): &(String, Json)| (id.clone(), all.list().iter().filter_map(Trade::read).collect());
        Job { read: saved.entries().iter().map(own).collect(), ..Job::default() }
    }

    fn read_filing(&self, company: i64, f: &Filing) -> Result<Vec<Trade>, HttpError> {
        self.wait_turn();
        // The document listed is SEC's own page of it; the file itself is beside that.
        let parts: Vec<&str> = f.url.split('/').filter(|part| !part.starts_with("xsl")).collect();
        let xml = self.sec.get(&parts.join("/"))?;
        let xml = xml.ok_or_else(|| HttpError::new(502, "SEC EDGAR answered 404."))?;
        Ok(read_form_4(&xml.text(), company, f))
    }

    /// Reads what isn't read yet, the newest first.
    fn read_all(&self, company: i64, filings: &[Filing], wanted: VecDeque<Filing>) {
        let wanted = Mutex::new(wanted);
        let has_failed = Mutex::new(false);
        let lane = || {
            loop {
                let Some(f) = lock(&wanted).pop_front() else { break };
                match self.read_filing(company, &f) {
                    Ok(own) => {
                        if let Some(job) = lock(&self.jobs.0).get_mut(&company) {
                            job.read.insert(f.id, own);
                        }
                    }
                    Err(_) => {
                        lock(&wanted).clear();
                        *lock(&has_failed) = true;
                    }
                }
            }
        };
        together(vec![lane; LANES]);
        let listed: HashSet<&str> = filings.iter().map(|f| f.id.as_str()).collect();
        let mut jobs = lock(&self.jobs.0);
        if let Some(job) = jobs.get_mut(&company) {
            job.is_running = false;
            job.failed = lock(&has_failed).then(Instant::now);
            job.read.retain(|id, _| listed.contains(id.as_str()));
            let own = |(id, all): (&String, &Vec<Trade>)| {
                (id.clone(), Json::from(all.iter().map(Trade::json).collect::<Vec<Json>>()))
            };
            self.file(company).write(&Json::Object(job.read.iter().map(own).collect()));
        }
        self.jobs.1.notify_all();
    }

    /// What is known by now: a company's first year takes a while to read.
    fn find(self: &Arc<Insiders>, symbol: &str) -> Result<Option<Json>, HttpError> {
        let Some(company) = self.companies.id(&ticker_of(symbol))? else {
            return Ok(None);
        };
        let filings = self.list(company)?;
        let splits = self.companies.splits_of(symbol);
        let is_failed = |job: &Job| job.failed.is_some_and(|at| at.elapsed() < RETRY);
        let unread = |job: &Job| -> VecDeque<Filing> {
            filings.iter().filter(|f| !job.read.contains_key(&f.id)).cloned().collect()
        };
        let mut jobs = lock(&self.jobs.0);
        if !jobs.contains_key(&company) {
            if jobs.len() >= MOST_COMPANIES {
                jobs.retain(|_, job| job.is_running);
            }
            jobs.insert(company, self.saved(company));
        }
        if let Some(job) = jobs.get_mut(&company) {
            let wanted = unread(job);
            if !wanted.is_empty() && !job.is_running && !is_failed(job) {
                job.is_running = true;
                let (own, filings) = (self.clone(), filings.clone());
                apart(move || own.read_all(company, &filings, wanted));
            }
        }
        let is_running = |jobs: &mut HashMap<i64, Job>| jobs.get(&company).is_some_and(|job| job.is_running);
        let waited = self.jobs.1.wait_timeout_while(jobs, WAIT, is_running);
        let jobs = waited.unwrap_or_else(std::sync::PoisonError::into_inner).0;
        let Some(job) = jobs.get(&company) else { return Ok(None) };
        let since = day_text(now() - 365 * DAY);
        let left = unread(job).len();
        let trades: Vec<Json> = trades_of(&filings, &job.read, &since, &splits).iter().map(Trade::json).collect();
        let failed = left > 0 && is_failed(job);
        Ok(Some(object! { "trades" => trades, "since" => since, "left" => left as f64, "failed" => failed }))
    }

    pub fn answer(self: &Arc<Insiders>, asked: &Asked) -> Reply {
        if asked.method != "GET" {
            return wrong_method();
        }
        let symbol = asked.query.get("symbol").unwrap_or("");
        if market_of(symbol) != Market::Us {
            return refuse(400, "Insider trades are for US stocks.");
        }
        self.find(symbol)?.map_or_else(|| Ok(Answer::empty(204)), ok)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(code: &str, shares: f64, price: f64, date: &str, title: &str) -> String {
        format!(
            "<nonDerivativeTransaction><securityTitle><value>{title}</value></securityTitle><transactionDate>\n\
             <value>{date}</value></transactionDate><transactionCode>{code}</transactionCode><transactionShares>\
             <value>{shares}</value></transactionShares><transactionPricePerShare><value>{price}</value>\
             <footnoteId id=\"F1\"/></transactionPricePerShare></nonDerivativeTransaction>"
        )
    }

    fn form(rows: &str, owner: i64, planned: &str) -> String {
        format!(
            "<issuerCik>0000000007</issuerCik><reportingOwner><rptOwnerCik>{owner}</rptOwnerCik>\
             <rptOwnerName>O&apos;NEIL JANE</rptOwnerName><isDirector>1</isDirector><isOfficer>1</isOfficer>\
             <officerTitle>EVP &amp; CFO</officerTitle></reportingOwner><aff10b5One>{planned}</aff10b5One>{rows}"
        )
    }

    fn filing(id: &str, filed: &str, is_correction: bool) -> Filing {
        Filing { id: id.into(), filed: filed.into(), url: format!("https://sec/{id}"), is_correction }
    }

    #[test]
    fn a_days_trades_are_added_up_without_pay_taxes_and_other_companies() {
        let of = |code, shares, price| row(code, shares, price, "2026-12-14", "Common Stock");
        let preferred = row("S", 1.0, 100.0, "2026-12-14", "Series A Preferred Stock");
        let rows = [of("S", 100.0, 10.0), of("S", 300.0, 12.0), of("F", 50.0, 11.0), of("P", 5.0, 9.0), preferred];
        let xml = form(&rows.concat(), 1, "1");
        let found = read_form_4(&xml, 7, &filing("a", "2026-12-16", false));
        let told: Vec<_> = found.iter().map(|t| (t.is_buy, t.shares, t.price)).collect();
        assert_eq!(told, [(false, 400.0, 11.5), (true, 5.0, 9.0)]);
        assert_eq!((found[0].name.as_str(), found[0].role.as_str()), ("O'Neil Jane", "EVP & CFO"));
        assert!(found[0].is_planned);
        assert!(read_form_4(&xml, 8, &filing("a", "2026-12-16", false)).is_empty());
        assert_eq!(Trade::read(&found[0].json()).as_ref(), Some(&found[0]));
    }

    #[test]
    fn a_correction_takes_the_place_of_what_it_corrects_in_todays_shares() {
        let filings =
            [filing("b", "2026-01-20", true), filing("a", "2026-01-10", false), filing("c", "2026-01-12", false)];
        let one = |k: usize, shares: f64, price: f64, date: &str, owner: i64| {
            let xml = form(&row("S", shares, price, date, "Common Stock"), owner, "0");
            (filings[k].id.clone(), read_form_4(&xml, 7, &filings[k]))
        };
        let read = HashMap::from([
            one(0, 120.0, 10.0, "2026-01-08", 1),
            one(1, 100.0, 10.0, "2026-01-08", 1),
            one(2, 30.0, 40.0, "2026-01-09", 2),
        ]);
        let splits = [Split { day: Date::parse("2026-06-01").map_or(0, Date::days), ratio: 4.0 }];
        let found = trades_of(&filings, &read, "2026-01-01", &splits);
        let told: Vec<_> = found.iter().map(|t| (t.owner, t.shares, t.price)).collect();
        assert_eq!(told, [(2, 120.0, 10.0), (1, 480.0, 2.5)]);
        assert_eq!(trades_of(&filings[1..], &read, "2026-01-09", &[]).len(), 1);
    }
}
