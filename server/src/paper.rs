use crate::actor::Actor;
use crate::file::JsonFile;
use crate::prices::{PriceFeeds, Priced, Prices};
use crate::web::{Board, Reply, answered, ok, refuse};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::Following;
use tickr_feed::binance::split_pair;
use tickr_feed::time::{after, now};
use tickr_market::symbol::{Market, Symbol, pair_of};
use tickr_net::encode::uuid;
use tickr_net::server::{Answer, Asked, HttpError};
use tickr_shared::paper::{Account, DEFAULT_CASH, Exits, Request};

const MOST_CASH: f64 = 1e12;
/// A trailing stop moves with every price, which needn't be written each time.
const TRAIL_WAIT: Duration = Duration::from_secs(1);
const DOLLARS: [&str; 9] = ["USDT", "USDC", "FDUSD", "TUSD", "BUSD", "USDP", "USD1", "DAI", "USD"];

/// The currency a pair is priced in, when that isn't dollars.
pub fn foreign_quote(symbol: &str) -> Option<String> {
    let symbol = Symbol::read(symbol);
    let (_, quote) = split_pair(pair_of(&symbol.ticker));
    if symbol.market != Market::Crypto || DOLLARS.contains(&quote) {
        return None;
    }
    Some(if quote.is_empty() { "another currency" } else { quote }.to_string())
}

/// The practice account.
struct Desk {
    own: Actor<Desk>,
    account: Account,
    file: JsonFile,
    prices: Prices,
    last: HashMap<String, f64>,
    board: Arc<Board>,
    trailed: Option<Following>,
}

type Done<T> = Result<T, HttpError>;

fn refused(message: String) -> HttpError {
    HttpError::new(400, message)
}

impl Desk {
    fn known(&self, symbol: &str, quote: Option<f64>) -> impl Fn(&str) -> Option<f64> + use<> {
        let (last, symbol) = (self.last.clone(), symbol.to_string());
        move |s| last.get(s).copied().or_else(|| quote.filter(|q| s == symbol && *q > 0.0))
    }

    fn place(&mut self, request: Request, quote: Option<f64>) -> Done<Json> {
        if Symbol::read(&request.symbol).market == Market::Spread {
            return refuse(400, "Formulas of symbols can’t be traded.");
        }
        if let Some(foreign) = foreign_quote(&request.symbol) {
            let message = format!("The practice account is in dollars, and this pair is priced in {foreign}.");
            return refuse(400, message);
        }
        let symbol = request.symbol.clone();
        let prices = self.known(&symbol, quote);
        let placed = self.account.place(request, uuid(), now() as f64, &prices).map_err(refused)?.json();
        self.changed();
        self.look_again(&symbol);
        Ok(placed)
    }

    fn close(&mut self, symbol: &str, part: f64, quote: Option<f64>) -> Done<Json> {
        let request = self.account.closing(symbol, part).map_err(refused)?;
        self.place(request, quote)
    }

    fn reverse(&mut self, symbol: &str, quote: Option<f64>) -> Done<Json> {
        let request = self.account.reversing(symbol).map_err(refused)?;
        self.place(request, quote)
    }

    fn protect(&mut self, symbol: &str, exits: Exits, quote: Option<f64>) -> Done<Json> {
        let last = self.last.get(symbol).copied().or(quote);
        self.account.protect(symbol, exits, last, now() as f64, uuid).map_err(refused)?;
        self.changed();
        Ok(self.account.json())
    }

    fn modify(&mut self, id: &str, price: f64) -> Done<Json> {
        let prices = self.known("", None);
        let order = self.account.modify(id, price, &prices).map_err(refused)?;
        let (symbol, order) = (order.request.symbol.clone(), order.json());
        self.changed();
        self.look_again(&symbol);
        Ok(order)
    }

    fn cancel(&mut self, id: &str) -> Done<()> {
        self.account.cancel(id).map_err(refused)?;
        self.changed();
        Ok(())
    }

    fn put(&mut self, account: Account) -> Json {
        self.account = account;
        self.changed();
        self.account.json()
    }

    /// The last price may already reach an order that was just put there.
    fn look_again(&mut self, symbol: &str) {
        if let Some(price) = self.last.get(symbol).copied() {
            self.hear(symbol, price);
        }
    }

    fn hear(&mut self, symbol: &str, price: f64) {
        self.last.insert(symbol.to_string(), price);
        if !self.account.orders.iter().any(|o| o.request.symbol == symbol) {
            return;
        }
        let (fills, moved) = self.account.on_price(symbol, price, now(), uuid);
        if !fills.is_empty() {
            self.changed();
        } else if moved && self.trailed.is_none() {
            let own = self.own.clone();
            self.trailed = Some(after(TRAIL_WAIT, move || own.tell(Desk::changed)));
        }
    }

    fn follow(&mut self) {
        let orders = self.account.orders.iter().map(|o| &o.request.symbol);
        let watched: Vec<String> = orders.chain(self.account.positions.iter().map(|p| &p.symbol)).cloned().collect();
        self.last.retain(|symbol, _| watched.contains(symbol));
        self.prices.follow(&watched);
    }

    fn changed(&mut self) {
        self.trailed = None;
        let account = self.account.json();
        self.file.write(&account);
        self.follow();
        self.board.tell("paper", &account);
    }
}

#[derive(Clone)]
pub struct Paper {
    desk: Actor<Desk>,
    pub board: Arc<Board>,
}

impl Paper {
    pub fn start(data: &Path, feeds: PriceFeeds) -> Paper {
        let (file, board) = (JsonFile::new(data, "paper.json"), Arc::new(Board::default()));
        let own_board = board.clone();
        let desk = Actor::start("paper", move |own: Actor<Desk>| {
            let now = now() as f64;
            let account = file.read().map(|saved| {
                Account::read(&saved, now).unwrap_or_else(|| {
                    eprintln!("[data] paper.json holds something unreadable; {}", file.keep_copy("invalid"));
                    Account::new(DEFAULT_CASH, now)
                })
            });
            let account = account.unwrap_or_else(|| Account::new(DEFAULT_CASH, now));
            let to = own.clone();
            let hear = move |symbol: &str, priced: Priced| {
                let symbol = symbol.to_string();
                to.tell(move |desk| desk.hear(&symbol, priced.price));
            };
            let prices = Prices::new(feeds, Arc::new(hear));
            let last = HashMap::new();
            let mut desk = Desk { own, account, file, prices, last, board: own_board, trailed: None };
            desk.follow();
            desk
        });
        Paper { desk, board }
    }

    pub fn change_feeds(&self, feeds: PriceFeeds) {
        self.desk.tell(move |desk| {
            desk.prices.change_feeds(feeds);
            desk.follow();
        });
    }

    pub fn snapshot(&self) -> Result<Json, HttpError> {
        answered(self.desk.ask(|desk| desk.account.json()))
    }

    fn ask<T: Send + 'static>(&self, job: impl FnOnce(&mut Desk) -> Done<T> + Send + 'static) -> Done<T> {
        answered(self.desk.ask(job))?
    }

    pub fn answer(&self, asked: &mut Asked) -> Reply {
        let route = format!("{} {}", asked.method, asked.path);
        let quote = |body: &Json| body.get("quote").number().filter(|q| q.is_finite());
        match route.as_str() {
            "GET /api/paper" => return ok(self.snapshot()?),
            "POST /api/paper/orders" => {
                let body = asked.json(4096)?;
                let request = Request::read(body.get("order")).map_err(refused)?;
                let placed = self.ask(move |desk| desk.place(request, quote(&body)))?;
                return Ok(Answer::json(201, &placed));
            }
            "POST /api/paper/close" | "POST /api/paper/reverse" | "POST /api/paper/exits" => {
                let body = asked.json(1024)?;
                let Some(symbol) = body.get("symbol").text().map(str::to_string) else {
                    return refuse(400, "Expected { symbol }.");
                };
                // What is there but isn't a number is refused as a price of nothing.
                let number = |key: &str| body.has(key).then(|| body.get(key).number().unwrap_or(0.0));
                let (part, quote) = (number("part").unwrap_or(1.0), quote(&body));
                if route.ends_with("/exits") {
                    let exits = Exits { take_profit: number("takeProfit"), stop_loss: number("stopLoss") };
                    return ok(self.ask(move |desk| desk.protect(&symbol, exits, quote))?);
                }
                let is_close = route.ends_with("/close");
                let placed =
                    self.ask(
                        move |desk| {
                            if is_close { desk.close(&symbol, part, quote) } else { desk.reverse(&symbol, quote) }
                        },
                    )?;
                return Ok(Answer::json(201, &placed));
            }
            "POST /api/paper/restore" => {
                let Some(account) = Account::read(&asked.json(2_000_000)?, now() as f64) else {
                    return refuse(400, "That isn’t a paper trading account.");
                };
                return ok(self.ask(move |desk| Ok(desk.put(account)))?);
            }
            "POST /api/paper/reset" => {
                let cash = asked.json(1024)?.get("cash").number().unwrap_or(f64::NAN);
                if !(cash > 0.0 && cash <= MOST_CASH) {
                    return refuse(400, "Starting cash must be more than 0.");
                }
                return ok(self.ask(move |desk| Ok(desk.put(Account::new(cash, now() as f64))))?);
            }
            _ => {}
        }
        let is_id = |id: &&str| id.len() == 36 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-'));
        let Some(id) = asked.path.strip_prefix("/api/paper/orders/").filter(is_id).map(str::to_string) else {
            return refuse(404, "Not found");
        };
        match asked.method.as_str() {
            "DELETE" => {
                self.ask(move |desk| desk.cancel(&id))?;
                ok(object! { "ok" => true })
            }
            "PATCH" => {
                let price = asked.json(1024)?.get("price").number().unwrap_or(f64::NAN);
                ok(self.ask(move |desk| desk.modify(&id, price))?)
            }
            _ => refuse(405, "Method not allowed"),
        }
    }
}
