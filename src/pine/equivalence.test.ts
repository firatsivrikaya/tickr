import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { utcDay } from '../data/sessions';
import { intervalMs } from '../data/intervals';
import btc from '../indicators/fixtures/btcusdt-1h.json';
import doge from '../indicators/fixtures/dogeusdt-1d.json';
import { defaultParams, guidesOf, indicatorById, type IndicatorDef } from '../indicators/registry.ts';
import { StudyRunner } from '../indicators/runner.ts';
import { expectStreamingMatches, script } from './testkit.ts';
import { fixtureCandles } from '../indicators/fixtures/candles';

const SMA = `//@version=5
indicator("SMA", overlay=true)
length = input.int(9, "Length", minval=1)
plot(ta.sma(close, length), "SMA", color=color.yellow)
`;

const EMA = `//@version=5
indicator("EMA", overlay=true)
length = input.int(9, "Length", minval=1)
plot(ta.ema(close, length), "EMA", color=color.blue)
`;

const RSI = `//@version=5
indicator("RSI")
length = input.int(14, "Length")
rsi = ta.rsi(close, length)
plot(rsi, "RSI", color=color.purple)
plot(ta.sma(rsi, 14), "RSI-based MA", color=color.yellow)
hline(70, "Overbought")
hline(50, "Middle Band")
hline(30, "Oversold")
`;

const MACD = `//@version=5
indicator("MACD")
fast = input.int(12, "Fast length")
slow = input.int(26, "Slow length")
signal = input.int(9, "Signal length")
[macdLine, signalLine, hist] = ta.macd(close, fast, slow, signal)
rising = hist >= hist[1]
histColor = hist >= 0 ? (rising ? #26a69a : #b2dfdb) : (rising ? #ffcdd2 : #ff5252)
plot(hist, "Hist", color=histColor, style=plot.style_histogram)
plot(macdLine, "MACD", color=color.blue)
plot(signalLine, "Signal", color=color.orange)
hline(0)
`;

const BB = `//@version=5
indicator("Bollinger Bands", overlay=true)
length = input.int(20, "Length")
mult = input.float(2.0, "StdDev")
[basis, upper, lower] = ta.bb(close, length, mult)
u = plot(upper, "Upper", color=#3fb6c6)
plot(basis, "Basis", color=#e8833a)
l = plot(lower, "Lower", color=#3fb6c6)
fill(u, l, color=color.new(#3fb6c6, 93))
`;

const BB_MANUAL = `//@version=5
indicator("Manual BB", overlay=true)
length = input.int(20)
mult = input.float(2.0)
basis = ta.sma(close, length)
dev = mult * ta.stdev(close, length)
plot(basis + dev)
plot(basis)
plot(basis - dev)
`;

const SUPERTREND = `//@version=5
indicator("SuperTrend", overlay=true)
atrPeriod = input.int(10, "ATR length")
factor = input.float(3.0, "Multiplier", step=0.1)
labels = input.bool(false, "Buy and sell labels")
[st, direction] = ta.supertrend(factor, atrPeriod)
plot(direction < 0 ? st : na, "Up", color=#26b67f, style=plot.style_linebr)
plot(direction > 0 ? st : na, "Down", color=#ef4f5f, style=plot.style_linebr)
plot(barstate.isfirst ? na : (open + close) / 2, "Body middle", display=display.none)
plotshape(labels and direction < 0 and direction[1] > 0 ? st : na, "Buy", shape.labelup, location.absolute, #26b67f, text="Buy")
plotshape(labels and direction > 0 and direction[1] < 0 ? st : na, "Sell", shape.labeldown, location.absolute, #ef4f5f, text="Sell")
`;

// Written out by hand: ATR bands that only tighten until price closes through them, and a trend that flips
// when the close crosses the band on the side opposite the current trend.
const SUPERTREND_MANUAL = `//@version=5
indicator("Manual SuperTrend", overlay=true)
atrPeriod = input.int(10, "ATR length")
factor = input.float(3.0, "Multiplier")
labels = input.bool(false, "Buy and sell labels")
atr = ta.atr(atrPeriod)
var float upper = na
var float lower = na
var int trend = 1
if not na(atr)
    basicUpper = hl2 + factor * atr
    basicLower = hl2 - factor * atr
    fresh = na(upper)
    upper := fresh or basicUpper < upper or close[1] > upper ? basicUpper : upper
    lower := fresh or basicLower > lower or close[1] < lower ? basicLower : lower
    if trend == -1 and close > upper
        trend := 1
    else if trend == 1 and close < lower
        trend := -1
dir = na(atr) ? 0 : trend
line = dir == 1 ? lower : upper
plot(dir == 1 ? line : na, "Up", color=#26b67f)
plot(dir == -1 ? line : na, "Down", color=#ef4f5f)
plot(barstate.isfirst ? na : (open + close) / 2, "Body middle", display=display.none)
plotshape(labels and dir[1] == -1 and dir == 1 ? line : na, "Buy", shape.labelup, location.absolute, #26b67f, text="Buy")
plotshape(labels and dir[1] == 1 and dir == -1 ? line : na, "Sell", shape.labeldown, location.absolute, #ef4f5f, text="Sell")
`;

const CASES: [string, string, string, number[]?][] = [
  ['sma', 'SMA', SMA],
  ['ema', 'EMA', EMA],
  ['rsi', 'RSI', RSI],
  ['macd', 'MACD', MACD],
  ['bb', 'BB via ta.bb', BB],
  ['bb', 'BB from sma + stdev', BB_MANUAL],
  ['supertrend', 'SuperTrend via ta.supertrend', SUPERTREND],
  ['supertrend', 'SuperTrend written by hand', SUPERTREND_MANUAL],
];

const datasets = [
  { name: 'BTCUSDT 1h', fx: btc },
  { name: 'DOGEUSDT 1d', fx: doge },
];

const sameValue = (a: number, b: number) =>
  (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1e-12);

describe.each(datasets)('Pine scripts match the built-in indicators on $name', ({ fx }) => {
  const candles: Candle[] = fixtureCandles(fx);
  const context = { intervalMs: intervalMs(fx.interval as never), sessionOf: utcDay };

  it.each(CASES)('%s: %s', (id, _, source) => {
    const builtin = indicatorById(id) as IndicatorDef;
    const ours = script(source).def(`script-${id}`);
    // SuperTrend's Buy and sell labels are off by default, as on TradingView; they're switched on to compare them.
    const labels = id === 'supertrend';
    const expected = new StudyRunner(builtin, { ...defaultParams(builtin), ...(labels && { labels: 1 }) }, context);
    const actual = new StudyRunner(ours, { ...defaultParams(ours), ...(labels && { Buy_and_sell_labels: 1 }) }, context);
    expected.reset(candles);
    actual.reset(candles);

    expect(actual.series.length).toBe(expected.series.length);
    expected.series.forEach((s, k) => {
      const got = actual.series[k].values;
      expect(got.length).toBe(s.values.length);
      const defined = s.values.filter(Number.isFinite).length;
      expect(defined).toBeGreaterThan(candles.length / 4);
      for (let i = 0; i < s.values.length; i++) {
        if (!sameValue(got[i], s.values[i])) {
          expect.fail(`${s.label} at bar ${i}: ${got[i]} vs ${s.values[i]}`);
        }
      }
      if (id === 'macd' && k === 0) {
        expect(actual.series[k].colors).toEqual(s.colors);
      }
    });
    const guides = (def: IndicatorDef) => guidesOf(def).map((g) => g.value).sort();
    expect(guides(ours)).toEqual(guides(builtin));

    const markers = (r: StudyRunner) => [...r.markers, ...r.tipMarkers];
    expect(markers(actual).length).toBe(markers(expected).length);
    markers(expected).forEach((m, k) => {
      const got = markers(actual)[k];
      expect({ ...got, price: 0 }).toEqual({ ...m, price: 0 });
      expect(sameValue(got.price, m.price)).toBe(true);
    });
    if (id === 'supertrend') {
      expect(markers(expected).length).toBeGreaterThan(4);
    }
  });
});

describe('Pine scripts stream like a full recompute', () => {
  const candles: Candle[] = fixtureCandles(btc);
  it.each(CASES)('%s: %s', (id, _, source) => {
    expectStreamingMatches(script(source).def(`script-${id}`), candles);
  });
});
