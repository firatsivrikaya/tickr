import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { betaOf, performanceOf } from './infoPanel';

const DAY = 86_400_000;
const bars = (closes: number[], skip: number[] = []) =>
  closes.flatMap((close, i): Candle[] => (skip.includes(i) ? [] : [{ time: i * DAY, open: close, high: close, low: close, close, volume: 0 }]));

// An index alternating +1% and -1% a day, and a stock that moves exactly twice as far each day.
const index: number[] = [100];
const stock: number[] = [50];
for (let i = 1; i <= 300; i++) {
  const r = i % 2 ? 0.01 : -0.01;
  index.push(index[i - 1] * (1 + r));
  stock.push(stock[i - 1] * (1 + 2 * r));
}

describe('beta against the S&P 500', () => {
  it('is how far the stock moves for each move of the index, over the last year of days both traded', () => {
    expect(betaOf(bars(stock), bars(index))).toBeCloseTo(2, 10);
    expect(betaOf(bars(stock), bars(index, [10, 11, 200]))).toBeCloseTo(2, 10);
  });

  it('needs half a year of shared days', () => {
    expect(betaOf(bars(stock.slice(0, 120)), bars(index))).toBeNull();
    expect(betaOf(bars(stock), [])).toBeNull();
  });
});

describe('performance', () => {
  const now = Date.UTC(2026, 10, 12, 15);
  const on = (date: string, close: number, low = close, high = close): Candle => ({ time: Date.parse(date), open: close, high, low, close, volume: 0 });

  it('measures each span from the close on the day it began, or the last close before it', () => {
    const daily = [on('2025-11-12', 50), on('2025-12-31', 80), on('2026-05-12', 100), on('2026-08-12', 125), on('2026-10-09', 160), on('2026-11-05', 250), on('2026-11-11', 190)];
    const { spans } = performanceOf(daily, 200, now);
    expect(spans.map((s) => s.label)).toEqual(['1W', '1M', '3M', '6M', 'YTD', '1Y']);
    expect(spans.map((s) => s.change)).toEqual([200 / 250 - 1, 200 / 160 - 1, 200 / 125 - 1, 1, 1.5, 3]);
  });

  it('leaves a span empty when the bars start after it began', () => {
    const { spans } = performanceOf([on('2026-09-01', 100), on('2026-11-11', 110)], 121, now);
    expect(spans.map((s) => s.change)).toEqual([121 / 100 - 1, 121 / 100 - 1, null, null, null, null]);
  });

  it('gives the range of the last year, stretched by the live price', () => {
    const daily = [on('2025-10-01', 10, 1, 500), on('2026-03-02', 100, 90, 130), on('2026-11-11', 110, 105, 112)];
    expect(performanceOf(daily, 120, now)).toMatchObject({ low: 90, high: 130 });
    expect(performanceOf(daily, 140, now)).toMatchObject({ low: 90, high: 140 });
  });
});
