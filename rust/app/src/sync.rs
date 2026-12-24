//! Keeps settings the same on all of a person's devices, through the server.

use crate::merge::merged_text;
use crate::store::{AUTOSAVE, Entries, SYNC_BASE, SYNC_STATE, Scope, Store, scope_of};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_client::server::Server;
use tickr_client::stream::{ServerStream, Want};
use tickr_feed::time::{after, apart};
use tickr_feed::{Following, lock};

/// Changes that come together are sent together.
const SEND_DELAY: Duration = Duration::from_millis(1500);
const LONGEST_BASE: usize = 256 * 1024;

/// The version last agreed on, and what each entry was then.
#[derive(Clone, Debug, PartialEq)]
pub struct Agreed {
    pub version: f64,
    pub hashes: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Plan {
    pub set: Entries,
    pub remove: Vec<String>,
    /// What to change here. None goes away.
    pub take: BTreeMap<String, Option<String>>,
}

pub fn fingerprint(text: &str) -> String {
    let mut length = 0;
    let hash = text.encode_utf16().fold(0x811c_9dc5_u32, |h, unit| {
        length += 1;
        (h ^ u32::from(unit)).wrapping_mul(0x0100_0193)
    });
    let mut left = hash;
    let mut digits = Vec::new();
    loop {
        digits.push(char::from_digit(left % 36, 36).unwrap_or('0'));
        left /= 36;
        if left == 0 {
            break;
        }
    }
    format!("{}.{length}", digits.iter().rev().collect::<String>())
}

/// What to send and what to take. `entries` is None when the server has nothing newer than what was agreed on.
pub fn plan(local: &Entries, agreed: Option<&Agreed>, entries: Option<&Entries>, bases: &Entries) -> Plan {
    let mut out = Plan::default();
    let is_mine = |key: &String, value: &String| match agreed {
        Some(agreed) => agreed.hashes.get(key) != Some(&fingerprint(value)),
        None => entries.is_none_or(|e| !e.contains_key(key)),
    };
    out.set = local.iter().filter(|(k, v)| is_mine(k, v)).map(|(k, v)| (k.clone(), v.clone())).collect();
    if let Some(agreed) = agreed {
        out.remove = agreed.hashes.keys().filter(|key| !local.contains_key(*key)).cloned().collect();
    }
    let Some(entries) = entries else {
        return out;
    };
    for (key, value) in entries {
        if let Some(own) = out.set.get(key) {
            let base = bases.get(key).filter(|base| value != *base && value != own);
            if let Some(merged) = base.and_then(|base| merged_text(base, own, value)) {
                if local.get(key) != Some(&merged) {
                    out.take.insert(key.clone(), Some(merged.clone()));
                }
                out.set.insert(key.clone(), merged);
            }
        } else if !out.remove.contains(key) && local.get(key) != Some(value) {
            out.take.insert(key.clone(), Some(value.clone()));
        }
    }
    for key in local.keys().filter(|key| !entries.contains_key(*key) && !out.set.contains_key(*key)) {
        if agreed.is_some_and(|agreed| agreed.hashes.contains_key(key)) {
            out.take.insert(key.clone(), None);
        }
    }
    out
}

fn texts(v: &Json) -> Entries {
    v.entries().iter().filter_map(|(key, v)| Some((key.clone(), v.text()?.to_string()))).collect()
}

fn json(entries: &Entries) -> Json {
    Json::Object(entries.iter().map(|(key, v)| (key.clone(), v.as_str().into())).collect())
}

fn read_agreed(store: &Store) -> Option<Agreed> {
    let v = store.read(SYNC_STATE);
    let hashes = v.get("hashes");
    let version = v.get("version").number().filter(|_| matches!(hashes, Json::Object(_)))?;
    Some(Agreed { version, hashes: texts(hashes) })
}

pub enum Synced {
    /// These came from another device.
    Took(Vec<String>),
    /// So many changes wait to be saved by hand.
    Unsaved(usize),
}

type Tell = Box<dyn Fn(Synced) + Send + Sync>;

#[derive(Default)]
struct Own {
    timer: Option<Following>,
    listening: Option<Following>,
}

pub struct SettingsSync {
    store: Store,
    server: Server,
    stream: Arc<ServerStream>,
    tell: Tell,
    /// Rounds go one after another.
    round: Mutex<()>,
    own: Mutex<Own>,
}

impl SettingsSync {
    pub fn new(store: Store, stream: Arc<ServerStream>, server: Server, tell: Tell) -> Arc<SettingsSync> {
        Arc::new(SettingsSync { store, server, stream, tell, round: Mutex::default(), own: Mutex::default() })
    }

    pub fn is_automatic(&self) -> bool {
        self.store.text(AUTOSAVE).as_deref() != Some("0")
    }

    /// Whether the server has answered.
    pub fn is_available(&self) -> bool {
        lock(&self.own).listening.is_some()
    }

    pub fn set_automatic(self: &Arc<Self>, on: bool) {
        self.store.put(AUTOSAVE, if on { "1" } else { "0" }.to_string());
        if on { self.save() } else { self.report() }
    }

    /// Sends and fetches everything now.
    pub fn save(self: &Arc<Self>) {
        self.go(true);
    }

    pub fn catch_up(self: &Arc<Self>) {
        self.go(self.is_automatic());
    }

    /// Something was written that may have to be sent.
    pub fn touched(self: &Arc<Self>) {
        let own = self.clone();
        let next = after(SEND_DELAY, move || if own.is_automatic() { own.save() } else { own.report() });
        let before = lock(&self.own).timer.replace(next);
        drop(before);
    }

    fn go(self: &Arc<Self>, sends: bool) {
        let own = self.clone();
        apart(move || {
            own.run(sends);
        });
    }

    /// One exchange with the server. False when it couldn't be finished.
    pub fn run(self: &Arc<Self>, sends: bool) -> bool {
        let turn = lock(&self.round);
        // Someone else may write at the same moment.
        let took = (0..3).find_map(|_| self.exchange(sends));
        drop(turn);
        let is_done = took.is_some();
        if let Some(took) = took.filter(|t| !t.is_empty()) {
            (self.tell)(Synced::Took(took));
        }
        self.report();
        is_done
    }

    fn report(&self) {
        if self.is_available() {
            (self.tell)(Synced::Unsaved(if self.is_automatic() { 0 } else { self.unsaved() }));
        }
    }

    fn unsaved(&self) -> usize {
        let plan = plan(&self.local(), read_agreed(&self.store).as_ref(), None, &Entries::new());
        plan.set.len() + plan.remove.len()
    }

    fn local(&self) -> Entries {
        self.store.entries(|scope| scope == Scope::Synced)
    }

    fn listen(self: &Arc<Self>) {
        if self.is_available() {
            return;
        }
        let own = Arc::downgrade(self);
        let heard = move |v: &Json| {
            let Some(own) = own.upgrade() else { return };
            if v.get("version").number() != read_agreed(&own.store).map(|a| a.version) {
                own.catch_up();
            }
        };
        let listening = self.stream.listen(vec![Want::Settings], "settings", Arc::new(heard));
        lock(&self.own).listening = Some(listening);
    }

    /// The keys that were taken.
    fn exchange(self: &Arc<Self>, sends: bool) -> Option<Vec<String>> {
        let known = read_agreed(&self.store);
        let since = known.as_ref().map_or(-1.0, |k| k.version);
        let copy = self.server.json(&format!("/api/settings?since={since}")).ok()?;
        let mut version = copy.get("version").number()?;
        let known = known.filter(|k| version >= k.version);
        self.listen();
        let mut local = self.local();
        let bases = texts(&self.store.read(SYNC_BASE));
        let held = Some(copy.get("entries")).filter(|e| matches!(e, Json::Object(_))).map(texts);
        let ours = |e: &Entries| {
            let own = e.iter().filter(|(key, _)| scope_of(key) == Scope::Synced);
            own.map(|(k, v)| (k.clone(), v.clone())).collect::<Entries>()
        };
        let Plan { set, mut remove, take } = plan(&local, known.as_ref(), held.as_ref().map(ours).as_ref(), &bases);
        for key in held.iter().flat_map(|h| h.keys()).filter(|key| scope_of(key) != Scope::Synced) {
            if !remove.contains(key) {
                remove.push(key.clone());
            }
        }
        if sends && !(set.is_empty() && remove.is_empty()) {
            let change = object! { "base" => version, "set" => json(&set), "remove" => remove.clone() };
            version = self.server.send("PUT", "/api/settings", &change).ok()?.get("version").number()?;
        }
        if !self.store.swap(&local, &take) {
            return None;
        }
        for (key, value) in &take {
            match value {
                Some(value) => local.insert(key.clone(), value.clone()),
                None => local.remove(key),
            };
        }
        let mut hashes: BTreeMap<String, String> = local.iter().map(|(k, v)| (k.clone(), fingerprint(v))).collect();
        let unsent: Vec<&String> = if sends { Vec::new() } else { set.keys().chain(&remove).collect() };
        for key in &unsent {
            let before = match &held {
                Some(held) => held.get(*key).map(|v| fingerprint(v)),
                None => known.as_ref().and_then(|k| k.hashes.get(*key).cloned()),
            };
            match before {
                Some(before) => hashes.insert((*key).clone(), before),
                None => hashes.remove(*key),
            };
        }
        let base = |(key, value): (&String, &String)| {
            let base =
                if unsent.contains(&key) { held.as_ref().and_then(|h| h.get(key)).or(bases.get(key))? } else { value };
            (base.len() <= LONGEST_BASE).then(|| (key.clone(), base.clone()))
        };
        self.store.write(SYNC_BASE, &json(&local.iter().filter_map(base).collect()));
        self.store.write(SYNC_STATE, &object! { "version" => version, "hashes" => json(&hashes) });
        Some(take.into_keys().collect())
    }
}
