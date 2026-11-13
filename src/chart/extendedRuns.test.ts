import { describe, expect, it } from 'vitest';
import type { Candle, TradingSession } from '../data/types';
import { eachExtendedRun } from './extendedRuns';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Two New York days counted in hours from the first midnight: 04:00 pre-market, 09:30 open, 16:00 close, 20:00 end.
const SESSIONS: TradingSession[] = [0, 1].map((d) => ({
  preOpen: d * DAY + 4 * HOUR,
  open: d * DAY + 9.5 * HOUR,
  close: d * DAY + 16 * HOUR,
  postClose: d * DAY + 20 * HOUR,
}));

function runs(ms: number) {
  const candles: Candle[] = [];
  for (const d of [0, 1]) {
    for (let t = d * DAY + 4 * HOUR; t < d * DAY + 20 * HOUR; t += ms) {
      candles.push({ time: t, open: 1, high: 1, low: 1, close: 1, volume: 0 });
    }
  }
  const out: string[] = [];
  eachExtendedRun(candles, 0, candles.length - 1, ms, SESSIONS, (first, last, post) => {
    const hour = (i: number) => (candles[i].time % DAY) / HOUR;
    out.push(`${post ? 'post' : 'pre'} ${hour(first)}-${hour(last)}`);
  });
  return out;
}

describe('eachExtendedRun', () => {
  it('tints the pre-market and after hours of each day on a 1h chart, leaving the bar that holds the open plain', () => {
    expect(runs(HOUR)).toEqual(['pre 4-8', 'post 16-19', 'pre 4-8', 'post 16-19']);
  });

  it('tints nothing on a 4h chart, where each session is a single bar', () => {
    expect(runs(4 * HOUR)).toEqual([]);
  });

  it('tints whole 2h bars only', () => {
    expect(runs(2 * HOUR)).toEqual(['pre 4-6', 'post 16-18', 'pre 4-6', 'post 16-18']);
  });

  it('tints up to the open on a 30m chart', () => {
    expect(runs(HOUR / 2)).toEqual(['pre 4-9', 'post 16-19.5', 'pre 4-9', 'post 16-19.5']);
  });
});
