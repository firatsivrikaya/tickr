//! Tells when a company in a list reports earnings or is in the news.

use crate::actor::Actor;
use crate::alerts::check_json;
use crate::file::JsonFile;
use crate::web::{Reply, ok, refuse, wrong_method};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::date::{DAY, HOUR, Time, weekday};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_base::session::{from_new_york, new_york_day};
use tickr_base::zone::{Zone, format_time, parse_date};
use tickr_feed::time::{every, now};
use tickr_feed::{Following, lock};
use tickr_market::symbol::{Market, market_of, news_ticker, ticker_of};
use tickr_net::server::{Asked, HttpError};
use tickr_shared::alerts::AlertEvent;
use tickr_shared::news_alert::{EVERYTHING, HOLDINGS, NewsAlert, has_word};

const EVERY: Duration = Duration::from_secs(60);
const MINUTE: Time = 60_000;
const PAGE: usize = 100;
const MOST_PAGES: usize = 10;
/// Filings and stories can turn up a while after the time they carry, so each look goes back over the last one.
const FILING_OVERLAP: Time = 10 * MINUTE;
const NEWS_OVERLAP: Time = HOUR;
const NEWS_CATCH_UP: Time = 3 * HOUR;
const LATE: Time = 30 * MINUTE;
const MOST_TOLD: usize = 2000;
/// A story on more companies than this is a roundup.
const MOST_COMPANIES: usize = 8;

#[derive(Clone, Debug, PartialEq)]
pub struct Story {
    pub id: i64,
    pub time: Time,
    pub symbols: Vec<String>,
    pub headline: String,
    pub summary: String,
    pub source: String,
    pub url: String,
}

/// Where it finds things out.
pub trait Desk: Send + 'static {
    fn lists(&self) -> Vec<(String, Vec<String>)>;
    fn holdings(&self) -> Vec<String>;
    /// The newest 8-K reports of every company, as SEC's Atom feed, a page of a hundred at a time.
    fn filings(&self, start: usize) -> Result<String, HttpError>;
    fn company(&self, symbol: &str) -> Result<Option<i64>, HttpError>;
    fn news(&self, tickers: &[String], since: Time) -> Result<Vec<Story>, HttpError>;
    fn price(&self, symbol: &str) -> Option<f64>;
    fn tell(&self, event: AlertEvent);
}

#[derive(Clone, Debug, PartialEq)]
struct Filing {
    id: String,
    company: i64,
    time: Time,
    url: String,
    is_earnings: bool,
}

fn between<'a>(text: &'a str, from: &str, to: &str) -> Option<&'a str> {
    let rest = &text[text.find(from)? + from.len()..];
    Some(&rest[..rest.find(to)?])
}

fn read_filings(atom: &str) -> Vec<Filing> {
    let filing = |entry: &str| {
        let entry = &entry[..entry.find("</entry>")?];
        let company = entry[..entry.find(") (Filer)")?].rsplit('(').next()?.parse().ok()?;
        let form = between(&entry[entry.find("<category")?..], "term=\"", "\"")?;
        (form == "8-K").then_some(Filing {
            id: between(entry, "accession-number=", "<")?.to_string(),
            company,
            time: parse_date(between(entry, "<updated>", "<")?)?,
            url: between(entry, "href=\"", "\"").filter(|u| u.starts_with("https://www.sec.gov/"))?.to_string(),
            is_earnings: entry.contains("Item 2.02:"),
        })
    };
    atom.split("<entry>").skip(1).filter_map(filing).collect()
}

/// EDGAR takes filings from 6 am to 10 pm in New York on weekdays, and shows the last of them a little later.
fn is_filing_time(t: Time) -> bool {
    let day = new_york_day(t);
    let at = t - from_new_york(day * DAY);
    !matches!(weekday(day), 0 | 6) && (6 * HOUR..22 * HOUR + 15 * MINUTE).contains(&at)
}

#[derive(Clone, Debug, PartialEq)]
struct Seen {
    from: Time,
    filings: Time,
    news: Time,
    told: Vec<String>,
}

impl Seen {
    fn fresh(now: Time) -> Seen {
        Seen { from: now, filings: now, news: now, told: Vec::new() }
    }

    fn read(v: &Json) -> Option<Seen> {
        let time = |key: &str| v.get(key).number().map(|t| t as Time);
        let told = v.get("told").list().iter().filter_map(|id| id.text().map(str::to_string)).collect();
        Some(Seen { from: time("from")?, filings: time("filings")?, news: time("news")?, told })
    }

    fn json(&self) -> Json {
        let told: Vec<Json> = self.told.iter().map(|id| id.as_str().into()).collect();
        object! { "from" => self.from, "filings" => self.filings, "news" => self.news, "told" => told }
    }

    fn is_new(&mut self, id: String) -> bool {
        let is_new = !self.told.contains(&id);
        if is_new {
            self.told.push(id);
        }
        is_new
    }
}

struct Watch {
    desk: Box<dyn Desk>,
    rule: Option<NewsAlert>,
    seen: Seen,
    checked: Option<Time>,
    has_looked: bool,
    file: JsonFile,
    seen_file: JsonFile,
}

fn tickers_of(symbols: &[&String]) -> String {
    let mut out: Vec<String> = Vec::new();
    for ticker in symbols.iter().map(|s| ticker_of(s).into_owned()) {
        if !out.contains(&ticker) {
            out.push(ticker);
        }
    }
    out.join(", ")
}

impl Watch {
    fn open(data: &Path, desk: Box<dyn Desk>, now: Time) -> Watch {
        let (file, seen_file) = (JsonFile::new(data, "news-alert.json"), JsonFile::new(data, "news-alert-seen.json"));
        let saved = file.read().filter(|saved| !saved.is_null());
        let rule = saved.as_ref().and_then(NewsAlert::read);
        if saved.is_some() && rule.is_none() {
            eprintln!("[alerts] news-alert.json holds an invalid rule; {}", file.keep_copy("invalid"));
        }
        let seen = seen_file.read().as_ref().and_then(Seen::read).unwrap_or_else(|| Seen::fresh(now));
        Watch { desk, rule, seen, checked: None, has_looked: false, file, seen_file }
    }

    fn symbols(&self, list: &str) -> Vec<String> {
        let lists = self.desk.lists();
        let from: Vec<String> = match list {
            HOLDINGS => self.desk.holdings(),
            EVERYTHING => lists.into_iter().flat_map(|l| l.1).chain(self.desk.holdings()).collect(),
            id => lists.into_iter().find(|l| l.0 == id).map(|l| l.1).unwrap_or_default(),
        };
        let mut out: Vec<String> = Vec::new();
        for symbol in from {
            if !out.contains(&symbol) {
                out.push(symbol);
            }
        }
        out
    }

    fn look(&mut self, now: Time) {
        let Some(rule) = self.rule.clone().filter(|r| r.active) else { return };
        let symbols = self.symbols(&rule.list);
        let mut is_whole = true;
        // The first look after a start also covers what was filed while the server was off.
        if rule.earnings && (!self.has_looked || is_filing_time(now)) {
            let done = self.look_at_filings(&symbols, now).is_ok();
            self.has_looked |= done;
            is_whole &= done;
        }
        if rule.news {
            is_whole &= self.look_at_news(&rule, &symbols, now).is_ok();
        }
        if is_whole {
            self.checked = Some(now);
        }
        let spare = self.seen.told.len().saturating_sub(MOST_TOLD);
        self.seen.told.drain(..spare);
        self.seen_file.write(&self.seen.json());
    }

    fn look_at_filings(&mut self, symbols: &[String], now: Time) -> Result<(), HttpError> {
        let stocks: Vec<&String> = symbols.iter().filter(|s| market_of(s) == Market::Us).collect();
        if stocks.is_empty() {
            return Ok(());
        }
        let until = self.seen.filings - FILING_OVERLAP;
        let mut found: Vec<Filing> = Vec::new();
        for page in 0..MOST_PAGES {
            let filings = read_filings(&self.desk.filings(page * PAGE)?);
            let is_last = filings.last().is_none_or(|f| f.time < until);
            found.extend(filings);
            if is_last {
                break;
            }
        }
        let newest = found.iter().map(|f| f.time).max();
        found.retain(|f| f.is_earnings && f.time > self.seen.from);
        found.sort_by_key(|f| f.time);
        let mut companies: HashMap<i64, Vec<&String>> = HashMap::new();
        for symbol in stocks.into_iter().filter(|_| !found.is_empty()) {
            if let Some(id) = self.desk.company(symbol)? {
                companies.entry(id).or_default().push(symbol);
            }
        }
        for f in found {
            let Some(own) = companies.get(&f.company).filter(|_| self.seen.is_new(f.id)) else { continue };
            let when = if now - f.time > LATE {
                let zone = Zone::named("America/New_York");
                format!(", filed {} in New York", format_time(f.time, "MMM d, h:mm a", &zone))
            } else {
                String::new()
            };
            let text = format!("{} reported earnings{when}", tickers_of(own));
            self.tell(own[0], text, format!("Results filed with the SEC: {}", f.url), now);
        }
        self.seen.filings = newest.unwrap_or(0).max(self.seen.filings);
        Ok(())
    }

    fn look_at_news(&mut self, rule: &NewsAlert, symbols: &[String], now: Time) -> Result<(), HttpError> {
        let mut tickers: Vec<String> = Vec::new();
        let mut by_ticker: HashMap<String, Vec<&String>> = HashMap::new();
        for symbol in symbols {
            let Some(ticker) = news_ticker(symbol) else { continue };
            if !by_ticker.contains_key(&ticker) {
                tickers.push(ticker.clone());
            }
            by_ticker.entry(ticker).or_default().push(symbol);
        }
        if tickers.is_empty() {
            return Ok(());
        }
        let since = self.seen.from.max(self.seen.news - NEWS_OVERLAP).max(now - NEWS_CATCH_UP);
        let mut stories = self.desk.news(&tickers, since)?;
        stories.sort_by_key(|s| s.time);
        let words = rule.words();
        for s in stories {
            let own: Vec<&String> = s.symbols.iter().filter_map(|t| by_ticker.get(t)).flatten().copied().collect();
            let is_wanted = !own.is_empty()
                && s.time > self.seen.from
                && s.symbols.len() <= MOST_COMPANIES
                && (words.is_empty() || has_word(&format!("{} {}", s.headline, s.summary), &words));
            if is_wanted && self.seen.is_new(format!("n{}", s.id)) {
                let link = [s.source, s.url].into_iter().filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" · ");
                self.tell(own[0], format!("{}: {}", tickers_of(&own), s.headline), link, now);
            }
        }
        self.seen.news = now;
        Ok(())
    }

    fn tell(&self, symbol: &str, text: String, message: String, now: Time) {
        let price = self.desk.price(symbol).unwrap_or(0.0);
        let (alert, symbol) = ("news".to_string(), symbol.to_string());
        self.desk.tell(AlertEvent { alert, symbol, text, price, time: now, message: Some(message) });
    }

    fn set_rule(&mut self, rule: Option<NewsAlert>, now: Time) {
        let is_on = |r: &Option<NewsAlert>| r.as_ref().is_some_and(|r| r.active);
        if is_on(&rule) && !is_on(&self.rule) {
            self.seen = Seen::fresh(now);
            self.seen_file.write(&self.seen.json());
        }
        self.file.write(&rule.as_ref().map(NewsAlert::json).into());
        self.rule = rule;
    }
}

/// What it is asked while it looks has to wait for the sources, so the rule and its check are also kept apart.
#[derive(Default)]
struct Known {
    rule: Option<NewsAlert>,
    checked: Option<Time>,
}

pub struct NewsAlerts {
    watch: Actor<Watch>,
    known: Arc<Mutex<Known>>,
    /// Behind a lock only so that it can be shared between threads.
    _looks: Mutex<Following>,
}

impl NewsAlerts {
    pub fn start(data: &Path, desk: Box<dyn Desk>) -> NewsAlerts {
        let watch = Watch::open(data, desk, now());
        let known = Arc::new(Mutex::new(Known { rule: watch.rule.clone(), checked: None }));
        let watch = Actor::start("news", move |_| watch);
        let (to, kept) = (watch.clone(), known.clone());
        let look = move || {
            let kept = kept.clone();
            to.tell(move |w| {
                w.look(now());
                lock(&kept).checked = w.checked;
            });
        };
        look();
        NewsAlerts { watch, known, _looks: Mutex::new(every(EVERY, look)) }
    }

    pub fn checks(&self) -> Vec<Json> {
        let known = lock(&self.known);
        let rule = known.rule.as_ref().filter(|r| r.active);
        rule.map(|r| check_json("news", "news", &r.name, known.checked)).into_iter().collect()
    }

    pub fn answer(&self, asked: &mut Asked) -> Reply {
        let set = |rule: Option<NewsAlert>| {
            let json: Json = rule.as_ref().map(NewsAlert::json).into();
            lock(&self.known).rule.clone_from(&rule);
            let known = self.known.clone();
            self.watch.tell(move |w| {
                w.set_rule(rule, now());
                w.look(now());
                lock(&known).checked = w.checked;
            });
            ok(json)
        };
        match asked.method.as_str() {
            "GET" => ok(lock(&self.known).rule.as_ref().map(NewsAlert::json)),
            "PUT" => match NewsAlert::read(&asked.json(4096)?) {
                Some(rule) => set(Some(rule)),
                None => refuse(400, "Invalid earnings and news alert"),
            },
            "DELETE" => set(None),
            _ => wrong_method(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[derive(Default)]
    struct Made {
        filings: Vec<String>,
        stories: Vec<Story>,
        asked: Vec<usize>,
        tickers: Vec<String>,
        is_down: bool,
        told: Vec<(String, String, String)>,
    }

    #[derive(Clone, Default)]
    struct Fake(Arc<Mutex<Made>>);

    impl Desk for Fake {
        fn lists(&self) -> Vec<(String, Vec<String>)> {
            let list = |all: &[&str]| all.iter().map(|s| (*s).to_string()).collect();
            vec![
                ("a".to_string(), list(&["NASDAQ:NVDA", "BINANCE:BTCUSDT"])),
                ("b".to_string(), list(&["NASDAQ:GOOG", "NASDAQ:GOOGL", "INDEX:SPX"])),
            ]
        }

        fn holdings(&self) -> Vec<String> {
            vec!["NYSE:KO".to_string()]
        }

        fn filings(&self, start: usize) -> Result<String, HttpError> {
            let mut own = lock(&self.0);
            own.asked.push(start);
            if own.is_down {
                return refuse(502, "down");
            }
            Ok(own.filings.get(start / PAGE).cloned().unwrap_or_default())
        }

        fn company(&self, symbol: &str) -> Result<Option<i64>, HttpError> {
            Ok(match symbol {
                "NASDAQ:NVDA" => Some(1_045_810),
                "NASDAQ:GOOG" | "NASDAQ:GOOGL" => Some(1_652_044),
                _ => None,
            })
        }

        fn news(&self, tickers: &[String], _since: Time) -> Result<Vec<Story>, HttpError> {
            let mut own = lock(&self.0);
            own.tickers = tickers.to_vec();
            Ok(own.stories.clone())
        }

        fn price(&self, _symbol: &str) -> Option<f64> {
            Some(100.0)
        }

        fn tell(&self, event: AlertEvent) {
            lock(&self.0).told.push((event.symbol, event.text, event.message.unwrap_or_default()));
        }
    }

    fn entry(company: i64, at: Time, item: &str, form: &str) -> String {
        format!(
            "<entry>\n<title>{form} - SOME (OLD) CO ({company:010}) (Filer)</title>\n<link rel=\"alternate\" \
             href=\"https://www.sec.gov/Archives/{company}-index.htm\"/>\n<summary type=\"html\">\n \
             &lt;b&gt;Filed:&lt;/b&gt;\n&lt;br&gt;Item {item}: Something\n</summary>\n<updated>{}</updated>\n<category \
             scheme=\"https://www.sec.gov/\" label=\"form type\" term=\"{form}\"/>\n\
             <id>urn:tag:sec.gov,2008:accession-number={company}-{at}</id>\n</entry>",
            tickr_base::date::iso_text(at)
        )
    }

    fn story(id: i64, time: Time, symbols: &str, headline: &str) -> Story {
        Story {
            id,
            time,
            symbols: symbols.split(',').map(str::to_string).collect(),
            headline: headline.to_string(),
            summary: String::new(),
            source: "Wire".to_string(),
            url: format!("https://news.example/{id}"),
        }
    }

    fn at(text: &str) -> Time {
        parse_date(text).expect("a moment")
    }

    fn start() -> Time {
        at("2026-12-23T21:00:00Z")
    }

    fn rule() -> NewsAlert {
        NewsAlert {
            list: String::new(),
            name: "All".to_string(),
            earnings: true,
            news: true,
            words: None,
            active: true,
            created: 1.0,
        }
    }

    struct Setup {
        fake: Fake,
        watch: Watch,
        folder: PathBuf,
    }

    impl Setup {
        fn new(name: &str, rule: NewsAlert) -> Setup {
            let folder = std::env::temp_dir().join(format!("tickr-news-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&folder).expect("a folder");
            let fake = Fake::default();
            let mut watch = Watch::open(&folder, Box::new(fake.clone()), start());
            watch.set_rule(Some(rule), start());
            Setup { fake, watch, folder }
        }

        fn look(&mut self, minutes: i64) -> Vec<String> {
            self.watch.look(start() + minutes * MINUTE);
            std::mem::take(&mut lock(&self.fake.0).told).into_iter().map(|t| t.1).collect()
        }
    }

    impl Drop for Setup {
        fn drop(&mut self) {
            crate::file::flush();
            let _ = std::fs::remove_dir_all(&self.folder);
        }
    }

    #[test]
    fn a_report_is_told_once_naming_every_share_class() {
        let mut s = Setup::new("report", rule());
        assert!(s.look(1).is_empty());
        let soon = start() + 90_000;
        lock(&s.fake.0).filings = vec![
            entry(1_652_044, soon, "2.02", "8-K")
                + &entry(1_045_810, soon, "8.01", "8-K")
                + &entry(1_045_810, soon, "2.02", "8-K/A")
                + &entry(77, soon, "2.02", "8-K")
                + &entry(1_045_810, start() - MINUTE, "2.02", "8-K"),
        ];
        s.watch.look(start() + 2 * MINUTE);
        let link = "Results filed with the SEC: https://www.sec.gov/Archives/1652044-index.htm";
        let told = ("NASDAQ:GOOG".to_string(), "GOOG, GOOGL reported earnings".to_string(), link.to_string());
        assert_eq!(std::mem::take(&mut lock(&s.fake.0).told), [told]);
        assert!(s.look(3).is_empty());
    }

    #[test]
    fn what_was_filed_while_it_was_off_is_told_with_its_time() {
        let s = Setup::new("late", rule());
        crate::file::flush();
        lock(&s.fake.0).filings = vec![entry(1_045_810, start() + 5 * MINUTE, "2.02", "8-K")];
        let mut later = Watch::open(&s.folder, Box::new(s.fake.clone()), start() + 14 * HOUR);
        later.look(start() + 14 * HOUR);
        assert_eq!(lock(&s.fake.0).told[0].1, "NVDA reported earnings, filed Dec 23, 4:05 PM in New York");
    }

    #[test]
    fn it_reads_on_until_it_meets_what_it_has_seen() {
        let mut s = Setup::new("pages", rule());
        s.look(1);
        lock(&s.fake.0).asked.clear();
        let page = |company, time| entry(company, time, "2.02", "8-K");
        let soon = start() + 2 * MINUTE;
        lock(&s.fake.0).filings =
            vec![page(5, soon), page(6, soon), page(1_045_810, soon), page(7, start() - HOUR), page(8, start())];
        assert_eq!(s.look(3), ["NVDA reported earnings"]);
        assert_eq!(lock(&s.fake.0).asked, [0, 100, 200, 300]);
    }

    #[test]
    fn the_sec_is_asked_only_while_it_takes_filings() {
        let open = ["2026-12-23T11:01:00Z", "2026-12-23T10:59:00Z", "2026-12-24T03:20:00Z", "2026-12-26T15:00:00Z"];
        assert_eq!(open.map(|t| is_filing_time(at(t))), [true, false, false, false]);
        let mut s = Setup::new("hours", rule());
        s.look(3 * 24 * 60);
        s.look(3 * 24 * 60 + 1);
        assert_eq!(lock(&s.fake.0).asked.len(), 1);
    }

    #[test]
    fn a_story_is_told_once_whichever_of_its_symbols_are_watched() {
        let mut s = Setup::new("story", rule());
        lock(&s.fake.0).stories = vec![
            story(2, start() + 40_000, "NVDA,GOOG", "Two sign a deal"),
            story(1, start() + 30_000, "BTCUSD", "Bitcoin rises"),
            story(3, start() - MINUTE, "NVDA", "From before"),
            story(4, start() + 40_000, "NVDA,A,B,C,D,E,F,G,H", "Stocks to watch"),
            story(5, start() + 40_000, "AAPL", "Not watched"),
        ];
        assert_eq!(s.look(1), ["BTCUSDT: Bitcoin rises", "NVDA, GOOG: Two sign a deal"]);
        assert!(s.look(2).is_empty());
        assert_eq!(lock(&s.fake.0).tickers, ["NVDA", "BTCUSD", "GOOG", "GOOGL", "KO"]);
    }

    #[test]
    fn it_keeps_to_its_words_and_its_list() {
        let words = Some("buyback, C++".to_string());
        let mut s = Setup::new("words", NewsAlert { earnings: false, words, ..rule() });
        lock(&s.fake.0).stories = vec![
            story(1, start() + 1, "NVDA", "A Buyback, at last"),
            story(2, start() + 1, "NVDA", "Buybacks elsewhere"),
            story(3, start() + 1, "GOOG", "Now in C++"),
        ];
        assert_eq!(s.look(1), ["NVDA: A Buyback, at last", "GOOG: Now in C++"]);
        let list = NewsAlert { list: "b".to_string(), earnings: false, ..rule() };
        s.watch.set_rule(Some(list), start() + MINUTE);
        s.look(2);
        assert_eq!(lock(&s.fake.0).tickers, ["GOOG", "GOOGL"]);
    }

    #[test]
    fn one_source_goes_on_when_the_other_fails() {
        let mut s = Setup::new("down", rule());
        lock(&s.fake.0).is_down = true;
        lock(&s.fake.0).stories = vec![story(1, start() + 1, "NVDA", "Still told")];
        assert_eq!((s.look(1), s.watch.checked), (vec!["NVDA: Still told".to_string()], None));
        lock(&s.fake.0).is_down = false;
        lock(&s.fake.0).filings = vec![entry(1_045_810, start() + 1, "2.02", "8-K")];
        assert_eq!(s.look(2), ["NVDA reported earnings"]);
        assert_eq!(s.watch.checked, Some(start() + 2 * MINUTE));
    }

    #[test]
    fn it_starts_afresh_when_it_is_switched_on_again() {
        let mut s = Setup::new("again", NewsAlert { active: false, ..rule() });
        lock(&s.fake.0).stories = vec![story(1, start() + 29 * MINUTE, "NVDA", "While it was off")];
        assert!(s.look(30).is_empty() && lock(&s.fake.0).tickers.is_empty());
        s.watch.set_rule(Some(rule()), start() + 30 * MINUTE);
        assert!(s.look(31).is_empty());
    }
}
