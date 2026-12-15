import { describe, expect, it } from 'vitest';
import { addBookSample, heatStep, newBookHeat } from './bookHeat';
import type { OrderBook } from '../data/types';

const T0 = Date.UTC(2026, 9, 20, 12, 0);
const book = (time: number, bids: [number, number][], asks: [number, number][]): OrderBook => ({ bids: new Map(bids), asks: new Map(asks), time, low: -Infinity, high: Infinity });

describe('book heat', () => {
  it('groups prices into rows of about a ten-thousandth of the price', () => {
    expect(heatStep(82_000)).toBe(5);
    expect(heatStep(2_450)).toBeCloseTo(0.2);
    expect(heatStep(0.19)).toBeCloseTo(0.00001);
  });

  it("averages each bar's resting size per row over its samples, and keeps the latest book as it stands", () => {
    const heat = newBookHeat();
    addBookSample(heat, book(T0 + 1000, [[99_998, 1], [99_996, 2]], [[100_002, 3]]), '1m');
    addBookSample(heat, book(T0 + 2000, [[99_998, 3]], [[100_002, 3]]), '1m');
    addBookSample(heat, book(T0 + 61_000, [[99_998, 7]], [[100_002, 1]]), '1m');
    expect(heat.step).toBe(10);
    const first = heat.columns.get(T0)!;
    expect(first.samples).toBe(2);
    expect(first.sums.get(10_000)! / first.samples).toBe(6);
    expect(heat.columns.get(T0 + 60_000)!.sums.get(10_000)).toBe(8);
    expect(heat.latest.get(10_000)).toBe(8);
    expect(heat.scale).toBe(8);
  });
});
