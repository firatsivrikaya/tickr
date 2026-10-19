import { describe, expect, it } from 'vitest';
import { utcDay } from '../data/sessions';
import { resample } from '../data/resample';
import { UTC_CALENDAR } from '../data/intervals';
import type { Candle } from '../data/types';
import { defaultParams, indicatorById } from './registry';
import { StudyRunner } from './runner';
import { onTimeframe, supportsTimeframe, timeframesFor } from './timeframe';

const HOUR = 3_600_000;
const candles: Candle[] = Array.from({ length: 200 }, (_, i) => {
  const close = 100 + 10 * Math.sin(i / 9) + (i % 5);
  return { time: i * HOUR, open: close - 1, high: close + 2, low: close - 2, close, volume: 10 + i };
});
const ctx = { intervalMs: HOUR, sessionOf: utcDay };

describe('indicators on a longer timeframe', () => {
  it('shows on each bar the value of the last closed longer bar', () => {
    const rsi = indicatorById('rsi')!;
    const params = defaultParams(rsi);
    const direct = new StudyRunner(rsi, params, { ...ctx, intervalMs: 4 * HOUR });
    direct.reset(resample(candles, '4h', UTC_CALENDAR));
    const on4h = new StudyRunner(onTimeframe(rsi, '4h'), params, ctx);
    on4h.reset(candles);
    const want = candles.map((_, i) => direct.series[0].values[Math.floor(i / 4) - 1] ?? NaN);
    expect(on4h.series[0].values).toEqual(want);
    expect(on4h.def.label(params)).toBe('RSI 14 · 4h');
  });

  it('warms up on bars of the longer interval from before the chart, so the first chart bar has a value', () => {
    const rsi = indicatorById('rsi')!;
    const params = defaultParams(rsi);
    const all = resample(candles, '4h', UTC_CALENDAR);
    const direct = new StudyRunner(rsi, params, { ...ctx, intervalMs: 4 * HOUR });
    direct.reset(all);
    // The chart starts 30 four-hour bars in; those 30 come from the fetched history.
    const chart = candles.slice(120);
    const warmed = new StudyRunner(onTimeframe(rsi, '4h'), params, { ...ctx, history: () => all.slice(0, 30) });
    warmed.reset(chart);
    const want = chart.map((_, i) => direct.series[0].values[30 + Math.floor(i / 4) - 1]);
    expect(warmed.series[0].values).toEqual(want);
    expect(Number.isFinite(warmed.series[0].values[0])).toBe(true);
  });

  it('falls back to the chart’s bars when the timeframe isn’t longer', () => {
    const sma = indicatorById('sma')!;
    const params = defaultParams(sma);
    const plain = new StudyRunner(sma, params, ctx);
    plain.reset(candles);
    const same = new StudyRunner(onTimeframe(sma, '1h'), params, ctx);
    same.reset(candles);
    expect(same.series[0].values).toEqual(plain.series[0].values);
  });

  it('is offered for built-in indicators and only longer timeframes', () => {
    expect(supportsTimeframe(indicatorById('rsi')!)).toBe(true);
    expect(supportsTimeframe(indicatorById('funding')!)).toBe(false);
    expect(timeframesFor(HOUR)[0]).toBe('2h');
  });
});
