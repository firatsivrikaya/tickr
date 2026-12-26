import { TICKR, type IndicatorGroup } from '../indicators/registry.ts';
import type { BundledScript } from './bundled.ts';
import technicalRatings from './bundled/technical-ratings.pine?raw';
import keyLevels from './bundled/key-levels.pine?raw';
import higherCandles from './bundled/higher-candles.pine?raw';
import tradingSessions from './bundled/trading-sessions.pine?raw';
import gaps from './bundled/gaps.pine?raw';
import yearHighLow from './bundled/year-high-low.pine?raw';
import autoFibExtension from './bundled/auto-fib-extension.pine?raw';
import autoPitchfork from './bundled/auto-pitchfork.pine?raw';
import rsiDivergence from './bundled/rsi-divergence.pine?raw';
import ppo from './bundled/ppo.pine?raw';
import pmo from './bundled/pmo.pine?raw';
import smi from './bundled/smi.pine?raw';
import smiErgodic from './bundled/smi-ergodic.pine?raw';
import tsi from './bundled/tsi.pine?raw';
import connorsRsi from './bundled/connors-rsi.pine?raw';
import rankCorrelation from './bundled/rank-correlation.pine?raw';
import trendStrength from './bundled/trend-strength.pine?raw';
import aroonOscillator from './bundled/aroon-oscillator.pine?raw';
import dpo from './bundled/dpo.pine?raw';
import bullBearPower from './bundled/bull-bear-power.pine?raw';
import balanceOfPower from './bundled/balance-of-power.pine?raw';
import rvgi from './bundled/rvgi.pine?raw';
import woodiesCci from './bundled/woodies-cci.pine?raw';
import specialK from './bundled/special-k.pine?raw';
import volumeDelta from './bundled/volume-delta.pine?raw';
import relativeVolume from './bundled/relative-volume.pine?raw';
import netVolume from './bundled/net-volume.pine?raw';
import chaikinOscillator from './bundled/chaikin-oscillator.pine?raw';
import easeOfMovement from './bundled/ease-of-movement.pine?raw';
import forceIndex from './bundled/force-index.pine?raw';
import priceVolumeTrend from './bundled/price-volume-trend.pine?raw';
import negativeVolume from './bundled/negative-volume.pine?raw';
import positiveVolume from './bundled/positive-volume.pine?raw';
import averageDayRange from './bundled/average-day-range.pine?raw';
import choppiness from './bundled/choppiness.pine?raw';
import relativeVolatility from './bundled/relative-volatility.pine?raw';
import massIndex from './bundled/mass-index.pine?raw';
import ulcerIndex from './bundled/ulcer-index.pine?raw';
import bbtrend from './bundled/bbtrend.pine?raw';
import volatilityStop from './bundled/volatility-stop.pine?raw';
import chandeKroll from './bundled/chande-kroll.pine?raw';
import envelope from './bundled/envelope.pine?raw';
import median from './bundled/median.pine?raw';
import regressionChannel from './bundled/regression-channel.pine?raw';
import twap from './bundled/twap.pine?raw';
import macdStrategy from './bundled/macd-strategy.pine?raw';
import rsiStrategy from './bundled/rsi-strategy.pine?raw';
import bollingerStrategy from './bundled/bollinger-strategy.pine?raw';
import maCrossStrategy from './bundled/ma-cross-strategy.pine?raw';
import breakoutStrategy from './bundled/breakout-strategy.pine?raw';
import insideBarStrategy from './bundled/inside-bar-strategy.pine?raw';

const own = (id: string, name: string, legend: string, group: IndicatorGroup, about: string, source: string): BundledScript => ({
  id,
  name,
  ...(legend && { legend }),
  author: TICKR,
  about,
  group,
  source,
});

export const OWN_SCRIPTS: BundledScript[] = [
  own('technical-ratings', 'Technical Ratings', 'Ratings', 'Trend & bands', 'Fifteen averages and eleven oscillators vote; their mean reads from strong sell to strong buy.', technicalRatings),
  own('key-levels', 'Key Levels', '', 'Levels & signals', 'Yesterday’s high, low and close, today’s open, and last week’s and month’s highs and lows.', keyLevels),
  own('higher-candles', 'Higher Timeframe Candles', 'HTF Candles', 'Levels & signals', 'Candles of a longer timeframe drawn behind the chart’s own.', higherCandles),
  own('trading-sessions', 'Trading Sessions', 'Sessions', 'Levels & signals', 'Tokyo, London and New York hours boxed with their range. Hours and colors can be changed.', tradingSessions),
  own('gaps', 'Gaps', '', 'Levels & signals', 'Price gaps, kept until price has crossed them.', gaps),
  own('year-high-low', '52-Week High and Low', '52W', 'Levels & signals', 'The highest and lowest price of the last 52 weeks.', yearHighLow),
  own('auto-fib-extension', 'Auto Fib Extension', '', 'Levels & signals', 'Fibonacci targets measured from the last three swings.', autoFibExtension),
  own('auto-pitchfork', 'Auto Pitchfork', '', 'Levels & signals', 'A pitchfork through the last three swings: original, Schiff, modified Schiff or inside.', autoPitchfork),
  own('rsi-divergence', 'RSI Divergence', 'RSI Div', 'Momentum', 'RSI with labels where it and price turn in opposite directions. Hidden divergences are optional.', rsiDivergence),
  own('ppo', 'Percentage Price Oscillator (PPO)', 'PPO', 'Momentum', 'MACD as a percent of the price, so it can be compared across symbols.', ppo),
  own('pmo', 'Price Momentum Oscillator (PMO)', 'PMO', 'Momentum', 'The rate of change smoothed twice, with a signal line.', pmo),
  own('smi', 'Stochastic Momentum Index (SMI)', 'SMI', 'Momentum', 'Where the close stands from the middle of its recent range, from -100 to 100.', smi),
  own('smi-ergodic', 'SMI Ergodic', '', 'Momentum', 'True strength over short lengths, with its signal and their difference.', smiErgodic),
  own('tsi', 'True Strength Index (TSI)', 'TSI', 'Momentum', 'Momentum smoothed twice and set against its own size.', tsi),
  own('connors-rsi', 'Connors RSI', 'CRSI', 'Momentum', 'The mean of a short RSI, the RSI of the up or down streak, and the rank of today’s change.', connorsRsi),
  own('rank-correlation', 'Rank Correlation Index (RCI)', 'RCI', 'Momentum', 'How closely price rises or falls in step with time, over three lengths.', rankCorrelation),
  own('trend-strength', 'Trend Strength Index', 'Trend Strength', 'Momentum', 'The correlation of price with time: 1 is a straight climb, -1 a straight fall.', trendStrength),
  own('aroon-oscillator', 'Aroon Oscillator', 'Aroon Osc', 'Momentum', 'Aroon up less Aroon down, in one line.', aroonOscillator),
  own('dpo', 'Detrended Price Oscillator (DPO)', 'DPO', 'Momentum', 'Price less an average from half a length ago, to show cycles without the trend.', dpo),
  own('bull-bear-power', 'Bull Bear Power', '', 'Momentum', 'How far highs and lows reach past an average.', bullBearPower),
  own('balance-of-power', 'Balance of Power', 'BOP', 'Momentum', 'Where each bar closed from its open, against its range.', balanceOfPower),
  own('rvgi', 'Relative Vigor Index', 'RVGI', 'Momentum', 'How strongly bars close in their own direction, smoothed, with a signal.', rvgi),
  own('woodies-cci', 'Woodies CCI', '', 'Momentum', 'A fast and a slow CCI, with bars colored once one side has held for six of them.', woodiesCci),
  own('special-k', 'Pring’s Special K', 'Special K', 'Momentum', 'Short, middle and long rates of change in one curve. Needs about 725 bars.', specialK),
  own('volume-delta', 'Volume Delta', '', 'Volume', 'Buying less selling in each bar, judged from the smaller bars inside it. Works for stocks too.', volumeDelta),
  own('relative-volume', 'Relative Volume at Time (RVOL)', 'RVOL', 'Volume', 'The day’s volume so far against what past days had traded by the same time.', relativeVolume),
  own('net-volume', 'Net Volume', '', 'Volume', 'Each bar’s volume, up or down with its close.', netVolume),
  own('chaikin-oscillator', 'Chaikin Oscillator', 'Chaikin Osc', 'Volume', 'A fast less a slow average of the accumulation line.', chaikinOscillator),
  own('ease-of-movement', 'Ease of Movement', 'EOM', 'Volume', 'How far price moves for the volume it takes.', easeOfMovement),
  own('force-index', 'Elder’s Force Index', 'EFI', 'Volume', 'Each change in price times its volume, averaged.', forceIndex),
  own('price-volume-trend', 'Price Volume Trend', 'PVT', 'Volume', 'Volume added up in proportion to each percent change.', priceVolumeTrend),
  own('negative-volume', 'Negative Volume Index (NVI)', 'NVI', 'Volume', 'Price followed only on bars with less volume than the one before.', negativeVolume),
  own('positive-volume', 'Positive Volume Index (PVI)', 'PVI', 'Volume', 'Price followed only on bars with more volume than the one before.', positiveVolume),
  own('average-day-range', 'Average Daily Range (ADR)', 'ADR', 'Volatility', 'How far a usual day goes, and how much of it today has used.', averageDayRange),
  own('choppiness', 'Choppiness Index', 'CHOP', 'Volatility', 'High when price goes sideways, low when it trends.', choppiness),
  own('relative-volatility', 'Relative Volatility Index', 'RVI', 'Volatility', 'RSI worked out from deviation instead of price changes.', relativeVolatility),
  own('mass-index', 'Mass Index', '', 'Volatility', 'Widening ranges, which often come before a turn.', massIndex),
  own('ulcer-index', 'Ulcer Index', '', 'Volatility', 'How deep and how long price stays below its recent high.', ulcerIndex),
  own('bbtrend', 'BBTrend', '', 'Volatility', 'Trend strength from a short and a long pair of Bollinger Bands.', bbtrend),
  own('volatility-stop', 'Volatility Stop', 'VStop', 'Trend & bands', 'An ATR trailing stop that turns once price closes past it.', volatilityStop),
  own('chande-kroll', 'Chande Kroll Stop', 'CKS', 'Trend & bands', 'Stops for long and short positions from recent extremes and ATR.', chandeKroll),
  own('envelope', 'Envelope', 'Env', 'Trend & bands', 'Lines a set percent above and below an average.', envelope),
  own('median', 'Median', '', 'Trend & bands', 'The middle price of the last bars, with an average and ATR bands.', median),
  own('regression-channel', 'Linear Regression Channel', 'LinReg', 'Trend & bands', 'The straight line that fits the last bars best, with lines two deviations either side.', regressionChannel),
  own('twap', 'Time Weighted Average Price (TWAP)', 'TWAP', 'Moving averages', 'The mean price since the session, week, month, quarter or year began.', twap),
  own('macd-strategy', 'MACD Strategy', '', 'Strategies', 'Long when MACD crosses above its signal, short when below.', macdStrategy),
  own('rsi-strategy', 'RSI Strategy', '', 'Strategies', 'Long as RSI leaves oversold, short as it leaves overbought.', rsiStrategy),
  own('bollinger-strategy', 'Bollinger Bands Strategy', '', 'Strategies', 'Trades price coming back inside its bands.', bollingerStrategy),
  own('ma-cross-strategy', 'Moving Average Cross Strategy', '', 'Strategies', 'Long when the fast average crosses above the slow one, short when below.', maCrossStrategy),
  own('breakout-strategy', 'Channel Breakout Strategy', '', 'Strategies', 'Buys a new high and sells a new low of the last bars.', breakoutStrategy),
  own('inside-bar-strategy', 'Inside Bar Strategy', '', 'Strategies', 'Follows the close of a bar that stays inside the one before.', insideBarStrategy),
];
