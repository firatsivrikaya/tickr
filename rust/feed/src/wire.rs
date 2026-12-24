//! One connection to an exchange shared by everything that listens to it. It comes back on its own when it is lost.

use crate::time::apart;
use crate::{Following, Link, lock};
use std::collections::{BTreeMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tickr_base::json::Json;
use tickr_net::websocket::{Event, WebSocket};

/// How often a connection looks for something to send.
const LOOK: Duration = Duration::from_millis(50);
const CONNECT: Duration = Duration::from_secs(15);
const IDLE_CLOSE: Duration = Duration::from_secs(60);

/// How an exchange speaks.
#[derive(Clone, Copy)]
pub struct Speech {
    pub url: &'static str,
    /// What to send to listen to these channels, or to stop.
    pub subscribe: fn(channels: &[&str], on: bool) -> Vec<String>,
    /// The channel a message is for, and what it says there.
    pub read: fn(Json) -> Vec<(String, Json)>,
    /// Something it always answers.
    pub ping: &'static str,
    pub ping_every: Duration,
    /// Without a word for this long the connection is taken for dead: one whose network path died never says so.
    pub quiet: Duration,
    /// How many channels one connection takes.
    pub most: usize,
    /// How many channels one message may ask for, and how long to leave between messages.
    pub batch: usize,
    pub pause: Duration,
    /// Whether to give the last message to whoever joins a channel already open, where a quiet one may send no other
    /// for minutes.
    pub repeats: bool,
}

pub enum Said<'a> {
    Data(&'a Json),
    State(Link),
}

type Heard = Arc<dyn Fn(Said) + Send + Sync>;

#[derive(Default)]
struct Channel {
    listeners: Vec<(u64, Heard)>,
    last: Option<Json>,
}

struct Line {
    channels: BTreeMap<String, Channel>,
    link: Link,
    is_running: bool,
    next: u64,
}

pub struct Wire {
    speech: Speech,
    lines: Mutex<Vec<Arc<Mutex<Line>>>>,
}

impl Wire {
    pub fn new(speech: Speech) -> Wire {
        Wire { speech, lines: Mutex::default() }
    }

    pub fn listen(&self, channel: &str, on: impl Fn(Said) + Send + Sync + 'static) -> Following {
        let on: Heard = Arc::new(on);
        let mut lines = lock(&self.lines);
        let found = lines.iter().find(|l| lock(l).channels.contains_key(channel));
        let found = found.or_else(|| lines.iter().find(|l| lock(l).channels.len() < self.speech.most)).cloned();
        let line = found.unwrap_or_else(|| {
            let line = Line { channels: BTreeMap::new(), link: Link::Closed, is_running: false, next: 0 };
            lines.push(Arc::new(Mutex::new(line)));
            lines[lines.len() - 1].clone()
        });
        let mut own = lock(&line);
        drop(lines);
        let id = own.next;
        own.next += 1;
        if !own.is_running {
            own.is_running = true;
            own.link = Link::Connecting;
            let (speech, line) = (self.speech, line.clone());
            apart(move || run(&speech, &line));
        }
        let link = own.link;
        let joined = own.channels.entry(channel.to_string()).or_default();
        joined.listeners.push((id, on.clone()));
        let last = joined.last.clone();
        drop(own);
        on(Said::State(link));
        if let Some(last) = last {
            on(Said::Data(&last));
        }
        let channel = channel.to_string();
        Following::until(move || {
            let mut own = lock(&line);
            if let Some(left) = own.channels.get_mut(&channel) {
                left.listeners.retain(|(k, _)| *k != id);
                if left.listeners.is_empty() {
                    own.channels.remove(&channel);
                }
            }
        })
    }
}

fn set_link(line: &Mutex<Line>, link: Link) {
    let mut own = lock(line);
    if own.link == link {
        return;
    }
    own.link = link;
    let all: Vec<Heard> = own.channels.values().flat_map(|c| c.listeners.iter().map(|(_, on)| on.clone())).collect();
    drop(own);
    all.iter().for_each(|on| on(Said::State(link)));
}

/// Keeps a line connected until nobody listens to it.
fn run(speech: &Speech, line: &Mutex<Line>) {
    let mut attempt = 0;
    loop {
        set_link(line, Link::Connecting);
        if let Ok(mut socket) = WebSocket::connect(speech.url, &[], CONNECT) {
            set_link(line, Link::Open);
            attempt = 0;
            converse(speech, line, &mut socket);
            socket.close();
        }
        set_link(line, Link::Closed);
        let wait = Duration::from_secs(1 << attempt.min(5)).min(Duration::from_secs(30));
        attempt += 1;
        let until = Instant::now() + wait;
        loop {
            let mut own = lock(line);
            if own.channels.is_empty() {
                own.is_running = false;
                return;
            }
            drop(own);
            if Instant::now() >= until {
                break;
            }
            std::thread::sleep(LOOK);
        }
    }
}

/// Listens until the connection is lost, or nobody has wanted it for a while.
fn converse(speech: &Speech, line: &Mutex<Line>, socket: &mut WebSocket) {
    let mut joined: HashSet<String> = HashSet::new();
    let long_ago = Instant::now().checked_sub(speech.pause).unwrap_or_else(Instant::now);
    let (mut sent, mut heard, mut pinged, mut wanted) = (long_ago, Instant::now(), Instant::now(), Instant::now());
    loop {
        if sent.elapsed() >= speech.pause {
            let own = lock(line);
            let join: Vec<String> = own.channels.keys().filter(|c| !joined.contains(*c)).cloned().collect();
            let leave: Vec<String> = joined.iter().filter(|c| !own.channels.contains_key(*c)).cloned().collect();
            if !own.channels.is_empty() {
                wanted = Instant::now();
            }
            drop(own);
            let is_joining = !join.is_empty();
            let mut change = if is_joining { join } else { leave };
            change.truncate(speech.batch);
            if !change.is_empty() {
                let names: Vec<&str> = change.iter().map(String::as_str).collect();
                for message in (speech.subscribe)(&names, is_joining) {
                    if socket.send(&message).is_err() {
                        return;
                    }
                }
                sent = Instant::now();
            }
            for channel in change {
                if is_joining {
                    joined.insert(channel);
                } else {
                    joined.remove(&channel);
                }
            }
        }
        if pinged.elapsed() >= speech.ping_every {
            pinged = Instant::now();
            if socket.send(speech.ping).is_err() {
                return;
            }
        }
        if heard.elapsed() >= speech.quiet || wanted.elapsed() >= IDLE_CLOSE {
            return;
        }
        match socket.next(LOOK) {
            Ok(Event::Text(text)) => {
                heard = Instant::now();
                if let Ok(message) = Json::parse(&text) {
                    (speech.read)(message).into_iter().for_each(|(channel, data)| tell(speech, line, &channel, data));
                }
            }
            Ok(Event::Binary(_)) => heard = Instant::now(),
            Ok(Event::Quiet) => {}
            Ok(Event::Closed) | Err(_) => return,
        }
    }
}

fn tell(speech: &Speech, line: &Mutex<Line>, channel: &str, data: Json) {
    let mut own = lock(line);
    let Some(joined) = own.channels.get_mut(channel) else {
        return;
    };
    let listeners: Vec<Heard> = joined.listeners.iter().map(|(_, on)| on.clone()).collect();
    if speech.repeats {
        joined.last = Some(data.clone());
    }
    drop(own);
    listeners.iter().for_each(|on| on(Said::Data(&data)));
}
