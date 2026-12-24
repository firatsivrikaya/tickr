//! The scripts that come with tickr, by their authors.

use tickr_study::def::Group;

pub struct Bundled {
    pub id: &'static str,
    pub name: &'static str,
    /// What the legend calls it, when that is shorter than its name.
    pub legend: &'static str,
    pub author: &'static str,
    pub about: &'static str,
    pub group: Group,
    pub source: &'static str,
}

macro_rules! script {
    ($id:literal, $name:literal, $legend:literal, $author:literal, $about:literal, $group:expr, $file:literal) => {
        Bundled {
            id: $id,
            name: $name,
            legend: $legend,
            author: $author,
            about: $about,
            group: $group,
            source: include_str!(concat!("../../../src/pine/bundled/", $file, ".pine")),
        }
    };
}

/// The library those on the CFTC's reports are built on.
pub const COT: &str = include_str!("../../../src/pine/bundled/library-cot.pine");

#[rustfmt::skip]
pub static BUNDLED: &[Bundled] = &[
    script!("supertrend", "SuperTrend", "", "KivancOzbilgic", "ATR trailing stop that flips with the trend, with Buy/Sell signals and trend highlighting.", Group::Trend, "supertrend"),
    script!("supertrend-everget", "SuperTrend", "", "everget", "ATR trailing stop with Buy/Sell labels, and the option to take wicks into account.", Group::Trend, "supertrend-everget"),
    script!("pmax", "PMax (Profit Maximizer)", "PMax", "KivancOzbilgic", "SuperTrend applied to a moving average (MOST + ATR): trend line, signals and fill.", Group::Trend, "pmax"),
    script!("ott", "OTT (Optimized Trend Tracker)", "OTT", "KivancOzbilgic", "Optimized Trend Tracker: a percent trailing stop around a moving average.", Group::Trend, "ott"),
    script!("alphatrend", "AlphaTrend", "", "KivancOzbilgic", "Trend Magic variant using MFI or RSI to avoid whipsaws in sideways markets.", Group::Trend, "alphatrend"),
    script!("halftrend", "HalfTrend", "", "everget", "ATR-based trend line with channel and Buy/Sell arrows.", Group::Trend, "halftrend"),
    script!("chandelier", "Chandelier Exit", "", "everget", "ATR trailing stops from recent highs and lows, with long/short signals.", Group::Trend, "chandelier"),
    script!("qqemod", "QQE MOD", "", "Mihkel00", "Two QQE lines on smoothed RSI with a Bollinger filter, as a coloured histogram.", Group::Momentum, "qqe-mod"),
    script!("utbot", "UT Bot Alerts", "", "QuantNomad", "ATR trailing stop with Buy/Sell signals and bar colouring; optional Heikin Ashi input.", Group::Trend, "ut-bot"),
    script!("rangefilter", "Range Filter", "", "DonovanWall", "Filters noise with a smoothed average range; colours bars by trend.", Group::Trend, "range-filter"),
    script!("sslchannel", "SSL Channel", "", "ErwinBeckers", "Moving averages of highs and lows that cross on trend changes.", Group::Trend, "ssl-channel"),
    script!("hullsuite", "Hull Suite", "", "InSilico", "Hull moving average (HMA, THMA or EHMA) coloured by slope, with band.", Group::MovingAverages, "hull-suite"),
    script!("kama", "Kaufman Moving Average Adaptive (KAMA)", "KAMA", "HPotter", "Adaptive moving average: slow in sideways chop, fast when price trends or breaks out.", Group::MovingAverages, "kama-hpotter"),
    script!("squeeze", "Squeeze Momentum", "", "LazyBear", "Bollinger Bands inside Keltner Channels mark a squeeze; histogram shows momentum.", Group::Momentum, "squeeze-momentum"),
    script!("wavetrend", "WaveTrend", "", "LazyBear", "Channel-normalised oscillator with overbought/oversold crosses.", Group::Momentum, "wavetrend"),
    script!("wavetrendcrosses", "WaveTrend with Crosses", "WT Crosses", "LazyBear", "WaveTrend with dots where WT1 crosses WT2, and bars coloured on each cross.", Group::Momentum, "wavetrend-crosses"),
    script!("cipherb", "VuManChu Cipher B", "", "vumanchu", "WaveTrend, money flow, RSI and Stoch RSI in one panel, with divergences.", Group::Momentum, "cipher-b"),
    script!("global-liquidity", "Global Liquidity Index", "GLI", "QuantitativeAlpha", "Central bank balance sheets and money supply in trillions of dollars, from FRED: Fed, ECB and BOJ, less TGA and reverse repos, plus US M2.", Group::Fundamentals, "global-liquidity-index"),
    script!("fed-net-liquidity", "Fed Net Liquidity", "Fed Net Liquidity", "vbarink", "The Fed’s balance sheet less the Treasury General Account and reverse repos, in millions of dollars, from FRED.", Group::Fundamentals, "fed-net-liquidity"),
    script!("vixfix", "Williams Vix Fix", "", "ChrisMoody", "Synthetic VIX from highest close and lowest low; spikes mark bottoms.", Group::Volatility, "vix-fix"),
    script!("nwenvelope", "Nadaraya-Watson Envelope", "", "LuxAlgo", "Gaussian kernel regression envelope around price with crossing marks.", Group::Trend, "nadaraya-watson"),
    script!("kalmantrend", "Adaptive Kalman Trend Filter", "Kalman Trend", "Zeiierman", "Two-stage Kalman filter trend line with innovation bands, a trend-strength meter and projected ranges.", Group::Trend, "kalman-trend"),
    script!("trendlines", "Trend Lines", "", "LuxAlgo", "Trend lines from pivot swings, extended until a new line forms or one breaks.", Group::Levels, "trend-lines"),
    script!("srbreaks", "Support and Resistance Levels with Breaks", "", "LuxAlgo", "Pivot support and resistance with break labels confirmed by volume.", Group::Levels, "sr-breaks"),
    script!("pivotsupertrend", "Pivot Point SuperTrend", "", "LonesomeTheBlue", "SuperTrend on averaged pivot points, with support and resistance from pivots.", Group::Trend, "pivot-supertrend"),
    script!("divergences", "Divergence for Many Indicators v4", "", "LonesomeTheBlue", "Regular and hidden divergences across RSI, MACD, Stoch, CCI, OBV, MFI and more.", Group::Levels, "divergences"),
    script!("srdynamic", "Support Resistance Dynamic v2", "", "LonesomeTheBlue", "Support and resistance channels where pivots cluster, strongest first.", Group::Levels, "sr-dynamic"),
    script!("rankedsr", "Ranked Support & Resistance Zones", "Ranked S/R", "Zeiierman", "Pivot zones scored by touches, volume, trend, swing and age, showing only the strongest few.", Group::Levels, "ranked-sr"),
    script!("volumeorderbook", "Volume Orderbook", "", "Zeiierman", "Volume traded at each price level around the last price, stacked beside the last bar like an order book: red rows above, green below, wider for more volume.", Group::Levels, "volume-orderbook"),
    script!("hourlytradingsystem", "Hourly Trading System", "", "Zeiierman", "For 1 to 5-minute charts: each hour's open zone, high and low, the hour's average price, the latest hourly candles beside the chart and a table of the hour, four-hour and day change.", Group::Levels, "hourly-trading-system"),
    script!("buyerssellersprofile", "Buyers & Sellers Profile + Dynamic S/R", "Buyers & Sellers Profile", "Zeiierman", "A volume profile split into buying and selling beside the last bar, with support and resistance levels scored from pivots.", Group::Levels, "buyers-sellers-profile"),
    script!("fibonacciprojection", "Fibonacci Projection with Volume & Delta Profile", "Fibonacci Projection", "Zeiierman", "Fibonacci levels of the latest swing with its volume profile, and a projected path to the next targets.", Group::Levels, "fibonacci-projection"),
    script!("mtffairvaluegap", "Multitimeframe Fair Value Gap – FVG", "MTF FVG", "Zeiierman", "Fair value gaps from the chart's or a longer timeframe, each split by buying and selling volume, with a trend line that follows them.", Group::Levels, "mtf-fair-value-gap"),
    script!("sessionhighlow", "High & Low Of Custom Session - OpeningRange Breakout", "Session High/Low", "Zeiierman", "The high and low of a session you choose, boxed while it runs and extended as lines until the next one.", Group::Levels, "session-high-low"),
    script!("smc", "Smart Money Concepts", "", "LuxAlgo", "Market structure (BOS, CHoCH), order blocks, fair value gaps, equal highs and lows, and premium/discount zones.", Group::Levels, "smart-money-concepts"),
    script!("cmultimatema", "CM Ultimate MA MTF", "CM Ultimate MA", "ChrisMoody", "Any of seven moving average types, on the chart’s or a longer timeframe, with an optional second MA and cross dots.", Group::MovingAverages, "cm-ultimate-ma"),
    script!("mavilimw", "MavilimW", "", "KivancOzbilgic", "Six weighted moving averages in a row with Fibonacci-like lengths; blue rising, red falling.", Group::MovingAverages, "mavilimw"),
    script!("trendmagic", "Trend Magic", "", "KivancOzbilgic", "ATR trailing line that holds or flips with the sign of CCI, coloured by it.", Group::Trend, "trend-magic"),
    script!("sslhybrid", "SSL Hybrid", "", "Mihkel00", "NNFX toolkit: a baseline with a Keltner zone, a continuation SSL and an exit SSL, with signals.", Group::Trend, "ssl-hybrid"),
    script!("liquidityswings", "Liquidity Swings", "", "LuxAlgo", "Zones at swing highs and lows with how often price came back and the volume traded there.", Group::Levels, "liquidity-swings"),
    script!("fvg", "Fair Value Gap", "", "LuxAlgo", "Three-bar gaps, bullish and bearish, kept until filled, with how many fill and how fast.", Group::Levels, "fair-value-gap"),
    script!("mamafama", "MESA Adaptive Moving Averages (MAMA & FAMA)", "MAMA & FAMA", "everget", "Ehlers’ adaptive averages: the phase rate of a Hilbert transform sets how fast MAMA and its follower FAMA move.", Group::MovingAverages, "mama-fama"),
    script!("coraltrend", "Coral Trend Indicator", "Coral Trend", "LazyBear", "Six-pass exponential smoother blended into one line, coloured by its direction.", Group::Trend, "coral-trend"),
    script!("supertrendai", "SuperTrend AI (Clustering)", "SuperTrend AI", "LuxAlgo", "SuperTrend whose factor is chosen by k-means clustering of how a range of factors performed.", Group::Trend, "supertrend-ai"),
    script!("supertrendcluster", "SuperTrend Cluster", "", "Zeiierman", "Five SuperTrends of different speeds vote by weight; the line and candle colour follow the side that wins.", Group::Trend, "supertrend-cluster"),
    script!("volumesupertrendai", "Volume SuperTrend AI", "", "Zeiierman", "A SuperTrend around a volume-weighted average, with trend signals chosen by a nearest-neighbour vote and a layered cloud.", Group::Trend, "volume-supertrend-ai"),
    script!("trendimpulsechannels", "Trend Impulse Channels", "", "Zeiierman", "A trend line that steps only when price moves far enough, inside a channel sized by volatility, with retest signals.", Group::Trend, "trend-impulse-channels"),
    script!("predictiveranges", "Predictive Ranges", "", "LuxAlgo", "An average with two ATR-based ranges above and below that reset only when price leaves them.", Group::Trend, "predictive-ranges"),
    script!("impulsemacd", "Impulse MACD", "", "LazyBear", "MACD of a zero-lag EMA against a smoothed high/low band, zero inside the band to cut whipsaws.", Group::Momentum, "impulse-macd"),
    script!("ictkillzones", "ICT Killzones & Pivots", "ICT Killzones", "tradeforopp", "Asia, London and New York killzone boxes with their highs and lows kept until traded through; shown below 30m.", Group::Levels, "ict-killzones"),
    script!("orderbreakerblocks", "Order Blocks & Breaker Blocks", "", "LuxAlgo", "Order blocks from swings that turn into breaker blocks once price trades through them.", Group::Levels, "order-breaker-blocks"),
    script!("liquiditylevels", "Buyside & Sellside Liquidity", "", "LuxAlgo", "Clusters of equal highs and lows where stops sit, with the zones and voids left when they are swept.", Group::Levels, "liquidity-levels"),
    script!("supertrendstrategy", "SuperTrend Strategy", "", "KivancOzbilgic", "Backtests SuperTrend: long on an up flip, short on a down flip, with its trades and report.", Group::Strategies, "supertrend-strategy"),
    script!("utbotstrategy", "UT Bot Strategy", "", "QuantNomad", "Backtests UT Bot: long when price crosses above its ATR trailing stop, short when it crosses below.", Group::Strategies, "ut-bot-strategy"),
    script!("gaussianchannel", "Gaussian Channel Strategy", "Gaussian Channel", "RezzoRedPriest", "Trades crosses of DonovanWall's Gaussian Channel, a low-lag filter with bands of its filtered true range.", Group::Strategies, "gaussian-channel-strategy"),
    script!("stochrsistrategy", "Stochastic + RSI, Double Strategy", "Stoch + RSI", "ChartArt", "Buys when Stochastic and RSI leave oversold together, sells when both leave overbought.", Group::Strategies, "stoch-rsi-strategy"),
    script!("turtlestrategy", "Turtle Trading Strategy", "Turtle", "jeanobrega", "Donchian breakouts in, the shorter channel or a 2× ATR stop out, as the Turtle traders did.", Group::Strategies, "turtle-strategy"),
    script!("cot-legacy", "Commitment of Traders: Legacy Metrics", "COT Legacy", "TradingView", "The CFTC’s weekly report on futures positions: commercials, large speculators and small traders.", Group::Derivatives, "cot-legacy"),
    script!("cot-disaggregated", "Commitment of Traders: Disaggregated Metrics", "COT Disagg", "TradingView", "Commodity futures positions of producers, swap dealers, managed money and other large traders.", Group::Derivatives, "cot-disaggregated"),
    script!("cot-financial", "Commitment of Traders: Financial Metrics", "COT Fin", "TradingView", "Index, currency and rate futures positions of dealers, asset managers, leveraged funds and others.", Group::Derivatives, "cot-financial"),
    script!("cot-total", "Commitment of Traders: Total", "COT Total", "TradingView", "A futures market’s open interest, or the positions and traders of all reporting groups together.", Group::Derivatives, "cot-total"),
];
