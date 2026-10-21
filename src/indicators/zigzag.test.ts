import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { ZigZag } from './zigzag';

// Highs peak at bar 2 (15) and bar 9 (18); lows bottom at bar 6 (10). With depth 4 a swing needs 2 bars on each side.
const highs = [11, 12, 15, 13, 12, 12, 11, 12, 13, 18, 14, 13, 13];
const bars: Candle[] = highs.map((h, i) => ({ time: i, open: h - 0.5, high: h, low: h - 1, close: h - 0.5, volume: 1 }));

const run = (deviation: number) => {
  const zz = new ZigZag(4, deviation);
  bars.forEach((c) => zz.step(c, true));
  return zz;
};
const at = (zz: ZigZag) => zz.points().map((p) => [p.index, p.price]);

describe('ZigZag', () => {
  it('joins swings at least the deviation apart, each confirmed by depth / 2 bars on both sides', () => {
    const zz = run(20);
    expect(at(zz)).toEqual([[2, 15], [6, 10], [9, 18]]);
    expect(zz.points().map((p) => p.volume)).toEqual([3, 7, 10]);
    expect(zz.tip).toMatchObject({ index: 11, price: 12, high: false });
  });

  it('moves the last point to a further swing the same way when the one between is too small', () => {
    const zz = run(50);
    expect(at(zz)).toEqual([[9, 18]]);
    expect(zz.tip).toBeNull();
  });

  it('previews a forming bar without changing what is confirmed', () => {
    const zz = new ZigZag(4, 20);
    bars.slice(0, 11).forEach((c) => zz.step(c, true));
    expect(at(zz)).toEqual([[2, 15], [6, 10]]);
    zz.step(bars[11], false);
    expect(at(zz)).toEqual([[2, 15], [6, 10], [9, 18]]);
    zz.step({ ...bars[11], high: 19 }, false);
    expect(at(zz)).toEqual([[2, 15], [6, 10]]);
    expect(zz.pivots).toHaveLength(2);
    zz.step(bars[11], true);
    expect(zz.pivots.map((p) => [p.index, p.price])).toEqual([[2, 15], [6, 10], [9, 18]]);
  });
});
