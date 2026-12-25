//! Everything the server tells as it happens, over one connection.

use crate::server::Server;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::json::Json;
use tickr_feed::time::{after, apart};
use tickr_feed::{Following, Link, lock};
use tickr_net::events::{Closer, Events};

/// What to be told of. Those with a name are of a stock, or of an index and maybe its bars (`SPX@1m`).
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Want {
    Alerts,
    Paper,
    Settings,
    Trades,
    Chart(String),
    Watch(String),
    Index(String),
}

type Heard = Arc<dyn Fn(&Json) + Send + Sync>;
type OnLink = Arc<dyn Fn(Link) + Send + Sync>;

/// Wants come and go together, so this long is waited for all of them.
const SETTLE: Duration = Duration::from_millis(20);
const LONGEST: Duration = Duration::from_secs(30);

#[derive(Default)]
struct Own {
    wants: BTreeMap<Want, usize>,
    listeners: Vec<(u64, &'static str, Heard)>,
    links: Vec<(u64, OnLink)>,
    next: u64,
    /// The last quote of each symbol, for those who begin to listen.
    latest: HashMap<&'static str, HashMap<String, Json>>,
    link: Option<Link>,
    /// What the connection asks for, and how many there were before it.
    query: String,
    turn: u64,
    failures: u32,
    current: Option<Closer>,
    timer: Option<Following>,
}

pub struct ServerStream {
    server: Server,
    own: Mutex<Own>,
}

const QUOTES: [&str; 2] = ["quotes", "index-quotes"];

fn query_of(wants: &BTreeMap<Want, usize>) -> String {
    let mut parts: Vec<String> = Vec::new();
    for (name, want) in
        [("alerts", Want::Alerts), ("paper", Want::Paper), ("trades", Want::Trades), ("settings", Want::Settings)]
    {
        if wants.contains_key(&want) {
            parts.push(format!("{name}=1"));
        }
    }
    let named =
        |pick: fn(&Want) -> Option<&String>| wants.keys().filter_map(pick).cloned().collect::<Vec<_>>().join(",");
    for (name, list) in [
        ("chart", named(|w| if let Want::Chart(s) = w { Some(s) } else { None })),
        ("watch", named(|w| if let Want::Watch(s) = w { Some(s) } else { None })),
        ("index", named(|w| if let Want::Index(s) = w { Some(s) } else { None })),
    ] {
        if !list.is_empty() {
            parts.push(crate::server::query(&[(name, &list)]));
        }
    }
    parts.join("&")
}

impl ServerStream {
    pub fn new(server: Server) -> Arc<ServerStream> {
        Arc::new(ServerStream { server, own: Mutex::default() })
    }

    /// Hears an event for as long as the `Following` is held, and has the server send what is wanted.
    pub fn listen(self: &Arc<Self>, wants: Vec<Want>, event: &'static str, on: Heard) -> Following {
        let (id, known) = {
            let mut own = lock(&self.own);
            wants.iter().for_each(|w| *own.wants.entry(w.clone()).or_default() += 1);
            own.next += 1;
            let id = own.next;
            own.listeners.push((id, event, on.clone()));
            let known: Vec<Json> = own.latest.get(event).map(|all| all.values().cloned().collect()).unwrap_or_default();
            self.settle(&mut own);
            (id, known)
        };
        if !known.is_empty() {
            on(&Json::List(known));
        }
        let stream = self.clone();
        Following::until(move || {
            let mut own = lock(&stream.own);
            own.listeners.retain(|(k, ..)| *k != id);
            for want in &wants {
                if let Some(count) = own.wants.get_mut(want) {
                    *count -= 1;
                    if *count == 0 {
                        own.wants.remove(want);
                    }
                }
            }
            stream.settle(&mut own);
        })
    }

    pub fn on_link(self: &Arc<Self>, on: OnLink) -> Following {
        let mut own = lock(&self.own);
        own.next += 1;
        let id = own.next;
        own.links.push((id, on.clone()));
        let link = own.link;
        drop(own);
        on(link.unwrap_or(Link::Closed));
        let stream = self.clone();
        Following::until(move || lock(&stream.own).links.retain(|(k, _)| *k != id))
    }

    fn settle(self: &Arc<Self>, own: &mut Own) {
        let stream = self.clone();
        let before = own.timer.replace(after(SETTLE, move || stream.connect(false)));
        // Its timer takes a lock of its own, but never this one.
        drop(before);
    }

    fn set_link(&self, link: Link) {
        let listeners: Vec<OnLink> = {
            let mut own = lock(&self.own);
            if own.link.replace(link) == Some(link) {
                return;
            }
            own.links.iter().map(|(_, on)| on.clone()).collect()
        };
        listeners.iter().for_each(|on| on(link));
    }

    /// Connects anew when something else is wanted than the connection gives, or when it was lost.
    fn connect(self: &Arc<Self>, was_lost: bool) {
        let turn = {
            let mut own = lock(&self.own);
            let query = query_of(&own.wants);
            if query == own.query && !was_lost {
                return;
            }
            own.query = query;
            own.turn += 1;
            let Own { latest, wants, .. } = &mut *own;
            let is_wanted = |s: &String| {
                let own = [Want::Chart(s.clone()), Want::Watch(s.clone()), Want::Index(s.clone())];
                own.iter().any(|w| wants.contains_key(w))
            };
            latest.values_mut().for_each(|known| known.retain(|s, _| is_wanted(s)));
            own.turn
        };
        let stream = self.clone();
        apart(move || stream.run(turn));
    }

    fn is_over(&self, turn: u64) -> bool {
        lock(&self.own).turn != turn
    }

    /// Reads one connection until it is lost or another takes its place.
    fn run(self: &Arc<Self>, turn: u64) {
        let query = lock(&self.own).query.clone();
        if query.is_empty() {
            let before = lock(&self.own).current.take();
            before.iter().for_each(Closer::close);
            self.set_link(Link::Closed);
            return;
        }
        if lock(&self.own).link != Some(Link::Open) {
            self.set_link(Link::Connecting);
        }
        // Says that a window is open, which shows what fires.
        let found = Events::connect(&self.server.address(&format!("/api/stream?window=1&{query}")));
        if self.is_over(turn) {
            return;
        }
        if let Ok(mut events) = found {
            let closer = events.closer().ok();
            let before = std::mem::replace(&mut lock(&self.own).current, closer);
            before.iter().for_each(Closer::close);
            lock(&self.own).failures = 0;
            self.set_link(Link::Open);
            while let Ok((name, data)) = events.wait() {
                if self.is_over(turn) {
                    return;
                }
                if let Ok(data) = Json::parse(&data) {
                    self.tell(&name, &data);
                }
            }
            if self.is_over(turn) {
                return;
            }
        }
        self.set_link(Link::Closed);
        let mut own = lock(&self.own);
        let wait = Duration::from_secs(1 << own.failures.min(5)).min(LONGEST);
        own.failures += 1;
        let stream = self.clone();
        let before = own.timer.replace(after(wait, move || stream.connect(true)));
        drop(own);
        drop(before);
    }

    fn tell(&self, name: &str, data: &Json) {
        let listeners: Vec<Heard> = {
            let mut own = lock(&self.own);
            if let Some(event) = QUOTES.iter().find(|q| **q == name) {
                let known = own.latest.entry(*event).or_default();
                for quote in data.list() {
                    if let Some(symbol) = quote.get("s").text() {
                        known.insert(symbol.to_string(), quote.clone());
                    }
                }
            }
            own.listeners.iter().filter(|(_, event, _)| *event == name).map(|(.., on)| on.clone()).collect()
        };
        listeners.iter().for_each(|on| on(data));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_connection_asks_for_everything_wanted() {
        let wants = [
            Want::Watch("MSFT".into()),
            Want::Alerts,
            Want::Watch("AAPL".into()),
            Want::Index("SPX@1m".into()),
            Want::Settings,
        ];
        let all = wants.into_iter().map(|w| (w, 1)).collect();
        assert_eq!(query_of(&all), "alerts=1&settings=1&watch=AAPL%2CMSFT&index=SPX%401m");
    }
}
