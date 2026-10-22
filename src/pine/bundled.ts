import type { IndicatorGroup } from '../indicators/registry.ts';
import { bundleLibraries } from './link.ts';
import alphatrend from './bundled/alphatrend.pine?raw';
import chandelier from './bundled/chandelier.pine?raw';
import cipherB from './bundled/cipher-b.pine?raw';
import cmUltimateMa from './bundled/cm-ultimate-ma.pine?raw';
import divergences from './bundled/divergences.pine?raw';
import fairValueGap from './bundled/fair-value-gap.pine?raw';
import halftrend from './bundled/halftrend.pine?raw';
import hullSuite from './bundled/hull-suite.pine?raw';
import kalmanTrend from './bundled/kalman-trend.pine?raw';
import hpotterKama from './bundled/kama-hpotter.pine?raw';
import kernelFunctions from './bundled/kernel-functions.pine?raw';
import liquiditySwings from './bundled/liquidity-swings.pine?raw';
import lorentzian from './bundled/lorentzian.pine?raw';
import mavilimw from './bundled/mavilimw.pine?raw';
import mlExtensions from './bundled/ml-extensions.pine?raw';
import nadarayaWatson from './bundled/nadaraya-watson.pine?raw';
import ott from './bundled/ott.pine?raw';
import pivotSupertrend from './bundled/pivot-supertrend.pine?raw';
import pmax from './bundled/pmax.pine?raw';
import qqeMod from './bundled/qqe-mod.pine?raw';
import rangeFilter from './bundled/range-filter.pine?raw';
import rankedSr from './bundled/ranked-sr.pine?raw';
import smartMoneyConcepts from './bundled/smart-money-concepts.pine?raw';
import squeezeMomentum from './bundled/squeeze-momentum.pine?raw';
import srBreaks from './bundled/sr-breaks.pine?raw';
import srDynamic from './bundled/sr-dynamic.pine?raw';
import sslChannel from './bundled/ssl-channel.pine?raw';
import sslHybrid from './bundled/ssl-hybrid.pine?raw';
import supertrendStrategy from './bundled/supertrend-strategy.pine?raw';
import supertrend from './bundled/supertrend.pine?raw';
import trendLines from './bundled/trend-lines.pine?raw';
import trendMagic from './bundled/trend-magic.pine?raw';
import utBot from './bundled/ut-bot.pine?raw';
import vixFix from './bundled/vix-fix.pine?raw';
import wavetrendCrosses from './bundled/wavetrend-crosses.pine?raw';
import wavetrend from './bundled/wavetrend.pine?raw';

// Community scripts that ship with tickr, credited to their authors in their source. They are listed with the
// built-in indicators and can't be edited or deleted.
export interface BundledScript {
  id: string;
  name: string;
  // A shorter name for the legend, where the full one is long.
  legend?: string;
  author: string;
  // One line on what it shows, for the indicator list.
  about: string;
  group: IndicatorGroup;
  source: string;
}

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
    id: 'lorentzian',
    name: 'Machine Learning: Lorentzian Classification',
    legend: 'Lorentzian Classification',
    author: 'jdehorty',
    about: 'Nearest-neighbour classifier with Lorentzian distance over RSI, WaveTrend, CCI and ADX; buy and sell signals with a kernel trend line.',
    group: 'Levels & signals',
    source: bundleLibraries(lorentzian, [mlExtensions, kernelFunctions]),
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
    id: 'supertrendstrategy',
    name: 'SuperTrend Strategy',
    author: 'KivancOzbilgic',
    about: 'Backtests SuperTrend: long on an up flip, short on a down flip, with its trades and report.',
    group: 'Strategies',
    source: supertrendStrategy,
  },
];
