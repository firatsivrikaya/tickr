import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { betaOf } from './infoPanel';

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
