//! A person's trades and portfolios. They are the server's, and changes wait here until it has them.

use crate::store::{self, PORTFOLIOS_OUTBOX, Store, TRADES_OUTBOX, TRADES_STORE, TRADES_VERSION};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_chart::drawing::new_id;
use tickr_client::server::Server;
use tickr_client::stream::{ServerStream, Want};
use tickr_feed::time::{after, apart, now};
use tickr_feed::{Following, lock};
use tickr_shared::trades::{Portfolio, Trade, TradeCopy};

const RESTORING: &str = "tickr-trades-restored";
const RETRY: Duration = Duration::from_secs(15);
const LONGEST: Duration = Duration::from_secs(300);

/// Something the server keeps for all devices.
pub trait Kept: Clone + PartialEq {
    fn id(&self) -> &str;
    fn read(v: &Json) -> Option<Self>;
    fn json(&self) -> Json;

    /// Takes over what an older version of it says and this one doesn't.
    fn keeping(self, _held: Option<&Self>) -> Self {
        self
    }
}

impl Kept for Trade {
    fn id(&self) -> &str {
        &self.id
    }

    fn read(v: &Json) -> Option<Trade> {
        Trade::read(v)
    }

    fn json(&self) -> Json {
        self.json()
    }

    fn keeping(self, held: Option<&Trade>) -> Trade {
        self.keeping_portfolio(held)
    }
}

impl Kept for Portfolio {
    fn id(&self) -> &str {
        &self.id
    }

    fn read(v: &Json) -> Option<Portfolio> {
        Portfolio::read(v)
    }

    fn json(&self) -> Json {
        self.json()
    }
}

fn find<'a, T: Kept>(all: &'a [T], id: &str) -> Option<&'a T> {
    all.iter().find(|t| t.id() == id)
}

pub fn read_all<T: Kept>(v: &Json) -> Vec<T> {
    v.list().iter().filter_map(T::read).collect()
}

pub fn all_json<T: Kept>(all: &[T]) -> Json {
    all.iter().map(T::json).collect::<Vec<Json>>().into()
}

/// Changes the server hasn't confirmed: the new state of each thing, or None for one that was deleted.
#[derive(Clone, Debug, PartialEq)]
pub struct Outbox<T> {
    pub items: Vec<(String, Option<T>)>,
}

impl<T: Kept> Outbox<T> {
    pub fn read(v: &Json) -> Outbox<T> {
        let item = |(id, v): &(String, Json)| {
            if v.is_null() { Some((id.clone(), None)) } else { Some((id.clone(), Some(T::read(v)?))) }
        };
        Outbox { items: v.entries().iter().filter_map(item).collect() }
    }

    pub fn json(&self) -> Json {
        let item = |(id, t): &(String, Option<T>)| (id.clone(), t.as_ref().map_or(Json::Null, T::json));
        Json::Object(self.items.iter().map(item).collect())
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    fn put(&mut self, id: &str, item: Option<T>) {
        match self.items.iter_mut().find(|(own, _)| own == id) {
            Some((_, held)) => *held = item,
            None => self.items.push((id.to_string(), item)),
        }
    }

    fn held(&self, id: &str) -> Option<&Option<T>> {
        self.items.iter().find(|(own, _)| own == id).map(|(_, t)| t)
    }

    pub fn record(&mut self, next: &[T], now: &[T]) {
        for t in next.iter().filter(|t| find(now, t.id()) != Some(t)) {
            let held = self.held(t.id()).and_then(Option::as_ref);
            let kept = t.clone().keeping(held);
            self.put(t.id(), Some(kept));
        }
        for t in now.iter().filter(|t| find(next, t.id()).is_none()) {
            self.put(t.id(), None);
        }
    }

    /// Adds what the server may have lost, where nothing newer waits.
    pub fn offer(&mut self, mine: &[T], theirs: &[T], offer: impl Fn(&T, Option<&T>) -> Option<T>) {
        for t in mine {
            if let Some(offered) = offer(t, find(theirs, t.id())).filter(|_| self.held(t.id()).is_none()) {
                self.items.push((t.id().to_string(), Some(offered)));
            }
        }
    }

    /// Lets go of what was sent, unless it has changed since.
    pub fn settle(&mut self, sent: &Outbox<T>) {
        self.items.retain(|item| !sent.items.contains(item));
    }

    fn change(&self) -> (Json, Json) {
        let set: Vec<Json> = self.items.iter().filter_map(|(_, t)| t.as_ref().map(T::json)).collect();
        let remove: Vec<String> = self.items.iter().filter(|(_, t)| t.is_none()).map(|(id, _)| id.clone()).collect();
        (set.into(), remove.into())
    }

    /// What the server has, with the changes it doesn't know yet.
    pub fn over(&self, theirs: &[T]) -> Vec<T> {
        let mut all = theirs.to_vec();
        for (id, item) in &self.items {
            let at = all.iter().position(|t| t.id() == id);
            match (item, at) {
                (Some(item), Some(at)) => all[at] = item.clone().keeping(Some(&all[at])),
                (Some(item), None) => all.push(item.clone()),
                (None, Some(at)) => {
                    all.remove(at);
                }
                (None, None) => {}
            }
        }
        all
    }
}

/// Everything to restore from a backup, sent until the server has it.
#[derive(Clone, PartialEq)]
struct Restoring(Json);

struct Own {
    trades: Vec<Trade>,
    portfolios: Vec<Portfolio>,
    trades_out: Outbox<Trade>,
    portfolios_out: Outbox<Portfolio>,
    restoring: Option<Restoring>,
    /// Which server's book this is, and the version of it last seen since the start.
    book: Option<String>,
    version: Option<u64>,
    wait: Duration,
    retry: Option<Following>,
    listening: Option<Following>,
}

pub struct TradeBook {
    store: Store,
    server: Server,
    stream: Arc<ServerStream>,
    on_change: Box<dyn Fn() + Send + Sync>,
    round: Mutex<()>,
    own: Mutex<Own>,
}

pub fn new_trade_id() -> String {
    format!("t{}{}", now(), &new_id()[..5])
}

/// Whether a trade only says what was held at first.
fn is_opening(t: &Trade) -> bool {
    t.id.starts_with("open-")
}

impl TradeBook {
    pub fn new(
        store: Store,
        stream: Arc<ServerStream>,
        server: Server,
        on_change: Box<dyn Fn() + Send + Sync>,
    ) -> Arc<TradeBook> {
        let restoring = store.read(RESTORING);
        let own = Own {
            trades: read_all(&store.read(store::TRADES)),
            portfolios: read_all(&store.read(store::PORTFOLIOS)),
            trades_out: Outbox::read(&store.read(TRADES_OUTBOX)),
            portfolios_out: Outbox::read(&store.read(PORTFOLIOS_OUTBOX)),
            restoring: (!restoring.is_null()).then_some(Restoring(restoring)),
            book: store.read(TRADES_STORE).text().map(str::to_string),
            version: None,
            wait: RETRY,
            retry: None,
            listening: None,
        };
        Arc::new(TradeBook { store, server, stream, on_change, round: Mutex::default(), own: Mutex::new(own) })
    }

    pub fn trades(&self) -> Vec<Trade> {
        lock(&self.own).trades.clone()
    }

    pub fn portfolios(&self) -> Vec<Portfolio> {
        lock(&self.own).portfolios.clone()
    }

    pub fn save(self: &Arc<Self>, next: Vec<Trade>) {
        self.change(|own| {
            own.trades_out.record(&next, &own.trades);
            own.trades = next;
        });
    }

    pub fn save_portfolios(self: &Arc<Self>, next: Vec<Portfolio>) {
        self.change(|own| {
            own.portfolios_out.record(&next, &own.portfolios);
            own.portfolios = next;
        });
    }

    /// Puts these in the place of everything there is.
    pub fn restore(self: &Arc<Self>, next: Vec<Trade>, portfolios: Option<Vec<Portfolio>>) {
        self.change(|own| {
            let mut all = object! { "id" => new_trade_id(), "trades" => all_json(&next) };
            own.trades_out.items.clear();
            own.trades = next;
            if let Some(portfolios) = portfolios {
                all.set("portfolios", all_json(&portfolios));
                own.portfolios_out.items.clear();
                own.portfolios = portfolios;
            }
            own.restoring = Some(Restoring(all));
        });
    }

    fn change(self: &Arc<Self>, change: impl FnOnce(&mut Own)) {
        let mut own = lock(&self.own);
        change(&mut own);
        self.keep(&own);
        drop(own);
        (self.on_change)();
        self.sync();
    }

    fn keep(&self, own: &Own) {
        self.store.write(store::TRADES, &all_json(&own.trades));
        self.store.write(store::PORTFOLIOS, &all_json(&own.portfolios));
        self.store.write(TRADES_OUTBOX, &own.trades_out.json());
        self.store.write(PORTFOLIOS_OUTBOX, &own.portfolios_out.json());
        self.store.write(RESTORING, &own.restoring.as_ref().map_or(Json::Null, |r| r.0.clone()));
    }

    pub fn sync(self: &Arc<Self>) {
        let book = self.clone();
        apart(move || {
            book.run();
        });
    }

    /// One exchange with the server. It is tried again later when it fails.
    pub fn run(self: &Arc<Self>) -> bool {
        let turn = lock(&self.round);
        let retry = lock(&self.own).retry.take();
        drop(retry);
        let copy = self.server.json("/api/trades").ok().and_then(|v| TradeCopy::read(&v));
        let taken = copy.and_then(|copy| {
            self.listen();
            self.fill(&copy);
            self.send(copy)
        });
        let is_done = taken.is_some();
        let has_changed = taken.is_some_and(|copy| self.take(copy));
        if !is_done {
            let mut own = lock(&self.own);
            let book = self.clone();
            own.retry = Some(after(own.wait, move || book.sync()));
            own.wait = (own.wait * 2).min(LONGEST);
        }
        drop(turn);
        if has_changed {
            (self.on_change)();
        }
        is_done
    }

    /// Offers what is here to a server that has lost its book or has an old copy of it.
    fn fill(&self, copy: &TradeCopy) {
        let seen = self.store.read(TRADES_VERSION).number();
        let mut own = lock(&self.own);
        let is_known = own.book.as_ref() == Some(&copy.store) || seen.is_some_and(|seen| copy.version as f64 >= seen);
        if own.restoring.is_some() || is_known {
            return;
        }
        let Own { trades, portfolios, trades_out, portfolios_out, .. } = &mut *own;
        trades_out.offer(trades, &copy.trades, |t, held| match held {
            Some(held) => Some(held.clone().keeping_portfolio(Some(t))).filter(|placed| placed != held),
            None => Some(t.clone()).filter(|t| copy.trades.is_empty() || !is_opening(t)),
        });
        let theirs = copy.portfolios.as_deref().unwrap_or(&[]);
        portfolios_out.offer(portfolios, theirs, |p, held| held.is_none().then(|| p.clone()));
        self.keep(&own);
    }

    fn send(&self, copy: TradeCopy) -> Option<TradeCopy> {
        let (trades, portfolios, restoring) = {
            let own = lock(&self.own);
            (own.trades_out.clone(), own.portfolios_out.clone(), own.restoring.clone())
        };
        if trades.is_empty() && portfolios.is_empty() && restoring.is_none() {
            return Some(copy);
        }
        let (set, remove) = trades.change();
        let mut change = object! { "set" => set, "remove" => remove };
        if !portfolios.is_empty() {
            let (set, remove) = portfolios.change();
            change.set("portfolios", object! { "set" => set, "remove" => remove });
        }
        if let Some(Restoring(all)) = &restoring {
            change.set("replace", all.clone());
        }
        let sent = TradeCopy::read(&self.server.send("POST", "/api/trades", &change).ok()?)?;
        let mut own = lock(&self.own);
        own.trades_out.settle(&trades);
        own.portfolios_out.settle(&portfolios);
        if own.restoring == restoring {
            own.restoring = None;
        }
        self.keep(&own);
        Some(sent).filter(|sent| sent.store == copy.store)
    }

    /// Whether anything is different now.
    fn take(&self, copy: TradeCopy) -> bool {
        let mut own = lock(&self.own);
        own.wait = RETRY;
        own.version = Some(copy.version);
        self.store.write(TRADES_STORE, &copy.store.as_str().into());
        self.store.remove(TRADES_VERSION);
        own.book = Some(copy.store);
        if own.restoring.is_some() {
            return false;
        }
        let trades = own.trades_out.over(&copy.trades);
        let portfolios = own.portfolios_out.over(copy.portfolios.as_deref().unwrap_or(&[]));
        if trades == own.trades && portfolios == own.portfolios {
            return false;
        }
        (own.trades, own.portfolios) = (trades, portfolios);
        self.keep(&own);
        true
    }

    fn listen(self: &Arc<Self>) {
        if lock(&self.own).listening.is_some() {
            return;
        }
        let book = Arc::downgrade(self);
        let heard = move |v: &Json| {
            let Some(book) = book.upgrade() else { return };
            let own = lock(&book.own);
            let is_known = v.get("version").number() == own.version.map(|v| v as f64)
                && v.get("store").text() == own.book.as_deref();
            let has_unsent = !(own.trades_out.is_empty() && own.portfolios_out.is_empty());
            drop(own);
            if !is_known || has_unsent {
                book.sync();
            }
        };
        let listening = self.stream.listen(vec![Want::Trades], "ledger", Arc::new(heard));
        lock(&self.own).listening = Some(listening);
    }
}
