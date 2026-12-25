use crate::file::JsonFile;
use crate::settings::{MAX_BODY, Settings};
use crate::web::{Board, Reply, ok, refuse, wrong_method};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::lock;
use tickr_net::encode::uuid;
use tickr_net::server::{Asked, HttpError};
use tickr_shared::settings::SettingsChange;
use tickr_shared::trades::{Portfolio, Trade, TradeChange, TradeCopy};

/// Where trades were kept before they had a file of their own.
const OLD_KEY: &str = "tickr:portfolio:trades:v1";

type Listener = Box<dyn Fn(&TradeCopy) + Send + Sync>;

pub struct Trades {
    copy: Mutex<TradeCopy>,
    file: JsonFile,
    pub board: Board,
    listener: Mutex<Option<Listener>>,
}

impl Trades {
    pub fn new(data: &Path, settings: &Settings) -> Arc<Trades> {
        let file = JsonFile::new(data, "trades.json");
        let copy = match file.read() {
            Some(saved) => Trades::from_file(&saved, &file),
            None => Trades::from_settings(settings, &file),
        };
        let (board, listener) = (Board::default(), Mutex::default());
        Arc::new(Trades { copy: Mutex::new(copy), file, board, listener })
    }

    fn from_file(saved: &Json, file: &JsonFile) -> TradeCopy {
        let is_named = saved.get("store").text().is_some_and(|s| !s.is_empty());
        let mut whole = saved.clone();
        if !is_named {
            whole.set("store", uuid());
        }
        let copy = TradeCopy::read(&whole).unwrap_or_else(|| {
            eprintln!("[data] trades.json holds something unreadable; {}", file.keep_copy("invalid"));
            // Everything in it that can be read is worth more than starting again.
            let rows = saved.get("trades").list().iter().filter_map(Trade::read).collect();
            let portfolios = saved.get("portfolios").list().iter().filter_map(Portfolio::read).collect();
            let version = saved.get("version").number().unwrap_or(1.0) as u64;
            TradeCopy { store: uuid(), version, trades: rows, portfolios: Some(portfolios), ..TradeCopy::default() }
        });
        if !is_named {
            file.write(&copy.json());
        }
        copy
    }

    fn from_settings(settings: &Settings, file: &JsonFile) -> TradeCopy {
        let mut copy = TradeCopy { store: uuid(), ..TradeCopy::default() };
        let now = settings.current();
        if !now.entries.iter().any(|(key, _)| key == OLD_KEY) {
            return copy;
        }
        let rows = settings.entry(OLD_KEY).unwrap_or_default();
        copy.version = 1;
        copy.trades = rows.list().iter().filter_map(Trade::read).collect();
        file.write(&copy.json());
        settings.change(SettingsChange { base: now.version, set: Vec::new(), remove: vec![OLD_KEY.to_string()] });
        copy
    }

    pub fn current(&self) -> TradeCopy {
        lock(&self.copy).clone()
    }

    /// Calls this with every new version.
    pub fn listen(&self, listener: impl Fn(&TradeCopy) + Send + Sync + 'static) {
        *lock(&self.listener) = Some(Box::new(listener));
    }

    /// Which version is here, for those who are to fetch it when theirs is older.
    pub fn mark(copy: &TradeCopy) -> Json {
        object! { "version" => copy.version as f64, "store" => copy.store.as_str() }
    }

    pub fn change(&self, change: TradeChange) -> Result<TradeCopy, HttpError> {
        let mut copy = lock(&self.copy);
        let mut next = copy.clone();
        next.apply(change);
        let failed = |e: std::io::Error| HttpError::new(502, e.to_string());
        self.file.save(&next.json()).map_err(failed)?;
        *copy = next.clone();
        drop(copy);
        self.board.tell("ledger", &Trades::mark(&next));
        if let Some(listener) = &*lock(&self.listener) {
            listener(&next);
        }
        Ok(next)
    }

    pub fn answer(&self, asked: &mut Asked) -> Reply {
        match asked.method.as_str() {
            "GET" => ok(self.current().json()),
            "POST" => match TradeChange::read(&asked.json(MAX_BODY)?) {
                Some(change) => ok(self.change(change)?.json()),
                None => refuse(400, "Invalid trade change"),
            },
            _ => wrong_method(),
        }
    }
}
