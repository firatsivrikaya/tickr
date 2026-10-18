import { describe, expect, it } from 'vitest';
import { volumeProfile } from './profile';

const bar = (open: number, high: number, low: number, close: number, volume: number) => ({ time: 0, open, high, low, close, volume });

describe('volumeProfile', () => {
  it('spreads each bar across the rows it trades through, split by direction', () => {
    // Range 0–4 in 4 rows of 1. The up bar spans rows 0–1, the down bar spans rows 1–3.
    const p = volumeProfile([bar(0, 2, 0, 2, 20), bar(4, 4, 1, 1, 30)], 0, 1, 4, 70)!;
    expect(p.low).toBe(0);
    expect(p.step).toBe(1);
    expect(p.up).toEqual([10, 10, 0, 0]);
    expect(p.down).toEqual([0, 10, 10, 10]);
    expect(p.poc).toBe(1);
  });

  it('conserves total volume', () => {
    const candles = Array.from({ length: 50 }, (_, i) => bar(100 + i, 105 + i * 1.3, 95 + i * 0.7, 101 + i, 1000 + i));
    const p = volumeProfile(candles, 10, 40, 24, 70)!;
    const total = [...p.up, ...p.down].reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(candles.slice(10, 41).reduce((a, c) => a + c.volume, 0), 6);
  });

  it('grows the value area from the point of control toward the heavier side', () => {
    // Row volumes 5, 30, 40, 10, 15 → POC row 2; 70% of 100 = 70 → rows 1–2 (70).
    const rows = [5, 30, 40, 10, 15];
    const candles = rows.map((v, r) => bar(r + 0.2, r + 0.8, r + 0.2, r + 0.8, v));
    candles.push(bar(0, 5, 0, 0, 0));
    const p = volumeProfile(candles, 0, candles.length - 1, 5, 70)!;
    expect(p.poc).toBe(2);
    expect([p.valueLow, p.valueHigh]).toEqual([1, 2]);
  });

  it('puts zero-range bars in a single row and handles a flat window', () => {
    expect(volumeProfile([bar(5, 5, 5, 5, 10)], 0, 0, 10, 70)).toBeNull();
    const p = volumeProfile([bar(1, 1, 1, 1, 7), bar(0, 2, 0, 2, 0)], 0, 1, 2, 70)!;
    expect(p.up[1]).toBe(7);
  });
});
