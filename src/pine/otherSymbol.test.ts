import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { utcDay } from '../data/sessions';
import { StudyRunner } from '../indicators/runner';
import { run, script } from './testkit.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const V6 = '//@version=6\nindicator("t")\n';

const bar = (time: number, close: number): Candle => ({ time, open: close, high: close + 1, low: close - 1, close, volume: 1 });
// Two days of hourly chart bars, and the other symbol's: its hours closing at 100 + the hour, and its days.
const chart = Array.from({ length: 48 }, (_, h) => bar(h * HOUR, 1));
const spyHours = Array.from({ length: 48 }, (_, h) => bar(h * HOUR, 100 + h));
const spyDays = [bar(0, 123), bar(DAY, 147)];

const ctx = (series: Record<string, Candle[]>) => ({ intervalMs: HOUR, sessionOf: utcDay, intrabars: (key: string) => series[key] ?? null });
const values = (source: string, series: Record<string, Candle[]>) =>
  run(script(`${V6}${source}`).def('o'), chart, {}, ctx(series)).series.map((s) => s.values);

describe('request.security on another symbol', () => {
  it("reads the other symbol's bar at the chart's time, and asks the chart for its bars", () => {
    const def = script(`${V6}plot(request.security("AMEX:SPY", timeframe.period, close))`).def('o');
    const runner = run(def, chart, {}, ctx({ 'AMEX:SPY|': spyHours }));
    expect(runner.series[0].values).toEqual(spyHours.map((b) => b.close));
    expect(runner.intrabars).toEqual(['AMEX:SPY|']);
  });

  it('carries the last value over hours the other market has no bar, or gives na with gaps on', () => {
    const closed = spyHours.filter((b) => b.time < 5 * HOUR || b.time >= 8 * HOUR);
    const [held, gapped] = values(
      'plot(request.security("AMEX:SPY", "", close))\nplot(request.security("AMEX:SPY", "", close, gaps = barmerge.gaps_on))',
      { 'AMEX:SPY|': closed },
    );
    expect(held.slice(3, 9)).toEqual([103, 104, 104, 104, 104, 108]);
    expect(gapped.slice(3, 9)).toEqual([103, 104, NaN, NaN, NaN, 108]);
  });

  it("computes the expression on the other symbol's bars, with its own history", () => {
    const [ratio] = values('plot(close / request.security("SPY", "", ta.sma(close, 2)))', { 'SPY|': spyHours });
    expect(ratio[0]).toBeNaN();
    expect(ratio[1]).toBeCloseTo(1 / 100.5);
    expect(ratio[47]).toBeCloseTo(1 / 146.5);
  });

  it("shows a longer timeframe's value once its bar closes, or the forming one with lookahead", () => {
    const [daily, ahead] = values(
      'plot(request.security("BINANCE:ETHUSDT", "D", close))\nplot(request.security("BINANCE:ETHUSDT", "D", close, lookahead = barmerge.lookahead_on))',
      { 'BINANCE:ETHUSDT|D': spyDays },
    );
    expect(daily.slice(0, 23).every(Number.isNaN)).toBe(true);
    expect(daily.slice(23, 47)).toEqual(Array(24).fill(123));
    expect(daily[47]).toBe(147);
    expect(ahead.slice(0, 24)).toEqual(Array(24).fill(123));
    expect(ahead.slice(24)).toEqual(Array(24).fill(147));
  });

  it('gives na until the bars arrive, and the same values live as in a full run', () => {
    expect(values('plot(request.security("SPY", "", close))', {})[0].every(Number.isNaN)).toBe(true);
    const def = script(`${V6}plot(request.security("SPY", "", ta.ema(close, 3)))`).def('o');
    const full = run(def, chart, {}, ctx({ 'SPY|': spyHours }));
    const arrived = spyHours.slice(0, 10);
    const live = new StudyRunner(def, {}, ctx({ 'SPY|': arrived }));
    live.reset(chart.slice(0, 10));
    for (let h = 10; h < chart.length; h++) {
      live.commit(chart[h - 1]);
      arrived.push({ ...spyHours[h], close: 0 });
      live.tip(chart[h]);
      arrived[arrived.length - 1] = spyHours[h];
      live.tip(chart[h]);
    }
    expect(live.series[0].values).toEqual(full.series[0].values);
  });
});
