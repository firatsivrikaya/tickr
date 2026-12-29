//! What the app remembers: JSON by key, as today's app keeps it in a browser, in one file.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tickr_base::json::Json;
use tickr_feed::lock;

pub const SETTINGS: &str = "tickr:settings:v2";
pub const LEGACY_SETTINGS: &str = "tickr:settings:v1";
pub const FLAGS: &str = "tickr:flags:v1";
pub const LAYOUTS: &str = "tickr:layouts:v1";
pub const TEMPLATES: &str = "tickr:indicator-templates:v1";
pub const SCRIPTS: &str = "tickr:scripts:v1";
pub const STRATEGIES: &str = "tickr:strategies:v1";
pub const SCREENER: &str = "tickr:screener:v1";
pub const HOLDINGS_ORDER: &str = "tickr:portfolio:order";
pub const LEGACY_HOLDINGS: &str = "tickr:portfolio:v1";

pub const CHART: &str = "tickr-chart";
pub const CHART_TAB: &str = "tickr:chart-tab:view";
pub const TRADE_TAB: &str = "tickr:trade:view";
pub const ON_CHART_FOLDED: &str = "tickr:indicators:on-chart-folded";
pub const STRATEGY_FOLDED: &str = "tickr:strategy-folded";
pub const WATCHLIST_SORT: &str = "tickr:watchlist:sort";
pub const SCREENER_CHARTS: &str = "tickr:screener:charts";
pub const INFO_VIEW: &str = "tickr:info:view";
pub const STATEMENT: &str = "tickr:portfolio:statement";
pub const GAIN_VIEW: &str = "tickr:portfolio:gain-view";
pub const PORTFOLIO_RANGE: &str = "tickr:portfolio:range";
pub const PORTFOLIO_PERIOD: &str = "tickr:portfolio:period";
pub const PORTFOLIO_CHART: &str = "tickr:portfolio:chart";
pub const PORTFOLIO_BENCHMARK: &str = "tickr:portfolio:benchmark";
pub const PORTFOLIO_COLLAPSED: &str = "tickr:portfolio:collapsed";
pub const PERFORMANCE: &str = "tickr:performance";
pub const LIST_NEWS: &str = "tickr:list-news";
pub const COMPARE_COMPANIES: &str = "tickr:compare-companies";
pub const JOURNAL_BY: &str = "tickr:journal:by";
pub const HOLDINGS_SORT: &str = "tickr:portfolio:sort";
pub const PORTFOLIO_SHOWN: &str = "tickr:portfolio:shown";

pub const ALERTS: &str = "tickr:alerts:v1";
pub const ALERT_LOG: &str = "tickr:alert-log:v1";
pub const TRADES: &str = "tickr:trades:v1";
pub const PORTFOLIOS: &str = "tickr-portfolios";

pub const SYNC_STATE: &str = "tickr-sync";
pub const SYNC_BASE: &str = "tickr-sync-base";
pub const AUTOSAVE: &str = "tickr-autosave";
pub const TRADES_OUTBOX: &str = "tickr-trades-outbox";
pub const PORTFOLIOS_OUTBOX: &str = "tickr-portfolios-outbox";
pub const TRADES_STORE: &str = "tickr-trades-store";
pub const TRADES_VERSION: &str = "tickr-trades-version";
pub const RESTORE_UNDO: &str = "tickr-restore-undo";

pub const CALENDAR: &str = "tickr-us-calendar";
pub const WATCHLIST_PRICES: &str = "tickr-watchlist-prices";
pub const WATCHLIST_FUNDAMENTALS: &str = "tickr-watchlist-fundamentals";
pub const STOCK_CALENDAR: &str = "tickr-stock-calendar";
pub const SPLITS: &str = "tickr-portfolio-splits";
pub const PORTFOLIO_HISTORY: &str = "tickr:portfolio:history";
pub const WINDOW: &str = "tickr-window";
/// There until what the browser remembers was taken over.
pub const MOVING: &str = "tickr-moving";

/// Whose something remembered is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    /// The person's, on every device.
    Synced,
    /// This device's.
    Local,
    /// The server's, kept here to show before it answers.
    Copy,
    /// Where an exchange with the server stands.
    State,
    /// Loaded again when it is gone.
    Cache,
}

const LOCAL: [&str; 22] = [
    LIST_NEWS,
    COMPARE_COMPANIES,
    PERFORMANCE,
    CHART,
    INFO_VIEW,
    CHART_TAB,
    TRADE_TAB,
    ON_CHART_FOLDED,
    STRATEGY_FOLDED,
    WATCHLIST_SORT,
    SCREENER_CHARTS,
    STATEMENT,
    GAIN_VIEW,
    PORTFOLIO_RANGE,
    PORTFOLIO_PERIOD,
    PORTFOLIO_CHART,
    PORTFOLIO_BENCHMARK,
    PORTFOLIO_COLLAPSED,
    JOURNAL_BY,
    HOLDINGS_SORT,
    PORTFOLIO_SHOWN,
    WINDOW,
];

/// One that begins with `tickr:` and isn't known may be on the server from another version, so it is carried along.
pub fn scope_of(key: &str) -> Scope {
    match key {
        ALERTS | ALERT_LOG | TRADES | PORTFOLIOS => Scope::Copy,
        "tickr:alerts:migrated" => Scope::State,
        CALENDAR | WATCHLIST_PRICES | WATCHLIST_FUNDAMENTALS | STOCK_CALENDAR | SPLITS | PORTFOLIO_HISTORY => {
            Scope::Cache
        }
        _ if LOCAL.contains(&key) => Scope::Local,
        _ if key.starts_with("tickr:") => Scope::Synced,
        _ => Scope::State,
    }
}

pub fn drawings_key(symbol: &str) -> String {
    format!("tickr:drawings:v1:{symbol}")
}

pub fn note_key(symbol: &str) -> String {
    format!("tickr:note:v1:{symbol}")
}

pub fn groups_key(symbol: &str) -> String {
    format!("tickr:drawing-groups:v1:{symbol}")
}

pub type Entries = BTreeMap<String, String>;

#[derive(Default)]
struct Own {
    entries: Entries,
    /// Counts changes, and how many of them are in the file.
    changes: u64,
    saved: u64,
}

/// Shared by all that remember something. Reading and writing is in memory; `save` puts it in the file.
#[derive(Clone)]
pub struct Store {
    path: Arc<PathBuf>,
    own: Arc<Mutex<Own>>,
}

fn read_file(path: &Path) -> Option<Entries> {
    let Json::Object(all) = Json::parse(&std::fs::read_to_string(path).ok()?).ok()? else {
        return None;
    };
    Some(all.into_iter().filter_map(|(key, v)| Some((key, v.text()?.to_string()))).collect())
}

impl Store {
    /// A file that can't be read is set aside, not written over.
    pub fn open(path: &Path) -> Store {
        let entries = read_file(path).unwrap_or_else(|| {
            if path.exists() {
                let _ = std::fs::rename(path, path.with_extension("broken.json"));
            }
            Entries::new()
        });
        Store { path: Arc::new(path.to_path_buf()), own: Arc::new(Mutex::new(Own { entries, ..Own::default() })) }
    }

    pub fn text(&self, key: &str) -> Option<String> {
        lock(&self.own).entries.get(key).cloned()
    }

    pub fn read(&self, key: &str) -> Json {
        self.text(key).and_then(|text| Json::parse(&text).ok()).unwrap_or_default()
    }

    /// Whether it changed anything.
    pub fn put(&self, key: &str, text: String) -> bool {
        let mut own = lock(&self.own);
        if own.entries.get(key) == Some(&text) {
            return false;
        }
        own.entries.insert(key.to_string(), text);
        own.changes += 1;
        true
    }

    pub fn write(&self, key: &str, value: &Json) -> bool {
        self.put(key, value.to_string())
    }

    pub fn remove(&self, key: &str) {
        let mut own = lock(&self.own);
        if own.entries.remove(key).is_some() {
            own.changes += 1;
        }
    }

    pub fn entries(&self, wants: impl Fn(Scope) -> bool) -> Entries {
        let own = lock(&self.own);
        own.entries.iter().filter(|(key, _)| wants(scope_of(key))).map(|(k, v)| (k.clone(), v.clone())).collect()
    }

    /// Puts in what came from elsewhere, unless one of these was changed since it was `seen`.
    pub fn swap(&self, seen: &Entries, take: &BTreeMap<String, Option<String>>) -> bool {
        let mut own = lock(&self.own);
        if take.keys().any(|key| own.entries.get(key) != seen.get(key)) {
            return false;
        }
        for (key, value) in take {
            match value {
                Some(value) => own.entries.insert(key.clone(), value.clone()),
                None => own.entries.remove(key),
            };
            own.changes += 1;
        }
        true
    }

    pub fn is_stale(&self) -> bool {
        let own = lock(&self.own);
        own.changes != own.saved
    }

    /// Writes everything to the file, first beside it so that it is never half there.
    pub fn save(&self) -> std::io::Result<()> {
        let (text, changes) = {
            let own = lock(&self.own);
            let all = own.entries.iter().map(|(key, v)| (key.clone(), v.as_str().into())).collect();
            (Json::Object(all).to_string(), own.changes)
        };
        if let Some(folder) = self.path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let beside = self.path.with_extension("new.json");
        std::fs::write(&beside, text)?;
        std::fs::rename(beside, &*self.path)?;
        lock(&self.own).saved = changes;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_is_there_again_after_opening() {
        let path = std::env::temp_dir().join(format!("tickr-store-{}.json", std::process::id()));
        let store = Store::open(&path);
        assert!(store.put(FLAGS, r#"{"a":1}"#.to_string()) && !store.put(FLAGS, r#"{"a":1}"#.to_string()));
        store.save().expect("a file");
        assert!(!store.is_stale());
        assert_eq!(Store::open(&path).read(FLAGS).get("a").number(), Some(1.0));
        std::fs::write(&path, "{half").expect("a broken file");
        assert_eq!(Store::open(&path).text(FLAGS), None);
        assert!(path.with_extension("broken.json").exists());
        std::fs::remove_file(path.with_extension("broken.json")).expect("no file any more");
    }

    #[test]
    fn unknown_keys_of_ours_are_carried_along() {
        assert_eq!(scope_of(&drawings_key("NASDAQ:AAPL")), Scope::Synced);
        assert_eq!(scope_of("tickr:from-later"), Scope::Synced);
        assert_eq!(scope_of("other"), Scope::State);
        assert_eq!(scope_of(PORTFOLIO_HISTORY), Scope::Cache);
    }
}
