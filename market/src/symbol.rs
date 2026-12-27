use std::borrow::Cow;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Market {
    Crypto,
    Us,
    Index,
    Spread,
}

pub const CRYPTO: &str = "BINANCE";
pub const INDEX: &str = "INDEX";
pub const SPREAD: &str = "SPREAD";
const PERPETUAL: &str = ".P";

/// An id such as `NASDAQ:AAPL`, taken apart. Without an exchange it is a crypto pair.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Symbol<'a> {
    pub exchange: &'a str,
    pub ticker: Cow<'a, str>,
    pub market: Market,
}

impl Symbol<'_> {
    pub fn read(id: &str) -> Symbol<'_> {
        let (exchange, ticker) = id.split_once(':').unwrap_or((CRYPTO, id));
        let market = match exchange {
            CRYPTO => Market::Crypto,
            INDEX => Market::Index,
            SPREAD => Market::Spread,
            _ => Market::Us,
        };
        let ticker = if market == Market::Spread { without_exchanges(ticker).into() } else { ticker.into() };
        Symbol { exchange, ticker, market }
    }
}

/// `NASDAQ:AAPL/NASDAQ:MSFT` as `AAPL/MSFT`.
fn without_exchanges(formula: &str) -> String {
    let mut out = String::with_capacity(formula.len());
    let mut word = 0;
    for c in formula.chars() {
        let at = out.len();
        if c == ':' && at > word {
            out.truncate(word);
            continue;
        }
        out.push(c);
        if !(c.is_ascii_uppercase() || c == '_') {
            word = out.len();
        }
    }
    out
}

pub fn market_of(id: &str) -> Market {
    Symbol::read(id).market
}

pub fn ticker_of(id: &str) -> Cow<'_, str> {
    Symbol::read(id).ticker
}

pub fn is_perpetual(ticker: &str) -> bool {
    ticker.ends_with(PERPETUAL)
}

/// The pair a perpetual follows, or the pair itself.
pub fn pair_of(ticker: &str) -> &str {
    ticker.strip_suffix(PERPETUAL).unwrap_or(ticker)
}

/// The id with its exchange, which a crypto pair may leave out.
/// What Alpaca's news knows it by: stocks by ticker, coins by their price in dollars (BTCUSDT is BTCUSD).
pub fn news_ticker(id: &str) -> Option<String> {
    let Symbol { market, ticker, .. } = Symbol::read(id);
    match market {
        Market::Us => Some(ticker.to_string()),
        Market::Crypto => {
            let pair = pair_of(&ticker);
            let coin = ["USDT", "USDC", "FDUSD", "USD"].iter().find_map(|quote| pair.strip_suffix(quote));
            coin.filter(|c| !c.is_empty()).map(|c| format!("{c}USD"))
        }
        _ => None,
    }
}

pub fn qualify(id: &str) -> Cow<'_, str> {
    if id.contains(':') { id.into() } else { format!("{CRYPTO}:{id}").into() }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Listing {
    pub id: String,
    pub ticker: String,
    pub exchange: String,
    pub market: Market,
    pub name: Option<String>,
    pub alias: Option<String>,
    pub note: Option<String>,
}
