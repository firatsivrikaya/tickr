use crate::formula::Formula;
use crate::hours::{BRENT, EQUITY_FUTURES, FOREX, FUTURES, Hours};
use crate::symbol::{INDEX, Listing, Market, Symbol, ticker_of};
use tickr_base::date::{DAY, Time};
use tickr_base::interval::Zone;
use tickr_base::session::new_york_day;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Index,
    Fund,
    Commodity,
    Forex,
    Rate,
    Crypto,
    Economy,
}

#[derive(Clone, Copy, Debug)]
pub struct IndexInfo {
    pub ticker: &'static str,
    pub alias: &'static str,
    pub name: &'static str,
    pub kind: Kind,
    pub keywords: &'static [&'static str],
    /// The Hyperliquid perpetual that follows it.
    pub perp: Option<&'static str>,
    /// The fund that follows it, and what its price is multiplied by.
    pub etf: Option<(&'static str, f64)>,
    /// Its daily series, FRED's unless another source is named before a colon.
    pub daily: Option<&'static str>,
    /// The CFTC's code for its future.
    pub cftc: Option<&'static str>,
    pub monthly: bool,
}

/// The CFTC code in a Commitments of Traders ticker, written `COT<report>_<code>_<F|FO>_<metric>`, where the report is
/// nothing (Legacy), 2 (Disaggregated) or 3 (Financial). The server knows which column each names.
pub fn cot_code(ticker: &str) -> Option<&str> {
    let (report, rest) = ticker.split_once('_')?;
    let (code, rest) = rest.split_once('_')?;
    let (scope, metric) = rest.split_once('_')?;
    let capital = |b: u8| b.is_ascii_uppercase() || b.is_ascii_digit();
    let holds = matches!(report, "COT" | "COT2" | "COT3")
        && code.len() == 6
        && code.bytes().all(capital)
        && matches!(scope, "F" | "FO")
        && !metric.is_empty()
        && metric.bytes().all(|b| capital(b) || b == b'_');
    holds.then_some(code)
}

pub fn index_info(id: &str) -> Option<&'static IndexInfo> {
    let symbol = Symbol::read(id);
    if symbol.market != Market::Index {
        return None;
    }
    INDICES.iter().find(|i| i.ticker == symbol.ticker)
}

/// The daily series behind a symbol.
pub fn daily_series(id: &str) -> Option<String> {
    let known = index_info(id).and_then(|i| i.daily).map(str::to_string);
    known.or_else(|| {
        let symbol = Symbol::read(id);
        (symbol.market == Market::Index && cot_code(&symbol.ticker).is_some()).then(|| format!("cot:{}", symbol.ticker))
    })
}

pub fn cftc_code(id: &str) -> Option<String> {
    let known = index_info(id).and_then(|i| i.cftc);
    known.map(str::to_string).or_else(|| cot_code(&ticker_of(id)).map(str::to_string))
}

pub fn index_hours(id: &str) -> Option<Hours> {
    let info = index_info(id).filter(|i| i.perp.is_some())?;
    Some(match (info.ticker, info.kind) {
        ("NDX" | "SPX", _) => EQUITY_FUTURES,
        ("BRENT", _) => BRENT,
        ("N225", _) | (_, Kind::Commodity) => FUTURES,
        (_, Kind::Forex) => FOREX,
        _ => return None,
    })
}

fn source_of(series: &str) -> &'static str {
    match series.split_once(':').map(|(source, _)| source) {
        Some("bist" | "bistfund") => "Borsa Istanbul",
        Some("cboe") => "Cboe",
        Some("cot") => "CFTC",
        Some("ecb") => "ECB rates",
        Some("ounce") => "ETF ounce price",
        _ => "FRED",
    }
}

/// Who publishes a symbol's daily bars.
pub fn index_source(id: &str) -> &'static str {
    daily_series(id).map_or("Daily", |series| source_of(&series))
}

pub fn market_zone(id: &str) -> Zone {
    match Symbol::read(id).market {
        Market::Us => Zone::NewYork,
        Market::Index if index_info(id).is_some_and(|i| i.etf.is_some()) => Zone::NewYork,
        Market::Spread => {
            let legs = Formula::of(id).map(|f| f.legs).unwrap_or_default();
            let all_new_york = !legs.is_empty() && legs.iter().all(|leg| market_zone(leg) == Zone::NewYork);
            if all_new_york { Zone::NewYork } else { Zone::Utc }
        }
        _ => Zone::Utc,
    }
}

/// Which trading day a moment belongs to, in days since 1970.
pub fn market_day(id: &str, t: Time) -> i64 {
    match (index_hours(id), market_zone(id)) {
        (Some(hours), _) => hours.trading_day(t),
        (None, Zone::NewYork) => new_york_day(t),
        (None, Zone::Utc) => t.div_euclid(DAY),
    }
}

impl IndexInfo {
    pub fn id(&self) -> String {
        format!("{INDEX}:{}", self.ticker)
    }

    fn source(&self) -> &'static str {
        self.daily.map_or("FRED", source_of)
    }

    pub fn note(&self) -> String {
        match self {
            IndexInfo { perp: Some(_), .. } => "Perp proxy".to_string(),
            IndexInfo { etf: Some(_), .. } => "ETF-based".to_string(),
            IndexInfo { monthly: true, .. } => "Monthly, FRED".to_string(),
            _ => format!("Daily, {}", self.source()),
        }
    }

    pub fn listing(&self) -> Listing {
        let source = match self {
            IndexInfo { etf: Some((fund, scale)), .. } => format!("≈ {} × {scale}", ticker_of(fund)),
            IndexInfo { perp: Some(_), daily: Some(_), .. } => format!("live perp, {} history", self.source()),
            IndexInfo { perp: Some(_), .. } => "live perp".to_string(),
            IndexInfo { monthly: true, .. } => "monthly, FRED".to_string(),
            _ => format!("daily, {}", self.source()),
        };
        Listing {
            id: self.id(),
            ticker: self.ticker.to_string(),
            exchange: INDEX.to_string(),
            market: Market::Index,
            name: Some(format!("{} · {source}", self.name)),
            alias: Some(self.alias.to_string()),
            note: Some(self.note()),
        }
    }
}

fn plain(text: &str) -> String {
    text.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_lowercase()).collect()
}

pub fn search_indices(query: &str) -> Vec<Listing> {
    let query = plain(query);
    if query.is_empty() {
        return Vec::new();
    }
    let found = |i: &&IndexInfo| {
        let names = [i.ticker, i.alias, i.name].into_iter().chain(i.name.split(' ')).chain(i.keywords.iter().copied());
        names.into_iter().any(|name| plain(name).starts_with(&query))
    };
    INDICES.iter().filter(found).map(IndexInfo::listing).collect()
}

pub static INDICES: &[IndexInfo] = &[
    IndexInfo {
        ticker: "NDX",
        alias: "US100",
        name: "Nasdaq 100",
        kind: Kind::Index,
        keywords: &[],
        perp: Some("xyz:XYZ100"),
        etf: None,
        daily: Some("NASDAQ100"),
        cftc: Some("209742"),
        monthly: false,
    },
    IndexInfo {
        ticker: "SPX",
        alias: "US500",
        name: "S&P 500",
        kind: Kind::Index,
        keywords: &["spx500"],
        perp: Some("xyz:SP500"),
        etf: None,
        daily: Some("SP500"),
        cftc: Some("13874A"),
        monthly: false,
    },
    IndexInfo {
        ticker: "XU100",
        alias: "BIST100",
        name: "BIST 100",
        kind: Kind::Index,
        keywords: &["bist", "borsa", "istanbul", "turkey", "turkiye", "xu100"],
        perp: None,
        etf: None,
        daily: Some("bist:XU100"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "XU100USD",
        alias: "BIST100USD",
        name: "BIST 100 in dollars",
        kind: Kind::Index,
        keywords: &["bist", "borsa", "istanbul", "turkey", "turkiye", "dolar", "dollar"],
        perp: None,
        etf: None,
        daily: Some("bist:XU100USD"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "ZPX30",
        alias: "ZPX30",
        name: "Ziraat Portföy BIST 30 ETF",
        kind: Kind::Fund,
        keywords: &["bist", "bist30", "borsa", "istanbul", "turkey", "turkiye", "ziraat", "etf", "fon"],
        perp: None,
        etf: None,
        daily: Some("bistfund:ZPX30"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "DJI",
        alias: "US30",
        name: "Dow Jones Industrial Average",
        kind: Kind::Index,
        keywords: &[],
        perp: None,
        etf: Some(("ARCA:DIA", 100.0)),
        daily: None,
        cftc: Some("124603"),
        monthly: false,
    },
    IndexInfo {
        ticker: "RUT",
        alias: "US2000",
        name: "Russell 2000",
        kind: Kind::Index,
        keywords: &[],
        perp: None,
        etf: Some(("ARCA:IWM", 10.0)),
        daily: None,
        cftc: Some("239742"),
        monthly: false,
    },
    IndexInfo {
        ticker: "N225",
        alias: "JP225",
        name: "Nikkei 225",
        kind: Kind::Index,
        keywords: &[],
        perp: Some("xyz:JP225"),
        etf: None,
        daily: Some("NIKKEI225"),
        cftc: Some("240741"),
        monthly: false,
    },
    IndexInfo {
        ticker: "KS200",
        alias: "KR200",
        name: "KOSPI 200",
        kind: Kind::Index,
        keywords: &["kospi", "korea"],
        perp: Some("xyz:KR200"),
        etf: None,
        daily: None,
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "VIX",
        alias: "VIX",
        name: "Cboe Volatility Index",
        kind: Kind::Index,
        keywords: &["volatility", "fear"],
        perp: None,
        etf: None,
        daily: Some("cboe:VIX"),
        cftc: Some("1170E1"),
        monthly: false,
    },
    IndexInfo {
        ticker: "DXY",
        alias: "DXY",
        name: "US Dollar Index",
        kind: Kind::Forex,
        keywords: &["dollar", "dolar", "usdx"],
        perp: None,
        etf: None,
        daily: Some("ecb:DXY"),
        cftc: Some("098662"),
        monthly: false,
    },
    IndexInfo {
        ticker: "BRENT",
        alias: "BRENT",
        name: "Brent crude oil",
        kind: Kind::Commodity,
        keywords: &["ukoil", "oil", "petrol", "crude"],
        perp: Some("xyz:BRENTOIL"),
        etf: None,
        daily: Some("DCOILBRENTEU"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "WTI",
        alias: "WTI",
        name: "WTI crude oil",
        kind: Kind::Commodity,
        keywords: &["usoil", "oil", "petrol", "crude"],
        perp: Some("xyz:CL"),
        etf: None,
        daily: Some("DCOILWTICO"),
        cftc: Some("067651"),
        monthly: false,
    },
    IndexInfo {
        ticker: "HEATOIL",
        alias: "HEATOIL",
        name: "Heating oil",
        kind: Kind::Commodity,
        keywords: &["diesel", "ulsd"],
        perp: Some("xyz:HO"),
        etf: None,
        daily: Some("DHOILNYH"),
        cftc: Some("022651"),
        monthly: false,
    },
    IndexInfo {
        ticker: "NATGAS",
        alias: "NATGAS",
        name: "Natural gas",
        kind: Kind::Commodity,
        keywords: &["gas", "ngas"],
        perp: Some("xyz:NATGAS"),
        etf: None,
        daily: Some("DHHNGSP"),
        cftc: Some("023651"),
        monthly: false,
    },
    IndexInfo {
        ticker: "GOLD",
        alias: "GOLD",
        name: "Gold",
        kind: Kind::Commodity,
        keywords: &["xauusd", "xau", "altin"],
        perp: Some("xyz:GOLD"),
        etf: None,
        daily: Some("ounce:GOLD"),
        cftc: Some("088691"),
        monthly: false,
    },
    IndexInfo {
        ticker: "SILVER",
        alias: "SILVER",
        name: "Silver",
        kind: Kind::Commodity,
        keywords: &["xagusd", "xag", "gumus"],
        perp: Some("xyz:SILVER"),
        etf: None,
        daily: Some("ounce:SILVER"),
        cftc: Some("084691"),
        monthly: false,
    },
    IndexInfo {
        ticker: "PLATINUM",
        alias: "PLATINUM",
        name: "Platinum",
        kind: Kind::Commodity,
        keywords: &["xptusd", "xpt", "platin"],
        perp: Some("xyz:PLATINUM"),
        etf: None,
        daily: None,
        cftc: Some("076651"),
        monthly: false,
    },
    IndexInfo {
        ticker: "PALLADIUM",
        alias: "PALLADIUM",
        name: "Palladium",
        kind: Kind::Commodity,
        keywords: &["xpdusd", "xpd"],
        perp: Some("xyz:PALLADIUM"),
        etf: None,
        daily: None,
        cftc: Some("075651"),
        monthly: false,
    },
    IndexInfo {
        ticker: "COPPER",
        alias: "COPPER",
        name: "Copper",
        kind: Kind::Commodity,
        keywords: &["bakir"],
        perp: Some("xyz:COPPER"),
        etf: None,
        daily: None,
        cftc: Some("085692"),
        monthly: false,
    },
    IndexInfo {
        ticker: "EURUSD",
        alias: "EURUSD",
        name: "Euro / US dollar",
        kind: Kind::Forex,
        keywords: &["eur", "euro", "fx", "forex"],
        perp: Some("xyz:EUR"),
        etf: None,
        daily: Some("DEXUSEU"),
        cftc: Some("099741"),
        monthly: false,
    },
    IndexInfo {
        ticker: "GBPUSD",
        alias: "GBPUSD",
        name: "British pound / US dollar",
        kind: Kind::Forex,
        keywords: &["gbp", "cable", "sterling", "fx", "forex"],
        perp: Some("xyz:GBP"),
        etf: None,
        daily: Some("DEXUSUK"),
        cftc: Some("096742"),
        monthly: false,
    },
    IndexInfo {
        ticker: "USDJPY",
        alias: "USDJPY",
        name: "US dollar / Japanese yen",
        kind: Kind::Forex,
        keywords: &["jpy", "yen", "fx", "forex"],
        perp: Some("xyz:JPY"),
        etf: None,
        daily: Some("DEXJPUS"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "USDKRW",
        alias: "USDKRW",
        name: "US dollar / South Korean won",
        kind: Kind::Forex,
        keywords: &["krw", "won", "korea", "fx", "forex"],
        perp: None,
        etf: None,
        daily: Some("ecb:USDKRW"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "US02Y",
        alias: "US02Y",
        name: "US 2-year Treasury yield",
        kind: Kind::Rate,
        keywords: &["treasury", "bond", "yield", "rates", "tahvil"],
        perp: Some("para:2Y"),
        etf: None,
        daily: Some("DGS2"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "US10Y",
        alias: "US10Y",
        name: "US 10-year Treasury yield",
        kind: Kind::Rate,
        keywords: &["tnx", "treasury", "bond", "yield", "rates", "tahvil"],
        perp: Some("para:10Y"),
        etf: None,
        daily: Some("DGS10"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "US30Y",
        alias: "US30Y",
        name: "US 30-year Treasury yield",
        kind: Kind::Rate,
        keywords: &["treasury", "bond", "yield", "rates", "tahvil"],
        perp: Some("para:30Y"),
        etf: None,
        daily: Some("DGS30"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "TOTAL2",
        alias: "TOTAL2",
        name: "Crypto market cap excluding Bitcoin, $B",
        kind: Kind::Crypto,
        keywords: &["altcoin", "marketcap"],
        perp: Some("para:TOTAL2"),
        etf: None,
        daily: None,
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "BTCD",
        alias: "BTC.D",
        name: "Bitcoin dominance, %",
        kind: Kind::Crypto,
        keywords: &["dominance"],
        perp: Some("para:BTCD"),
        etf: None,
        daily: None,
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "OTHERS",
        alias: "OTHERS",
        name: "Crypto market cap outside the top 10, $B",
        kind: Kind::Crypto,
        keywords: &["altcoin", "marketcap"],
        perp: Some("para:OTHERS"),
        etf: None,
        daily: None,
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "USCPI",
        alias: "USCPI",
        name: "US consumer price index (CPI-U)",
        kind: Kind::Economy,
        keywords: &["cpi", "inflation", "enflasyon", "economy", "macro"],
        perp: None,
        etf: None,
        daily: Some("CPIAUCSL"),
        cftc: None,
        monthly: true,
    },
    IndexInfo {
        ticker: "USUR",
        alias: "USUR",
        name: "US unemployment rate, %",
        kind: Kind::Economy,
        keywords: &["unemployment", "jobs", "issizlik", "economy", "macro"],
        perp: None,
        etf: None,
        daily: Some("UNRATE"),
        cftc: None,
        monthly: true,
    },
    IndexInfo {
        ticker: "FEDFUNDS",
        alias: "FEDFUNDS",
        name: "Effective federal funds rate, %",
        kind: Kind::Economy,
        keywords: &["fed", "interest", "faiz", "economy", "macro"],
        perp: None,
        etf: None,
        daily: Some("DFF"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "USM2",
        alias: "USM2",
        name: "US M2 money supply, $B",
        kind: Kind::Economy,
        keywords: &["m2", "money", "liquidity", "economy", "macro"],
        perp: None,
        etf: None,
        daily: Some("M2SL"),
        cftc: None,
        monthly: true,
    },
    IndexInfo {
        ticker: "FEDASSETS",
        alias: "FEDASSETS",
        name: "Federal Reserve total assets, $M",
        kind: Kind::Economy,
        keywords: &["fed", "balance sheet", "walcl", "liquidity", "economy", "macro"],
        perp: None,
        etf: None,
        daily: Some("WALCL"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "USTGA",
        alias: "USTGA",
        name: "US Treasury General Account, $M",
        kind: Kind::Economy,
        keywords: &["tga", "treasury", "liquidity", "economy", "macro"],
        perp: None,
        etf: None,
        daily: Some("WTREGEN"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "USRRP",
        alias: "USRRP",
        name: "Fed overnight reverse repos, $B",
        kind: Kind::Economy,
        keywords: &["rrp", "repo", "liquidity", "economy", "macro"],
        perp: None,
        etf: None,
        daily: Some("RRPONTSYD"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "ECBASSETS",
        alias: "ECBASSETS",
        name: "ECB total assets, €M",
        kind: Kind::Economy,
        keywords: &["ecb", "balance sheet", "liquidity", "economy", "macro"],
        perp: None,
        etf: None,
        daily: Some("ECBASSETSW"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "BOJASSETS",
        alias: "BOJASSETS",
        name: "Bank of Japan total assets, ¥100M",
        kind: Kind::Economy,
        keywords: &["boj", "balance sheet", "liquidity", "economy", "macro"],
        perp: None,
        etf: None,
        daily: Some("JPNASSETS"),
        cftc: None,
        monthly: true,
    },
    IndexInfo {
        ticker: "T10Y2Y",
        alias: "T10Y2Y",
        name: "US 10-year minus 2-year Treasury spread, %",
        kind: Kind::Economy,
        keywords: &["spread", "curve", "inversion", "economy", "macro"],
        perp: None,
        etf: None,
        daily: Some("T10Y2Y"),
        cftc: None,
        monthly: false,
    },
    IndexInfo {
        ticker: "USDBROAD",
        alias: "USDBROAD",
        name: "US dollar index, broad trade-weighted",
        kind: Kind::Economy,
        keywords: &["dollar", "dolar", "economy", "macro"],
        perp: None,
        etf: None,
        daily: Some("DTWEXBGS"),
        cftc: None,
        monthly: false,
    },
];
