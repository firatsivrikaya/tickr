import { describe, expect, it } from 'vitest';
import type { Candle, FundamentalPoint } from '../data/types';
import { indicatorById, type ComputeContext } from './registry';
import { StudyRunner } from './runner';

const DAY = 86_400_000;
const bar = (i: number, close: number): Candle => ({ time: i * DAY, open: close, high: close, low: close, close, volume: 1 });
const filing = (time: number, eps: number | null, revenue = 1000): FundamentalPoint => ({ time, revenue, netIncome: 100, eps, shares: 10, equity: 500 });

const run = (id: string, filings: FundamentalPoint[] | null, closes: number[]) => {
  const ctx: ComputeContext = { intervalMs: DAY, sessionOf: (t) => t, fundamentals: () => filings };
  const r = new StudyRunner(indicatorById(id)!, {}, ctx);
  r.reset(closes.map((c, i) => bar(i, c)));
  return r.series[0].values;
};

describe('fundamental indicators', () => {
  it('measures each bar by the filings published by its close, and nothing before the first', () => {
    const filings = [filing(1.5 * DAY, 2), filing(3 * DAY, 4)];
    expect(run('pe', filings, [10, 20, 30, 40, 50])).toEqual([NaN, 10, 7.5, 10, 12.5]);
  });

  it('leaves P/E empty while the company loses money, and gives the ratios on shares', () => {
    expect(run('pe', [filing(0, -1)], [10, 20])).toEqual([NaN, NaN]);
    expect(run('ps', [filing(0, 1)], [10, 20])).toEqual([0.1, 0.2]);
    expect(run('pb', [filing(0, 1)], [10, 20])).toEqual([0.2, 0.4]);
    expect(run('marketcap', [filing(0, 1)], [1e9])).toEqual([10]);
    expect(run('netmargin', [filing(0, 1)], [1])).toEqual([10]);
  });

  it('plots nothing for a symbol without filings', () => {
    expect(run('eps', null, [10, 20])).toEqual([NaN, NaN]);
  });
});
