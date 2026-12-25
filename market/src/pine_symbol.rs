use crate::formula::{Formula, Node, Op};
use crate::indices::{INDICES, IndexInfo, Kind, cot_code};
use crate::symbol::{CRYPTO, INDEX};

const INDEX_PREFIXES: [&str; 22] = [
    "TVC",
    "SP",
    "SPCFD",
    "CBOE",
    "DJ",
    "CRYPTOCAP",
    "FX",
    "FX_IDC",
    "OANDA",
    "FOREXCOM",
    "PEPPERSTONE",
    "CAPITALCOM",
    "ICEUS",
    "ICEEUR",
    "NYMEX",
    "COMEX",
    "CME",
    "CME_MINI",
    "CBOT",
    "FRED",
    "ECONOMICS",
    "INDEX",
];
const CRYPTO_PREFIXES: [&str; 9] =
    ["BINANCE", "BINANCEUS", "COINBASE", "BYBIT", "OKX", "KRAKEN", "BITSTAMP", "BITFINEX", "KUCOIN"];
const US_PREFIXES: [&str; 7] = ["NASDAQ", "NYSE", "AMEX", "ARCA", "NYSEARCA", "BATS", "OTC"];
const QUOTES: [&str; 8] = ["USDT", "USDC", "FDUSD", "BUSD", "TUSD", "BTC", "ETH", "BNB"];

/// TradingView's ECONOMICS series count single units of currency; FRED publishes the same series in millions or more.
const ECONOMICS: [(&str, &str, f64); 4] =
    [("USCBBS", "FEDASSETS", 1e6), ("EUCBBS", "ECBASSETS", 1e6), ("JPCBBS", "BOJASSETS", 1e8), ("USM2", "USM2", 1e9)];

/// One of tickr's symbols, and what makes its price the one a script asked for.
struct Leg {
    id: String,
    unit: Option<f64>,
    inverse: bool,
}

fn index_id(ticker: &str) -> String {
    format!("{INDEX}:{ticker}")
}

fn is_index_prefix(prefix: &str) -> bool {
    prefix == "BIST" || INDEX_PREFIXES.contains(&prefix)
}

fn plain(text: &str) -> String {
    text.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_uppercase()).collect()
}

fn index_named(ticker: &str, broad: bool) -> Option<String> {
    let wanted = plain(ticker);
    let find = |holds: &dyn Fn(&IndexInfo) -> bool| INDICES.iter().find(|i| holds(i));
    find(&|i| plain(i.ticker) == wanted || plain(i.alias) == wanted)
        .or_else(|| find(&|i| broad && i.keywords.iter().any(|k| plain(k) == wanted)))
        .map(IndexInfo::id)
}

/// tickr's symbol for one a Pine script names, which may be a formula.
pub fn pine_symbol(name: &str) -> Option<String> {
    let signs = |c: char| "/*+()-".contains(c);
    if !name.strip_prefix('-').unwrap_or(name).contains(signs) {
        let leg = resolve(name)?;
        if leg.unit.is_none() && !leg.inverse {
            return Some(leg.id);
        }
        let root = in_units(Node::Leg(0), std::slice::from_ref(&leg));
        return Some(Formula { legs: vec![leg.id], root }.id());
    }
    let formula = Formula::read(name)?;
    let legs: Vec<Leg> = formula.legs.iter().map(|leg| resolve(leg)).collect::<Option<_>>()?;
    let root = in_units(formula.root, &legs);
    Some(Formula { legs: legs.into_iter().map(|l| l.id).collect(), root }.id())
}

fn in_units(node: Node, legs: &[Leg]) -> Node {
    let pair = |op: Op, a: Node, b: Node| Node::Pair(op, Box::new(a), Box::new(b));
    match node {
        Node::Number(_) => node,
        Node::Negative(a) => Node::Negative(Box::new(in_units(*a, legs))),
        Node::Pair(op, a, b) => pair(op, in_units(*a, legs), in_units(*b, legs)),
        Node::Leg(i) => {
            let value = if legs[i].inverse { pair(Op::Divide, Node::Number(1.0), node) } else { node };
            match legs[i].unit {
                Some(unit) => pair(Op::Multiply, value, Node::Number(unit)),
                None => value,
            }
        }
    }
}

fn resolve(name: &str) -> Option<Leg> {
    let leg = |id: String| Leg { id, unit: None, inverse: false };
    let text = name.trim().to_uppercase();
    let (prefix, ticker) = text.split_once(':').unwrap_or(("", &text));
    if matches!(prefix, "COT" | "COT2" | "COT3") {
        let cot = format!("{prefix}_{ticker}");
        return cot_code(&cot).is_some().then(|| leg(index_id(&cot)));
    }
    if let Some((_, index, unit)) = ECONOMICS.iter().find(|e| prefix == "ECONOMICS" && e.0 == ticker) {
        return Some(Leg { unit: Some(*unit), ..leg(index_id(index)) });
    }
    let fred = INDICES.iter().find(|i| prefix == "FRED" && i.daily == Some(ticker));
    if let Some(id) = fred.map(IndexInfo::id).or_else(|| resolve_one(prefix, ticker)) {
        return Some(leg(id));
    }
    // TradingView quotes every currency pair both ways; tickr charts each one way round.
    if ticker.len() != 6 || !ticker.bytes().all(|b| b.is_ascii_uppercase()) {
        return None;
    }
    let turned = format!("{}{}", &ticker[3..], &ticker[..3]);
    let info = INDICES.iter().find(|i| i.kind == Kind::Forex && i.ticker == turned)?;
    (prefix.is_empty() || is_index_prefix(prefix)).then(|| Leg { inverse: true, ..leg(info.id()) })
}

fn has_quote(ticker: &str) -> bool {
    let pair = ticker.strip_suffix(".P").unwrap_or(ticker);
    QUOTES.iter().any(|quote| pair.ends_with(quote))
}

/// `BTCUSD` as Binance's `BTCUSDT`.
fn in_tether(ticker: &str) -> String {
    let (pair, perpetual) = ticker.strip_suffix(".P").map_or((ticker, ""), |pair| (pair, ".P"));
    if pair.ends_with("USD") && !has_quote(ticker) { format!("{pair}T{perpetual}") } else { ticker.to_string() }
}

fn resolve_one(prefix: &str, ticker: &str) -> Option<String> {
    if ticker.is_empty() || ticker.contains(|c: char| c.is_whitespace() || "/*+()-".contains(c)) {
        return None;
    }
    let korean = prefix.is_empty() || prefix == "KRX" || is_index_prefix(prefix);
    match ticker {
        "KOSPI200" if korean => return Some(index_id("KS200")),
        // The composite, which tickr has no data for: KOSPI 200's prices would be another index's.
        "KOSPI" if korean => return None,
        _ => {}
    }
    if CRYPTO_PREFIXES.contains(&prefix) {
        return Some(format!("{CRYPTO}:{}", in_tether(ticker)));
    }
    if is_index_prefix(prefix) {
        return index_named(ticker, true);
    }
    if US_PREFIXES.contains(&prefix) {
        // NASDAQ:NDX and the like are the indices themselves; NYSE:GOLD is Barrick, not gold.
        let index = INDICES.iter().find(|i| i.kind == Kind::Index && i.ticker == ticker);
        let exchange = if prefix == "NYSEARCA" { "ARCA" } else { prefix };
        return Some(index.map_or_else(|| format!("{exchange}:{ticker}"), IndexInfo::id));
    }
    if !prefix.is_empty() {
        return None;
    }
    index_named(ticker, false).or_else(|| {
        let exchange = if has_quote(ticker) && ticker.len() > 5 { CRYPTO } else { "NASDAQ" };
        Some(format!("{exchange}:{ticker}"))
    })
}
