import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { defaultParams, indicatorById } from './registry';
import { StudyRunner } from './runner';

const H = 3_600_000;
const bar = (i: number, volume: number, buyVolume?: number): Candle => ({
  time: i * H,
  open: 1,
  high: 1,
  low: 1,
  close: 1,
  volume,
  buyVolume,
});

describe('cumulative volume delta', () => {
  const def = indicatorById('cvd')!;
  const candles = [bar(0, 10, 7), bar(1, 10, 2), bar(2, 4), bar(3, 6, 6), bar(24, 10, 10)];
  const run = (params: Record<string, number>) => {
    const ctx = { intervalMs: H, sessionOf: (t: number) => Math.floor(t / (24 * H)) };
    const r = new StudyRunner(def, { ...defaultParams(def), ...params }, ctx);
    r.reset(candles);
    return r.series.map((s) => s.values);
  };

  it('draws candles from the total before each bar to the total after it, starting over each day', () => {
    expect(run({})).toEqual([
      [4, -2, NaN, 4, 10],
      [0, 4, NaN, -2, 0],
    ]);
  });

  it('draws the same totals as a line, and can run on without resetting', () => {
    expect(run({ style: 1 })).toEqual([[4, -2, NaN, 4, 10]]);
    expect(run({ style: 1, reset: 1 })).toEqual([[4, -2, NaN, 4, 14]]);
  });
});
