//! The orders waiting on Binance, kept exact the way it documents: a snapshot, and every change to it since. A gap in the
//! changes starts over from a new snapshot.

use crate::binance::{Venue, pair_for, venue_of};
use crate::time::{after, apart, every, now};
use crate::wire::Said;
use crate::{FeedError, Following, Link, figure, lock, moment};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::date::Time;
use tickr_base::json::Json;

const DEPTH: usize = 1000;
const LOOK: Duration = Duration::from_secs(1);
const RETRY: Duration = Duration::from_secs(5);

/// Sizes by price. Prices are above nothing, and then their bits are in their order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Side(BTreeMap<u64, f64>);

impl FromIterator<(f64, f64)> for Side {
    fn from_iter<I: IntoIterator<Item = (f64, f64)>>(levels: I) -> Side {
        Side(levels.into_iter().map(|(price, size)| (price.to_bits(), size)).collect())
    }
}

impl Side {
    fn apply(&mut self, levels: &Json) {
        for level in levels.list() {
            let (price, size) = (figure(level.at(0)).to_bits(), figure(level.at(1)));
            if size == 0.0 {
                self.0.remove(&price);
            } else {
                self.0.insert(price, size);
            }
        }
    }

    pub fn levels(&self) -> impl DoubleEndedIterator<Item = (f64, f64)> + '_ {
        self.0.iter().map(|(price, size)| (f64::from_bits(*price), *size))
    }

    pub fn lowest(&self) -> Option<f64> {
        self.0.keys().next().map(|p| f64::from_bits(*p))
    }

    pub fn highest(&self) -> Option<f64> {
        self.0.keys().next_back().map(|p| f64::from_bits(*p))
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Depth {
    pub bids: Side,
    pub asks: Side,
    pub time: Time,
    /// Past these the orders aren't known.
    pub low: f64,
    pub high: f64,
}

pub enum DepthNews<'a> {
    Book(&'a Depth),
    /// It can't be followed for now.
    Lost,
}

struct Book {
    depth: Depth,
    /// Prices past which a new snapshot is worth its cost.
    refresh: (f64, f64),
    waiting: Vec<Json>,
    is_synced: bool,
    last: i64,
    is_loading: bool,
    is_offline: bool,
    is_closed: bool,
    retry: Option<Following>,
}

/// Binance gives so many levels a side, so past the last of a full side the orders are unknown. Half way back from there
/// it is time to ask again.
fn extent(levels: &Json, open: f64) -> (f64, f64) {
    let all = levels.list();
    let (Some(best), Some(edge)) = (all.first(), all.last().filter(|_| all.len() >= DEPTH)) else {
        return (open, open);
    };
    let (best, edge) = (figure(best.at(0)), figure(edge.at(0)));
    (edge, edge + (best - edge) / 4.0)
}

impl Book {
    fn new() -> Book {
        let (bids, asks) = (Side::default(), Side::default());
        Book {
            depth: Depth { bids, asks, time: 0, low: f64::NEG_INFINITY, high: f64::INFINITY },
            refresh: (f64::NEG_INFINITY, f64::INFINITY),
            waiting: Vec::new(),
            is_synced: false,
            last: -1,
            is_loading: false,
            is_offline: false,
            is_closed: false,
            retry: None,
        }
    }

    /// Takes a change. False when one before it is missing.
    fn change(&mut self, e: Json) -> bool {
        if !self.is_synced {
            self.waiting.push(e);
            return true;
        }
        let (first, last) = (moment(e.get("U")), moment(e.get("u")));
        if last <= self.last {
            return true;
        }
        let is_next = e.get("pu").number().is_some_and(|before| before as i64 == self.last) || first <= self.last + 1;
        if !is_next {
            (self.waiting, self.is_synced) = (vec![e], false);
            return false;
        }
        self.depth.bids.apply(e.get("b"));
        self.depth.asks.apply(e.get("a"));
        self.last = last;
        true
    }

    /// Begins with a snapshot. False when it is too old for the changes that are waiting.
    fn begin(&mut self, snapshot: &Json) -> bool {
        let last = moment(snapshot.get("lastUpdateId"));
        if self.waiting.first().is_some_and(|e| last < moment(e.get("U")) - 1) {
            return false;
        }
        let (bids, asks) = (snapshot.get("bids"), snapshot.get("asks"));
        (self.depth.bids, self.depth.asks) = Default::default();
        self.depth.bids.apply(bids);
        self.depth.asks.apply(asks);
        (self.depth.low, self.refresh.0) = extent(bids, f64::NEG_INFINITY);
        (self.depth.high, self.refresh.1) = extent(asks, f64::INFINITY);
        (self.last, self.is_synced) = (last, true);
        std::mem::take(&mut self.waiting).into_iter().all(|e| self.change(e))
    }

    fn is_near_its_end(&self) -> bool {
        let bid = self.depth.bids.highest().unwrap_or(f64::NEG_INFINITY);
        let ask = self.depth.asks.lowest().unwrap_or(f64::INFINITY);
        bid < self.refresh.0 || ask > self.refresh.1
    }
}

type OnDepth = Arc<dyn Fn(DepthNews) + Send + Sync>;

struct Follower {
    venue: &'static Venue,
    pair: String,
    is_live: bool,
    book: Mutex<Book>,
    on: OnDepth,
}

impl Follower {
    fn tell(&self, book: &mut Book) {
        book.depth.time = now();
        (self.on)(DepthNews::Book(&book.depth));
    }

    /// Asks for a snapshot, unless one is on its way.
    fn load(self: &Arc<Self>) {
        let mut book = lock(&self.book);
        book.is_synced = false;
        if book.is_loading || book.is_closed || book.is_offline {
            return;
        }
        (book.is_loading, book.retry) = (true, None);
        drop(book);
        let own = self.clone();
        apart(move || own.loaded(own.ask()));
    }

    fn ask(&self) -> Result<Json, FeedError> {
        self.venue.json(&format!("depth?symbol={}&limit={DEPTH}", self.pair), self.venue.depth_weight)
    }

    fn loaded(self: &Arc<Self>, answer: Result<Json, FeedError>) {
        let mut book = lock(&self.book);
        book.is_loading = false;
        if book.is_closed || book.is_offline {
            return;
        }
        match answer {
            Ok(snapshot) => {
                let is_whole = book.begin(&snapshot);
                if is_whole && self.is_live {
                    self.tell(&mut book);
                }
                drop(book);
                if !is_whole {
                    self.load();
                }
            }
            Err(_) => {
                let own = self.clone();
                book.retry = Some(after(RETRY, move || own.load()));
                if self.is_live {
                    (self.on)(DepthNews::Lost);
                }
            }
        }
    }

    fn heard(self: &Arc<Self>, said: Said) {
        let mut book = lock(&self.book);
        match said {
            Said::Data(e) => {
                let is_whole = book.change(e.clone());
                if is_whole && book.is_synced && self.is_live {
                    self.tell(&mut book);
                }
                drop(book);
                if !is_whole {
                    self.load();
                }
            }
            Said::State(Link::Closed) => {
                (book.is_offline, book.is_synced) = (true, false);
                book.waiting.clear();
                if self.is_live {
                    (self.on)(DepthNews::Lost);
                }
            }
            Said::State(Link::Open) if book.is_offline => {
                book.is_offline = false;
                drop(book);
                self.load();
            }
            Said::State(_) => {}
        }
    }

    fn look(self: &Arc<Self>) {
        let mut book = lock(&self.book);
        if !book.is_synced {
            return;
        }
        if !self.is_live {
            self.tell(&mut book);
        }
        let is_near = book.is_near_its_end();
        drop(book);
        if is_near {
            self.load();
        }
    }
}

/// Tells of a pair's order book once a second, or with `is_live` at every change.
pub fn follow_depth(symbol: &str, is_live: bool, on: OnDepth) -> Following {
    let (venue, pair) = (venue_of(symbol), pair_for(symbol));
    let channel = format!("{}@depth@100ms", pair.to_lowercase());
    let own = Arc::new(Follower { venue, pair, is_live, book: Mutex::new(Book::new()), on });
    let heard = own.clone();
    let stream = venue.depth_stream.listen(&channel, move |said| heard.heard(said));
    own.load();
    let looking = own.clone();
    let looks = every(LOOK, move || looking.look());
    Following::until(move || {
        let retry = {
            let mut book = lock(&own.book);
            book.is_closed = true;
            book.retry.take()
        };
        drop((retry, stream, looks));
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> Json {
        Json::parse(text).expect("JSON")
    }

    #[test]
    fn changes_go_on_from_a_snapshot() {
        let mut book = Book::new();
        assert!(book.change(read(r#"{"U":5,"u":7,"b":[["99","0"]],"a":[["101","4"]]}"#)), "it waits");
        let snapshot = r#"{"lastUpdateId":6,"bids":[["100","1"],["99","2"]],"asks":[["101","1"],["102","1"]]}"#;
        assert!(book.begin(&read(snapshot)));
        assert_eq!(book.depth.bids.levels().collect::<Vec<_>>(), [(100.0, 1.0)]);
        assert_eq!(book.depth.asks.levels().collect::<Vec<_>>(), [(101.0, 4.0), (102.0, 1.0)]);
        assert!(book.change(read(r#"{"U":3,"u":4,"b":[["1","1"]],"a":[]}"#)), "an old one changes nothing");
        assert_eq!(book.depth.bids.lowest(), Some(100.0));
        assert!(!book.change(read(r#"{"U":20,"u":21,"b":[],"a":[]}"#)), "some are missing");
        assert!(!book.begin(&read(r#"{"lastUpdateId":10,"bids":[],"asks":[]}"#)), "and this snapshot is too old");
        assert!(book.begin(&read(r#"{"lastUpdateId":19,"bids":[],"asks":[]}"#)));
    }

    #[test]
    fn futures_name_the_change_before() {
        let mut book = Book::new();
        book.begin(&read(r#"{"lastUpdateId":10,"bids":[],"asks":[]}"#));
        assert!(book.change(read(r#"{"U":8,"u":12,"pu":7,"b":[],"a":[]}"#)));
        assert!(book.change(read(r#"{"U":15,"u":16,"pu":12,"b":[],"a":[]}"#)));
        assert!(!book.change(read(r#"{"U":19,"u":20,"pu":18,"b":[],"a":[]}"#)));
    }

    #[test]
    fn a_full_side_ends_where_orders_are_unknown() {
        let level = |k: usize| format!(r#"["{}","1"]"#, 1000 - k);
        let bids: Vec<String> = (0..DEPTH - 1).map(level).collect();
        let text = format!(r#"{{"lastUpdateId":1,"bids":[{},["0.8","1"]],"asks":[["1001","1"]]}}"#, bids.join(","));
        let mut book = Book::new();
        book.begin(&read(&text));
        assert_eq!((book.depth.low, book.depth.high), (0.8, f64::INFINITY));
        assert!(!book.is_near_its_end());
        book.depth.bids = Side::default();
        book.depth.bids.0.insert(200.0_f64.to_bits(), 1.0);
        assert!(book.is_near_its_end());
    }
}
