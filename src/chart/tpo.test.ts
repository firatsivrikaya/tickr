import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { tpoLetter, tpoProfile, tpoRowSize, valueArea } from './tpo';

const bar = (time: number, low: number, high: number): Candle => ({ time, open: low, high, low, close: high, volume: 1 });
const MIN = 60_000;

describe('TPO', () => {
  it('letters blocks A to Z, then a to z, then again', () => {
    expect([0, 25, 26, 51, 52].map(tpoLetter).join('')).toBe('AZazA');
  });

  it('marks every row a block trades through, stacking letters from the left', () => {
    // Two 30-minute blocks of 15-minute bars: A trades rows 0–2, B rows 1–3.
    const bars = [bar(0, 100, 105), bar(15 * MIN, 104, 120), bar(30 * MIN, 110, 125), bar(45 * MIN, 112, 130)];
    const p = tpoProfile(bars, 0, 3, 10, 30 * MIN)!;
    expect(p.base).toBe(10);
    expect(Array.from(p.counts)).toEqual([1, 2, 2, 1]);
    expect(p.cells).toEqual([
      [0, 0, 1, 0, 2, 0],
      [1, 1, 2, 1, 3, 0],
    ]);
    expect([p.ibLow, p.ibHigh]).toEqual([0, 3]);
  });

  it('grows the value area from the POC a row at a time toward the busier side', () => {
    // 20 letters: 70% is 14. From the POC (row 3, 6) add row 2 (4) over row 4 (3), then row 4 (3) over row 1 (2),
    // then rows 5 and 1 tie at 2 and as near the POC, so the higher, row 5, makes 15.
    const counts = Int32Array.from([1, 2, 4, 6, 3, 2, 2]);
    expect(valueArea(counts)).toEqual({ poc: 3, valueLow: 2, valueHigh: 5 });
  });

  it('breaks a tie between the rows above and below toward the higher one', () => {
    expect(valueArea(Int32Array.from([3, 5, 3]))).toEqual({ poc: 1, valueLow: 1, valueHigh: 2 });
  });

  it('sizes rows to fit about 80 on the chart, rounded to TradingView’s increments', () => {
    // An 800-point range in 0.01 ticks: 80,000 ticks over 80 rows is 1,000, a multiple of 500.
    const bars = [bar(0, 1000, 1800)];
    expect(tpoRowSize(bars, 0, 0.01)).toBeCloseTo(10);
    // 4,000 ticks over 80 rows is 50, a multiple of 5.
    expect(tpoRowSize([bar(0, 0, 40)], 0, 0.01)).toBeCloseTo(0.5);
    // Under 2.5 ticks a row rounds down to nothing, so it takes one tick.
    expect(tpoRowSize([bar(0, 0, 1)], 0, 0.01)).toBeCloseTo(0.01);
  });
});
