use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StockConfig {
    pub key: String,
    pub secret: String,
    /// Whether the plan sees the whole market live, rather than one exchange.
    pub is_sip: bool,
    pub trading_url: String,
    pub stream_limit: usize,
}

pub const DATA_URL: &str = "https://data.alpaca.markets";

impl StockConfig {
    pub fn feed(&self) -> &'static str {
        if self.is_sip { "sip" } else { "iex" }
    }

    pub fn stream_url(&self) -> String {
        format!("wss://stream.data.alpaca.markets/v2/{}", self.feed())
    }
}

/// The environment, with what `.env.local` and `.env` add to it.
#[derive(Clone, Debug, Default)]
pub struct Env(HashMap<String, String>);

fn unquoted(value: &str) -> String {
    for quote in ['"', '\'', '`'] {
        if let Some((inside, _)) = value.strip_prefix(quote).and_then(|rest| rest.split_once(quote)) {
            return if quote == '"' { inside.replace("\\n", "\n") } else { inside.to_string() };
        }
    }
    value.split('#').next().unwrap_or("").trim().to_string()
}

impl Env {
    pub fn load(folder: &Path) -> Env {
        let mut all: HashMap<String, String> = std::env::vars().collect();
        for name in [".env.local", ".env"] {
            let text = std::fs::read_to_string(folder.join(name)).unwrap_or_default();
            for line in text.lines().map(str::trim).filter(|l| !l.starts_with('#')) {
                let line = line.strip_prefix("export ").unwrap_or(line);
                if let Some((key, value)) = line.split_once('=') {
                    all.entry(key.trim().to_string()).or_insert_with(|| unquoted(value.trim()));
                }
            }
        }
        Env(all)
    }

    pub fn of(pairs: &[(&str, &str)]) -> Env {
        Env(pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
    }

    /// None for one that is blank.
    pub fn get(&self, key: &str) -> Option<&str> {
        self.0.get(key).map(|v| v.trim()).filter(|v| !v.is_empty())
    }

    pub fn stocks(&self) -> Option<StockConfig> {
        let is_sip = self.get("ALPACA_FEED") == Some("sip");
        let limit = self.get("ALPACA_STREAM_LIMIT").and_then(|v| v.parse().ok()).filter(|n| *n > 0);
        Some(StockConfig {
            key: self.get("ALPACA_KEY_ID")?.to_string(),
            secret: self.get("ALPACA_SECRET_KEY")?.to_string(),
            is_sip,
            trading_url: self.get("ALPACA_TRADING_URL").unwrap_or("https://paper-api.alpaca.markets").to_string(),
            stream_limit: limit.unwrap_or(if is_sip { 10_000 } else { 30 }),
        })
    }
}

#[derive(Clone, Debug)]
pub struct Options {
    pub stocks: Option<StockConfig>,
    pub data: PathBuf,
    /// Where keys pasted into the app are kept.
    pub env_file: PathBuf,
    pub push_contact: Option<String>,
    pub public_url: Option<String>,
    /// SEC EDGAR asks every client for an address it can reach whoever runs it at.
    pub sec_contact: Option<String>,
    pub version: String,
}

impl Options {
    pub fn of(env: &Env, home: &Path) -> Options {
        let text = |key: &str| env.get(key).map(str::to_string);
        Options {
            stocks: env.stocks(),
            data: home.join(env.get("TICKR_DATA_DIR").unwrap_or("data")),
            env_file: home.join(".env.local"),
            push_contact: text("TICKR_PUSH_CONTACT"),
            public_url: text("TICKR_PUBLIC_URL"),
            sec_contact: text("TICKR_SEC_CONTACT").or_else(|| text("TICKR_PUSH_CONTACT")),
            version: env!("CARGO_PKG_VERSION").to_string(),
        }
    }
}
