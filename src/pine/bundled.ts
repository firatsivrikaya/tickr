import type { IndicatorGroup } from '../indicators/registry.ts';
import { bundleLibraries } from './link.ts';
import { OWN_SCRIPTS } from './own.ts';
import libraryCot from './bundled/library-cot.pine?raw';
import cotLegacy from './bundled/cot-legacy.pine?raw';
import cotDisaggregated from './bundled/cot-disaggregated.pine?raw';
import cotFinancial from './bundled/cot-financial.pine?raw';
import cotTotal from './bundled/cot-total.pine?raw';
import alphatrend from './bundled/alphatrend.pine?raw';
import buyersSellersProfile from './bundled/buyers-sellers-profile.pine?raw';
import chandelier from './bundled/chandelier.pine?raw';
import cipherB from './bundled/cipher-b.pine?raw';
import cmUltimateMa from './bundled/cm-ultimate-ma.pine?raw';
import coralTrend from './bundled/coral-trend.pine?raw';
import divergences from './bundled/divergences.pine?raw';
import fairValueGap from './bundled/fair-value-gap.pine?raw';
import fedNetLiquidity from './bundled/fed-net-liquidity.pine?raw';
import fibonacciProjection from './bundled/fibonacci-projection.pine?raw';
import gaussianChannelStrategy from './bundled/gaussian-channel-strategy.pine?raw';
import globalLiquidityIndex from './bundled/global-liquidity-index.pine?raw';
import halftrend from './bundled/halftrend.pine?raw';
import hourlyTradingSystem from './bundled/hourly-trading-system.pine?raw';
import hullSuite from './bundled/hull-suite.pine?raw';
import ictKillzones from './bundled/ict-killzones.pine?raw';
import impulseMacd from './bundled/impulse-macd.pine?raw';
import kalmanTrend from './bundled/kalman-trend.pine?raw';
import hpotterKama from './bundled/kama-hpotter.pine?raw';
import liquidityLevels from './bundled/liquidity-levels.pine?raw';
import liquiditySwings from './bundled/liquidity-swings.pine?raw';
import mamaFama from './bundled/mama-fama.pine?raw';
import mavilimw from './bundled/mavilimw.pine?raw';
import mtfFairValueGap from './bundled/mtf-fair-value-gap.pine?raw';
import nadarayaWatson from './bundled/nadaraya-watson.pine?raw';
import orderBreakerBlocks from './bundled/order-breaker-blocks.pine?raw';
import ott from './bundled/ott.pine?raw';
import pivotSupertrend from './bundled/pivot-supertrend.pine?raw';
import pmax from './bundled/pmax.pine?raw';
import predictiveRanges from './bundled/predictive-ranges.pine?raw';
import qqeMod from './bundled/qqe-mod.pine?raw';
import rangeFilter from './bundled/range-filter.pine?raw';
import rankedSr from './bundled/ranked-sr.pine?raw';
import sessionHighLow from './bundled/session-high-low.pine?raw';
import smartMoneyConcepts from './bundled/smart-money-concepts.pine?raw';
import squeezeMomentum from './bundled/squeeze-momentum.pine?raw';
import srBreaks from './bundled/sr-breaks.pine?raw';
import srDynamic from './bundled/sr-dynamic.pine?raw';
import stochRsiStrategy from './bundled/stoch-rsi-strategy.pine?raw';
import sslChannel from './bundled/ssl-channel.pine?raw';
import sslHybrid from './bundled/ssl-hybrid.pine?raw';
import supertrendAi from './bundled/supertrend-ai.pine?raw';
import supertrendCluster from './bundled/supertrend-cluster.pine?raw';
import supertrendStrategy from './bundled/supertrend-strategy.pine?raw';
import supertrend from './bundled/supertrend.pine?raw';
import supertrendEverget from './bundled/supertrend-everget.pine?raw';
import trendImpulseChannels from './bundled/trend-impulse-channels.pine?raw';
import trendLines from './bundled/trend-lines.pine?raw';
import trendMagic from './bundled/trend-magic.pine?raw';
import turtleStrategy from './bundled/turtle-strategy.pine?raw';
import utBotStrategy from './bundled/ut-bot-strategy.pine?raw';
import utBot from './bundled/ut-bot.pine?raw';
import vixFix from './bundled/vix-fix.pine?raw';
import volumeOrderbook from './bundled/volume-orderbook.pine?raw';
import volumeSupertrendAi from './bundled/volume-supertrend-ai.pine?raw';
import wavetrendCrosses from './bundled/wavetrend-crosses.pine?raw';
import wavetrend from './bundled/wavetrend.pine?raw';

export interface BundledScript {
  id: string;
  name: string;
  legend?: string;
  author: string;
  about: string;
  group: IndicatorGroup;
  source: string;
}

// The COT scripts read the CFTC's reports through TradingView's library, carried with each so it compiles anywhere.
const withCot = (source: string) => bundleLibraries(source, [libraryCot]);

export const BUNDLED_SCRIPTS: BundledScript[] = [
  {
    id: 'supertrend',
    name: 'SuperTrend',
    author: 'KivancOzbilgic',
    about: 'ATR trailing stop that flips with the trend, with Buy/Sell signals and trend highlighting.',
    group: 'Trend & bands',
    source: supertrend,
  },
  {
    id: 'supertrend-everget',
    name: 'SuperTrend',
    author: 'everget',
    about: 'ATR trailing stop with Buy/Sell labels, and the option to take wicks into account.',
    group: 'Trend & bands',
    source: supertrendEverget,
  },
  {
    id: 'pmax',
    name: 'PMax (Profit Maximizer)',
    legend: 'PMax',
    author: 'KivancOzbilgic',
    about: 'SuperTrend applied to a moving average (MOST + ATR): trend line, signals and fill.',
    group: 'Trend & bands',
    source: pmax,
  },
  {
    id: 'ott',
    name: 'OTT (Optimized Trend Tracker)',
    legend: 'OTT',
    author: 'KivancOzbilgic',
    about: 'Optimized Trend Tracker: a percent trailing stop around a moving average.',
    group: 'Trend & bands',
    source: ott,
  },
  {
    id: 'alphatrend',
    name: 'AlphaTrend',
    author: 'KivancOzbilgic',
    about: 'Trend Magic variant using MFI or RSI to avoid whipsaws in sideways markets.',
    group: 'Trend & bands',
    source: alphatrend,
  },
  {
    id: 'halftrend',
    name: 'HalfTrend',
    author: 'everget',
    about: 'ATR-based trend line with channel and Buy/Sell arrows.',
    group: 'Trend & bands',
    source: halftrend,
  },
  {
    id: 'chandelier',
    name: 'Chandelier Exit',
    author: 'everget',
    about: 'ATR trailing stops from recent highs and lows, with long/short signals.',
    group: 'Trend & bands',
    source: chandelier,
  },
  {
    id: 'qqemod',
    name: 'QQE MOD',
    author: 'Mihkel00',
    about: 'Two QQE lines on smoothed RSI with a Bollinger filter, as a coloured histogram.',
    group: 'Momentum',
    source: qqeMod,
  },
  {
    id: 'utbot',
    name: 'UT Bot Alerts',
    author: 'QuantNomad',
    about: 'ATR trailing stop with Buy/Sell signals and bar colouring; optional Heikin Ashi input.',
    group: 'Trend & bands',
    source: utBot,
  },
  {
    id: 'rangefilter',
    name: 'Range Filter',
    author: 'DonovanWall',
    about: 'Filters noise with a smoothed average range; colours bars by trend.',
    group: 'Trend & bands',
    source: rangeFilter,
  },
  {
    id: 'sslchannel',
    name: 'SSL Channel',
    author: 'ErwinBeckers',
    about: 'Moving averages of highs and lows that cross on trend changes.',
    group: 'Trend & bands',
    source: sslChannel,
  },
  {
    id: 'hullsuite',
    name: 'Hull Suite',
    author: 'InSilico',
    about: 'Hull moving average (HMA, THMA or EHMA) coloured by slope, with band.',
    group: 'Moving averages',
    source: hullSuite,
  },
  {
    id: 'kama',
    name: 'Kaufman Moving Average Adaptive (KAMA)',
    legend: 'KAMA',
    author: 'HPotter',
    about: 'Adaptive moving average: slow in sideways chop, fast when price trends or breaks out.',
    group: 'Moving averages',
    source: hpotterKama,
  },
  {
    id: 'squeeze',
    name: 'Squeeze Momentum',
    author: 'LazyBear',
    about: 'Bollinger Bands inside Keltner Channels mark a squeeze; histogram shows momentum.',
    group: 'Momentum',
    source: squeezeMomentum,
  },
  {
    id: 'wavetrend',
    name: 'WaveTrend',
    author: 'LazyBear',
    about: 'Channel-normalised oscillator with overbought/oversold crosses.',
    group: 'Momentum',
    source: wavetrend,
  },
  {
    id: 'wavetrendcrosses',
    name: 'WaveTrend with Crosses',
    legend: 'WT Crosses',
    author: 'LazyBear',
    about: 'WaveTrend with dots where WT1 crosses WT2, and bars coloured on each cross.',
    group: 'Momentum',
    source: wavetrendCrosses,
  },
  {
    id: 'cipherb',
    name: 'VuManChu Cipher B',
    author: 'vumanchu',
    about: 'WaveTrend, money flow, RSI and Stoch RSI in one panel, with divergences.',
    group: 'Momentum',
    source: cipherB,
  },
  {
    id: 'global-liquidity',
    name: 'Global Liquidity Index',
    legend: 'GLI',
    author: 'QuantitativeAlpha',
    about: 'Central bank balance sheets and money supply in trillions of dollars, from FRED: Fed, ECB and BOJ, less TGA and reverse repos, plus US M2.',
    group: 'Fundamentals',
    source: globalLiquidityIndex,
  },
  {
    id: 'fed-net-liquidity',
    name: 'Fed Net Liquidity',
    legend: 'Fed Net Liquidity',
    author: 'vbarink',
    about: 'The Fed’s balance sheet less the Treasury General Account and reverse repos, in millions of dollars, from FRED.',
    group: 'Fundamentals',
    source: fedNetLiquidity,
  },
  {
    id: 'vixfix',
    name: 'Williams Vix Fix',
    author: 'ChrisMoody',
    about: 'Synthetic VIX from highest close and lowest low; spikes mark bottoms.',
    group: 'Volatility',
    source: vixFix,
  },
  {
    id: 'nwenvelope',
    name: 'Nadaraya-Watson Envelope',
    author: 'LuxAlgo',
    about: 'Gaussian kernel regression envelope around price with crossing marks.',
    group: 'Trend & bands',
    source: nadarayaWatson,
  },
  {
    id: 'kalmantrend',
    name: 'Adaptive Kalman Trend Filter',
    legend: 'Kalman Trend',
    author: 'Zeiierman',
    about: 'Two-stage Kalman filter trend line with innovation bands, a trend-strength meter and projected ranges.',
    group: 'Trend & bands',
    source: kalmanTrend,
  },
  {
    id: 'trendlines',
    name: 'Trend Lines',
    author: 'LuxAlgo',
    about: 'Trend lines from pivot swings, extended until a new line forms or one breaks.',
    group: 'Levels & signals',
    source: trendLines,
  },
  {
    id: 'srbreaks',
    name: 'Support and Resistance Levels with Breaks',
    author: 'LuxAlgo',
    about: 'Pivot support and resistance with break labels confirmed by volume.',
    group: 'Levels & signals',
    source: srBreaks,
  },
  {
    id: 'pivotsupertrend',
    name: 'Pivot Point SuperTrend',
    author: 'LonesomeTheBlue',
    about: 'SuperTrend on averaged pivot points, with support and resistance from pivots.',
    group: 'Trend & bands',
    source: pivotSupertrend,
  },
  {
    id: 'divergences',
    name: 'Divergence for Many Indicators v4',
    author: 'LonesomeTheBlue',
    about: 'Regular and hidden divergences across RSI, MACD, Stoch, CCI, OBV, MFI and more.',
    group: 'Levels & signals',
    source: divergences,
  },
  {
    id: 'srdynamic',
    name: 'Support Resistance Dynamic v2',
    author: 'LonesomeTheBlue',
    about: 'Support and resistance channels where pivots cluster, strongest first.',
    group: 'Levels & signals',
    source: srDynamic,
  },
  {
    id: 'rankedsr',
    name: 'Ranked Support & Resistance Zones',
    legend: 'Ranked S/R',
    author: 'Zeiierman',
    about: 'Pivot zones scored by touches, volume, trend, swing and age, showing only the strongest few.',
    group: 'Levels & signals',
    source: rankedSr,
  },
  {
    id: 'volumeorderbook',
    name: 'Volume Orderbook',
    author: 'Zeiierman',
    about: 'Volume traded at each price level around the last price, stacked beside the last bar like an order book: red rows above, green below, wider for more volume.',
    group: 'Levels & signals',
    source: volumeOrderbook,
  },
  {
    id: 'hourlytradingsystem',
    name: 'Hourly Trading System',
    author: 'Zeiierman',
    about: 'For 1 to 5-minute charts: each hour\'s open zone, high and low, the hour\'s average price, the latest hourly candles beside the chart and a table of the hour, four-hour and day change.',
    group: 'Levels & signals',
    source: hourlyTradingSystem,
  },
  {
    id: 'buyerssellersprofile',
    name: 'Buyers & Sellers Profile + Dynamic S/R',
    legend: 'Buyers & Sellers Profile',
    author: 'Zeiierman',
    about: 'A volume profile split into buying and selling beside the last bar, with support and resistance levels scored from pivots.',
    group: 'Levels & signals',
    source: buyersSellersProfile,
  },
  {
    id: 'fibonacciprojection',
    name: 'Fibonacci Projection with Volume & Delta Profile',
    legend: 'Fibonacci Projection',
    author: 'Zeiierman',
    about: 'Fibonacci levels of the latest swing with its volume profile, and a projected path to the next targets.',
    group: 'Levels & signals',
    source: fibonacciProjection,
  },
  {
    id: 'mtffairvaluegap',
    name: 'Multitimeframe Fair Value Gap – FVG',
    legend: 'MTF FVG',
    author: 'Zeiierman',
    about: 'Fair value gaps from the chart\'s or a longer timeframe, each split by buying and selling volume, with a trend line that follows them.',
    group: 'Levels & signals',
    source: mtfFairValueGap,
  },
  {
    id: 'sessionhighlow',
    name: 'High & Low Of Custom Session - OpeningRange Breakout',
    legend: 'Session High/Low',
    author: 'Zeiierman',
    about: 'The high and low of a session you choose, boxed while it runs and extended as lines until the next one.',
    group: 'Levels & signals',
    source: sessionHighLow,
  },
  {
    id: 'smc',
    name: 'Smart Money Concepts',
    author: 'LuxAlgo',
    about: 'Market structure (BOS, CHoCH), order blocks, fair value gaps, equal highs and lows, and premium/discount zones.',
    group: 'Levels & signals',
    source: smartMoneyConcepts,
  },
  {
    id: 'cmultimatema',
    name: 'CM Ultimate MA MTF',
    legend: 'CM Ultimate MA',
    author: 'ChrisMoody',
    about: 'Any of seven moving average types, on the chart’s or a longer timeframe, with an optional second MA and cross dots.',
    group: 'Moving averages',
    source: cmUltimateMa,
  },
  {
    id: 'mavilimw',
    name: 'MavilimW',
    author: 'KivancOzbilgic',
    about: 'Six weighted moving averages in a row with Fibonacci-like lengths; blue rising, red falling.',
    group: 'Moving averages',
    source: mavilimw,
  },
  {
    id: 'trendmagic',
    name: 'Trend Magic',
    author: 'KivancOzbilgic',
    about: 'ATR trailing line that holds or flips with the sign of CCI, coloured by it.',
    group: 'Trend & bands',
    source: trendMagic,
  },
  {
    id: 'sslhybrid',
    name: 'SSL Hybrid',
    author: 'Mihkel00',
    about: 'NNFX toolkit: a baseline with a Keltner zone, a continuation SSL and an exit SSL, with signals.',
    group: 'Trend & bands',
    source: sslHybrid,
  },
  {
    id: 'liquidityswings',
    name: 'Liquidity Swings',
    author: 'LuxAlgo',
    about: 'Zones at swing highs and lows with how often price came back and the volume traded there.',
    group: 'Levels & signals',
    source: liquiditySwings,
  },
  {
    id: 'fvg',
    name: 'Fair Value Gap',
    author: 'LuxAlgo',
    about: 'Three-bar gaps, bullish and bearish, kept until filled, with how many fill and how fast.',
    group: 'Levels & signals',
    source: fairValueGap,
  },
  {
    id: 'mamafama',
    name: 'MESA Adaptive Moving Averages (MAMA & FAMA)',
    legend: 'MAMA & FAMA',
    author: 'everget',
    about: 'Ehlers’ adaptive averages: the phase rate of a Hilbert transform sets how fast MAMA and its follower FAMA move.',
    group: 'Moving averages',
    source: mamaFama,
  },
  {
    id: 'coraltrend',
    name: 'Coral Trend Indicator',
    legend: 'Coral Trend',
    author: 'LazyBear',
    about: 'Six-pass exponential smoother blended into one line, coloured by its direction.',
    group: 'Trend & bands',
    source: coralTrend,
  },
  {
    id: 'supertrendai',
    name: 'SuperTrend AI (Clustering)',
    legend: 'SuperTrend AI',
    author: 'LuxAlgo',
    about: 'SuperTrend whose factor is chosen by k-means clustering of how a range of factors performed.',
    group: 'Trend & bands',
    source: supertrendAi,
  },
  {
    id: 'supertrendcluster',
    name: 'SuperTrend Cluster',
    author: 'Zeiierman',
    about: 'Five SuperTrends of different speeds vote by weight; the line and candle colour follow the side that wins.',
    group: 'Trend & bands',
    source: supertrendCluster,
  },
  {
    id: 'volumesupertrendai',
    name: 'Volume SuperTrend AI',
    author: 'Zeiierman',
    about: 'A SuperTrend around a volume-weighted average, with trend signals chosen by a nearest-neighbour vote and a layered cloud.',
    group: 'Trend & bands',
    source: volumeSupertrendAi,
  },
  {
    id: 'trendimpulsechannels',
    name: 'Trend Impulse Channels',
    author: 'Zeiierman',
    about: 'A trend line that steps only when price moves far enough, inside a channel sized by volatility, with retest signals.',
    group: 'Trend & bands',
    source: trendImpulseChannels,
  },
  {
    id: 'predictiveranges',
    name: 'Predictive Ranges',
    author: 'LuxAlgo',
    about: 'An average with two ATR-based ranges above and below that reset only when price leaves them.',
    group: 'Trend & bands',
    source: predictiveRanges,
  },
  {
    id: 'impulsemacd',
    name: 'Impulse MACD',
    author: 'LazyBear',
    about: 'MACD of a zero-lag EMA against a smoothed high/low band, zero inside the band to cut whipsaws.',
    group: 'Momentum',
    source: impulseMacd,
  },
  {
    id: 'ictkillzones',
    name: 'ICT Killzones & Pivots',
    legend: 'ICT Killzones',
    author: 'tradeforopp',
    about: 'Asia, London and New York killzone boxes with their highs and lows kept until traded through; shown below 30m.',
    group: 'Levels & signals',
    source: ictKillzones,
  },
  {
    id: 'orderbreakerblocks',
    name: 'Order Blocks & Breaker Blocks',
    author: 'LuxAlgo',
    about: 'Order blocks from swings that turn into breaker blocks once price trades through them.',
    group: 'Levels & signals',
    source: orderBreakerBlocks,
  },
  {
    id: 'liquiditylevels',
    name: 'Buyside & Sellside Liquidity',
    author: 'LuxAlgo',
    about: 'Clusters of equal highs and lows where stops sit, with the zones and voids left when they are swept.',
    group: 'Levels & signals',
    source: liquidityLevels,
  },
  {
    id: 'supertrendstrategy',
    name: 'SuperTrend Strategy',
    author: 'KivancOzbilgic',
    about: 'Backtests SuperTrend: long on an up flip, short on a down flip, with its trades and report.',
    group: 'Strategies',
    source: supertrendStrategy,
  },
  {
    id: 'utbotstrategy',
    name: 'UT Bot Strategy',
    author: 'QuantNomad',
    about: 'Backtests UT Bot: long when price crosses above its ATR trailing stop, short when it crosses below.',
    group: 'Strategies',
    source: utBotStrategy,
  },
  {
    id: 'gaussianchannel',
    name: 'Gaussian Channel Strategy',
    legend: 'Gaussian Channel',
    author: 'RezzoRedPriest',
    about: 'Trades crosses of DonovanWall\'s Gaussian Channel, a low-lag filter with bands of its filtered true range.',
    group: 'Strategies',
    source: gaussianChannelStrategy,
  },
  {
    id: 'stochrsistrategy',
    name: 'Stochastic + RSI, Double Strategy',
    legend: 'Stoch + RSI',
    author: 'ChartArt',
    about: 'Buys when Stochastic and RSI leave oversold together, sells when both leave overbought.',
    group: 'Strategies',
    source: stochRsiStrategy,
  },
  {
    id: 'turtlestrategy',
    name: 'Turtle Trading Strategy',
    legend: 'Turtle',
    author: 'jeanobrega',
    about: 'Donchian breakouts in, the shorter channel or a 2× ATR stop out, as the Turtle traders did.',
    group: 'Strategies',
    source: turtleStrategy,
  },
  {
    id: 'cot-legacy',
    name: 'Commitment of Traders: Legacy Metrics',
    legend: 'COT Legacy',
    author: 'TradingView',
    about: 'The CFTC’s weekly report on futures positions: commercials, large speculators and small traders.',
    group: 'Derivatives',
    source: withCot(cotLegacy),
  },
  {
    id: 'cot-disaggregated',
    name: 'Commitment of Traders: Disaggregated Metrics',
    legend: 'COT Disagg',
    author: 'TradingView',
    about: 'Commodity futures positions of producers, swap dealers, managed money and other large traders.',
    group: 'Derivatives',
    source: withCot(cotDisaggregated),
  },
  {
    id: 'cot-financial',
    name: 'Commitment of Traders: Financial Metrics',
    legend: 'COT Fin',
    author: 'TradingView',
    about: 'Index, currency and rate futures positions of dealers, asset managers, leveraged funds and others.',
    group: 'Derivatives',
    source: withCot(cotFinancial),
  },
  {
    id: 'cot-total',
    name: 'Commitment of Traders: Total',
    legend: 'COT Total',
    author: 'TradingView',
    about: 'A futures market’s open interest, or the positions and traders of all reporting groups together.',
    group: 'Derivatives',
    source: withCot(cotTotal),
  },
  ...OWN_SCRIPTS,
];
