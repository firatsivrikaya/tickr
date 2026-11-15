import { describe, expect, it } from 'vitest';
import type { Candle, TradingSession } from '../data/types';
import { eachExtendedRun } from './extendedRuns';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Two New York days counted in hours from the first midnight: overnight from 20:00 the evening before, 04:00
// pre-market, 09:30 open, 16:00 close, 20:00 end.
const SESSIONS: TradingSession[] = [0, 1].map((d) => ({
  nightOpen: d * DAY - 4 * HOUR,
  preOpen: d * DAY + 4 * HOUR,
  open: d * DAY + 9.5 * HOUR,
  close: d * DAY + 16 * HOUR,
  postClose: d * DAY + 20 * HOUR,
}));

function runs(ms: number) {
  const candles: Candle[] = [];
  for (let t = 4 * HOUR; t < DAY + 20 * HOUR; t += ms) {
    candles.push({ time: t, open: 1, high: 1, low: 1, close: 1, volume: 0 });
  }
  const out: string[] = [];
  eachExtendedRun(candles, 0, candles.length - 1, ms, SESSIONS, (first, last, part) => {
    out.push(`${part} ${candles[first].time / HOUR}-${candles[last].time / HOUR}`);
  });
  return out;
}

describe('eachExtendedRun', () => {
  it('tints the pre-market, after hours and overnight on a 1h chart, leaving the bar that holds the open plain', () => {
    expect(runs(HOUR)).toEqual(['pre 4-8', 'post 16-19', 'night 20-27', 'pre 28-32', 'post 40-43']);
  });

  it('tints only the overnight on a 4h chart, where pre-market and after hours are a single bar each', () => {
    expect(runs(4 * HOUR)).toEqual(['night 20-24']);
  });

  it('tints whole 2h bars only', () => {
    expect(runs(2 * HOUR)).toEqual(['pre 4-6', 'post 16-18', 'night 20-26', 'pre 28-30', 'post 40-42']);
  });

  it('tints up to the open on a 30m chart', () => {
    expect(runs(HOUR / 2)).toEqual(['pre 4-9', 'post 16-19.5', 'night 20-27.5', 'pre 28-33', 'post 40-43.5']);
  });

  it('tints a market without overnight trading as before', () => {
    const plain = SESSIONS.map((s) => ({ ...s, nightOpen: s.preOpen }));
    const candles: Candle[] = [16, 17, 18, 19, 28, 29].map((h) => ({ time: h * HOUR, open: 1, high: 1, low: 1, close: 1, volume: 0 }));
    const out: string[] = [];
    eachExtendedRun(candles, 0, candles.length - 1, HOUR, plain, (first, last, part) => out.push(`${part} ${first}-${last}`));
    expect(out).toEqual(['post 0-3', 'pre 4-5']);
  });
});
