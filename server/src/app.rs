//! Everything the server does, put together.

use crate::alerts::{Alerts, Setup, shown_price};
use crate::companies::{self, Companies};
use crate::config::{Options, StockConfig};
use crate::daily::ask_json;
use crate::feeds::{Markets, Stocks};
use crate::funds::Funds;
use crate::hub::{HubNews, StockTrade};
use crate::insiders::Insiders;
use crate::list_alerts::ListAlerts;
use crate::mcp::Mcp;
use crate::mcp_tools::{INSTRUCTIONS, Sources, tools};
use crate::moving::Moving;
use crate::news_alert::{Desk, NewsAlerts, Story};
use crate::notifiers::{Notifiers, To};
use crate::paper::Paper;
use crate::portfolio_alert::{LoadSplits, PortfolioAlerts};
use crate::push::Push;
use crate::quiet::QuietGate;
use crate::settings::Settings;
use crate::sp500::Sp500;
use crate::stock_api::tickers;
use crate::study_alerts::Filings;
use crate::trades::Trades;
use crate::treasury::Curves;
use crate::web::{Reply, ok, refuse, wrong_method};
use crate::{alpaca::Quote, file, index_api, keys, stock_api};
use std::path::PathBuf;
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::date::{Date, HOUR, Time};
use tickr_base::interval::{Interval, Unit};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_base::zone::Zone;
use tickr_feed::cache::Cache;
use tickr_feed::failover;
use tickr_feed::lock;
use tickr_feed::time::now;
use tickr_feed::{Ask, Feed, Following};
use tickr_market::symbol::{qualify, ticker_of};
use tickr_net::server::{Answer, Asked, HttpError};
use tickr_shared::alerts::AlertEvent;
use tickr_shared::portfolio::{Ledger, Split, in_known_portfolios};

pub struct App {
    data: PathBuf,
    env_file: PathBuf,
    pub markets: Arc<Markets>,
    pub settings: Arc<Settings>,
    pub trades: Arc<Trades>,
    pub alerts: Alerts,
    pub paper: Paper,
    push: Arc<Push>,
    notifiers: Arc<Notifiers>,
    quiet: Arc<QuietGate>,
    _quiet_ends: Mutex<Following>,
    list_alerts: Arc<ListAlerts>,
    portfolio: PortfolioAlerts,
    news: NewsAlerts,
    companies: Arc<Companies>,
    funds: Arc<Funds>,
    insiders: Arc<Insiders>,
    sp500: Arc<Sp500>,
    curves: Arc<Curves>,
    stock_tokens: Cache<Json, HttpError>,
    pub mcp: Arc<Mcp>,
    moving: Moving,
    /// Held once more by the stream of each window that is open.
    windows: Arc<()>,
    /// Told to have the program end.
    stop: Mutex<Sender<()>>,
    started: Time,
    version: String,
}

/// What the alert on earnings and news looks through.
struct NewsDesk {
    settings: Arc<Settings>,
    trades: Arc<Trades>,
    companies: Arc<Companies>,
    markets: Arc<Markets>,
    alerts: Alerts,
}

impl Desk for NewsDesk {
    fn lists(&self) -> Vec<(String, Vec<String>)> {
        let saved = self.settings.entry("tickr:settings:v2").unwrap_or_default();
        let list = |w: &Json| {
            let symbols = w.get("symbols").list().iter().filter_map(|s| s.text().map(|s| qualify(s).into_owned()));
            Some((w.get("id").text()?.to_string(), symbols.collect()))
        };
        saved.get("watchlists").list().iter().filter_map(list).collect()
    }

    fn holdings(&self) -> Vec<String> {
        let copy = self.trades.current();
        let trades = in_known_portfolios(&copy.trades, copy.portfolios.as_deref().unwrap_or_default());
        Ledger::of(&trades, &Zone::local()).holdings.into_iter().map(|h| h.symbol).collect()
    }

    fn filings(&self, start: usize) -> Result<String, HttpError> {
        self.companies.newest_reports(start)
    }

    fn company(&self, symbol: &str) -> Result<Option<i64>, HttpError> {
        self.companies.id(&ticker_of(symbol))
    }

    fn news(&self, tickers: &[String], since: Time) -> Result<Vec<Story>, HttpError> {
        self.markets.stocks().map_or(Ok(Vec::new()), |s| s.alpaca.news_since(tickers, since))
    }

    fn price(&self, symbol: &str) -> Option<f64> {
        let day = Interval::new(1, Unit::Day);
        self.markets.bars(symbol, day, &Ask::latest(2)).ok()?.last().map(|b| b.close)
    }

    fn tell(&self, event: AlertEvent) {
        self.alerts.record(event);
    }
}

/// Which coins are tokenized stocks, which only Binance's own product list says.
fn stock_tokens() -> Result<Json, HttpError> {
    let url = "https://www.binance.com/bapi/asset/v2/public/asset-service/product/get-products";
    let products = ask_json("Binance", url, Duration::from_secs(10))?;
    let is_stock = |p: &&Json| p.get("tags").list().iter().any(|t| t.text() == Some("bStocks"));
    let names = products.get("data").list().iter().filter(is_stock).filter_map(|p| p.get("b").text());
    let mut names: Vec<&str> = names.collect();
    names.sort_unstable();
    names.dedup();
    Ok(names.into())
}

fn copies_json(copies: Vec<(String, Time)>) -> Vec<Json> {
    copies.into_iter().map(|(series, at)| object! { "series" => series, "at" => at }).collect()
}

impl App {
    /// Tells `stop` when it is asked to end.
    pub fn start(options: Options, stop: Sender<()>) -> Arc<App> {
        let Options { stocks, data, env_file, push_contact, public_url, sec_contact, version } = options;
        let stocks = stocks.map(|config| Stocks::connect(config, &data));
        let markets = Markets::new(Arc::new(failover::crypto()), stocks, &data);
        let feed: Arc<dyn Feed> = markets.clone();
        let settings = Arc::new(Settings::new(&data));
        let trades = Trades::new(&data, &settings);
        let push = Push::new(&data, push_contact.as_deref());
        let notifiers = Notifiers::new(&data, public_url.as_deref());
        let of_splits = markets.clone();
        let splits = move |symbol: &str| {
            let found = of_splits.stocks().and_then(|s| s.alpaca.actions(&ticker_of(symbol)).ok());
            let split = |s: &crate::stock_facts::StockSplit| {
                Some(companies::Split { day: Date::parse(&s.date)?.days(), ratio: s.to / s.from })
            };
            found.map_or_else(Vec::new, |a| a.splits.iter().filter_map(split).collect())
        };
        let companies = Companies::new(sec_contact.as_deref(), Box::new(splits));
        let known = companies.clone();
        let filings: Filings = Arc::new(move |symbol| known.filings(symbol).ok());

        let windows = Arc::new(());
        let (pushing, notifying, shown) = (push.clone(), notifiers.clone(), Arc::downgrade(&windows));
        let tell = move |event: &tickr_shared::alerts::AlertEvent, to: To| {
            notifying.notify(event, to);
            if to == To::Programs {
                return;
            }
            pushing.notify();
            // A window tells of it itself.
            if shown.strong_count() <= 1 {
                let price = || format!("Price {}", shown_price(event.price));
                tickr_base::system::notify(&event.text, &event.message.clone().unwrap_or_else(price));
            }
        };
        let quiet = QuietGate::new(&data, Box::new(tell));
        let quiet_ends = quiet.watch();
        let gate = quiet.clone();
        let notify = move |event: &tickr_shared::alerts::AlertEvent| gate.pass(event, now());
        let setup = Setup::new(feed.clone(), markets.price_feeds(), filings.clone(), Box::new(notify));
        let alerts = Alerts::start(&data, setup);
        let recorder = alerts.clone();
        let list_alerts = ListAlerts::start(&data, feed.clone(), Box::new(move |event| recorder.record(event)));
        let paper = Paper::start(&data, markets.price_feeds());

        let of_splits = markets.clone();
        let load_splits: LoadSplits = Arc::new(move |symbols| {
            let names: Vec<String> = symbols.iter().map(|s| ticker_of(s).into_owned()).collect();
            let found = of_splits.stocks()?.alpaca.actions_many(&names);
            let splits = |ticker: &String| {
                let (_, own) = found.iter().find(|(name, _)| name == ticker)?;
                let split = |s: &crate::stock_facts::StockSplit| Split { date: s.date.clone(), ratio: s.to / s.from };
                Some(own.splits.iter().map(split).collect())
            };
            let own = |(symbol, ticker): (&String, &String)| Some((symbol.clone(), splits(ticker)?));
            Some(symbols.iter().zip(&names).filter_map(own).collect())
        });
        let recorder = alerts.clone();
        let tell = Box::new(move |event| recorder.record(event));
        let feeds = markets.price_feeds();
        let portfolio = PortfolioAlerts::start(&data, feeds, &trades.current(), load_splits, tell);
        let valued = portfolio.clone();
        trades.listen(move |copy| valued.change_trades(copy));

        let desk = NewsDesk {
            settings: settings.clone(),
            trades: trades.clone(),
            companies: companies.clone(),
            markets: markets.clone(),
            alerts: alerts.clone(),
        };
        let news = NewsAlerts::start(&data, Box::new(desk));

        let sources = Sources {
            settings: settings.clone(),
            alerts: alerts.clone(),
            list_alerts: list_alerts.clone(),
            feed,
            filings,
        };
        let funds = Arc::new(Funds::new(sec_contact.as_deref()));
        Arc::new(App {
            mcp: Arc::new(Mcp::new(&version, INSTRUCTIONS, tools(sources))),
            curves: Curves::new(&data),
            sp500: Sp500::new(&data, funds.clone(), companies.clone()),
            funds,
            insiders: Insiders::new(&data, sec_contact.as_deref(), companies.clone()),
            stock_tokens: Cache::new(1),
            moving: Moving::default(),
            windows,
            stop: Mutex::new(stop),
            started: now(),
            version: version.clone(),
            data,
            env_file,
            markets,
            settings,
            trades,
            alerts,
            paper,
            push,
            notifiers,
            quiet,
            _quiet_ends: Mutex::new(quiet_ends),
            list_alerts,
            portfolio,
            news,
            companies,
        })
    }

    /// Keeps what is known, before the program ends.
    pub fn close(&self) {
        self.alerts.close();
        file::flush();
    }

    pub fn change_stocks(&self, config: Option<StockConfig>) {
        self.markets.change_stocks(config.map(|config| Stocks::connect(config, &self.data)));
        self.alerts.change_feeds(self.markets.price_feeds());
        self.paper.change_feeds(self.markets.price_feeds());
        self.portfolio.change_feeds(self.markets.price_feeds());
    }

    fn change_keys(&self, asked: &mut Asked) -> Reply {
        let is_sip = self.markets.stocks().is_some_and(|s| s.alpaca.config.is_sip);
        let (answer, config) = keys::answer(asked, &self.env_file, is_sip)?;
        self.change_stocks(config);
        Ok(answer)
    }

    fn health(&self) -> Json {
        let checks =
            [self.alerts.checks(), self.list_alerts.checks(), self.portfolio.checks(), self.news.checks()].concat();
        let failures = file::failures();
        let last = failures.last.map(|(file, at, error)| {
            object! { "file" => file.display().to_string(), "at" => at, "error" => error }
        });
        let rates = [copies_json(self.markets.daily.copies()), copies_json(self.curves.copies())].concat();
        object! {
            "now" => now(), "started" => self.started, "alerts" => checks,
            "alpaca" => self.markets.stocks().map(|s| s.alpaca.line.health()), "rates" => rates,
            "writes" => object! { "failed" => failures.count as f64, "last" => last },
        }
    }

    /// Browsers allow only six connections a site, so everything live shares one stream a tab.
    fn stream(&self, asked: &Asked) -> Reply {
        let (to, from) = channel();
        let query = &asked.query;
        let wants = |key: &str| query.get(key) == Some("1");
        let tell = |event: &'static str, what: &Json| {
            // The other end is held right here.
            let _ = to.send((event, what.to_string().into()));
        };
        let mut following = Vec::new();
        if wants("alerts") {
            tell("snapshot", &self.alerts.snapshot()?);
            self.alerts.board.join(to.clone());
        }
        if wants("paper") {
            tell("paper", &self.paper.snapshot()?);
            self.paper.board.join(to.clone());
        }
        if wants("trades") {
            tell("ledger", &Trades::mark(&self.trades.current()));
            self.trades.board.join(to.clone());
        }
        if wants("settings") {
            self.settings.board.join(to.clone());
        }
        following.extend(index_api::follow(&self.markets, query, to.clone()));
        following.extend(self.follow_stocks(asked, to.clone()));
        // Kept with the stream, or one that wants nothing live would end at once.
        let window = wants("window").then(|| self.windows.clone());
        Ok(Answer::Events(from, Box::new((following, to, window))))
    }

    fn follow_stocks(
        &self,
        asked: &Asked,
        to: std::sync::mpsc::Sender<tickr_net::server::Told>,
    ) -> Option<tickr_feed::Following> {
        let (chart, watch) = (tickers(&asked.query, "chart"), tickers(&asked.query, "watch"));
        let stocks = self.markets.stocks().filter(|_| !chart.is_empty() || !watch.is_empty())?;
        Some(stocks.hub.listen(chart, watch, move |news| {
            let (event, list): (&'static str, Vec<Json>) = match news {
                HubNews::Trades(trades) => ("trades", trades.iter().map(StockTrade::json).collect()),
                HubNews::Quotes(quotes) => ("quotes", quotes.iter().map(Quote::json).collect()),
            };
            let _ = to.send((event, Json::List(list).to_string().into()));
        }))
    }

    fn get(asked: &Asked, answer: impl FnOnce() -> Reply) -> Reply {
        if asked.method == "GET" { answer() } else { wrong_method() }
    }

    fn route(&self, asked: &mut Asked) -> Reply {
        let path = asked.path.strip_prefix("/api/").unwrap_or("").to_string();
        match path.split('/').next().unwrap_or("") {
            "us" if path == "us/keys" => self.change_keys(asked),
            "us" if path == "us/stream" => App::get(asked, || {
                if self.markets.stocks().is_none() {
                    return refuse(503, "US stocks are not connected. Add your Alpaca keys in tickr.");
                }
                let (to, from) = channel();
                let following = self.follow_stocks(asked, to.clone());
                Ok(Answer::Events(from, Box::new((following, to))))
            }),
            "us" => stock_api::answer(self.markets.stocks().as_ref(), asked),
            "index" => index_api::answer(&self.markets, asked),
            "alerts" if path == "alerts/stream" => App::get(asked, || {
                let (to, from) = channel();
                let _ = to.send(("snapshot", self.alerts.snapshot()?.to_string().into()));
                self.alerts.board.join(to.clone());
                Ok(Answer::Events(from, Box::new(to)))
            }),
            "alerts" | "scripts" => self.alerts.answer(asked),
            "push" => self.push.answer(asked),
            "notifiers" => self.notifiers.answer(asked, &self.quiet),
            "paper" => self.paper.answer(asked),
            "fundamentals" => self.companies.answer(asked),
            _ => match path.as_str() {
                "stream" => App::get(asked, || self.stream(asked)),
                "funds" => self.funds.answer(asked),
                "insiders" => self.insiders.answer(asked),
                "sp500" => self.sp500.answer(self.markets.stocks().as_ref().map(|s| &s.alpaca), asked),
                "list-alerts" => self.list_alerts.answer(asked),
                "portfolio-alert" => self.portfolio.answer(asked),
                "news-alert" => self.news.answer(asked),
                "settings" => self.settings.answer(asked),
                "trades" => self.trades.answer(asked),
                "yields" => self.curves.answer(asked),
                "crypto/stock-tokens" => ok(self.stock_tokens.get("", 6 * HOUR, stock_tokens)?),
                "health" => App::get(asked, || ok(self.health())),
                "move" => self.moving.answer(asked),
                "stop" => self.end(asked),
                "about" => App::get(asked, || ok(self.about())),
                _ => refuse(404, "Not found"),
            },
        }
    }

    /// The app has it end where no signal can, and before it starts a newer one.
    fn end(&self, asked: &Asked) -> Reply {
        if asked.method != "POST" {
            return wrong_method();
        }
        if !keys::is_local(asked) {
            return refuse(403, "Only from this computer");
        }
        // The answer goes out while everything is saved.
        let _ = lock(&self.stop).send(());
        ok(object! { "ok" => true })
    }

    /// For the desktop app, which has a server of an older version make way.
    fn about(&self) -> Json {
        object! { "program" => "tickr-rust", "version" => self.version.as_str(), "pid" => f64::from(std::process::id()) }
    }

    /// Answers a request to `/api/`.
    pub fn answer(&self, asked: &mut Asked) -> Answer {
        if !asked.is_trusted() {
            return Answer::error(&HttpError::new(403, "Forbidden"));
        }
        self.route(asked).unwrap_or_else(|e| Answer::error(&e))
    }
}
