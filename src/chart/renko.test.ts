import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { atrBox, Renko, renkoBricks } from './renko';

const at = (time: number, close: number, volume = 1): Candle => ({ time, open: close, high: close, low: close, close, volume });
const shape = (bricks: Candle[]) => bricks.map((b) => [b.time, b.open, b.close]);

describe('Renko', () => {
  it('lays a brick for every full box the close moves, two to reverse', () => {
    const bricks = renkoBricks([at(0, 100), at(10, 125), at(20, 118), at(30, 105), at(40, 99), at(50, 111)], 10);
    expect(shape(bricks)).toEqual([
      [10, 110, 120],
      [40, 110, 100],
    ]);
  });

  it('keeps bricks on whole boxes and times apart when one bar makes several', () => {
    const bricks = renkoBricks([at(0, 101), at(1000, 135, 7), at(2000, 104)], 10);
    expect(shape(bricks)).toEqual([
      [1000, 110, 120],
      [1001, 120, 130],
      [2000, 120, 110],
    ]);
    expect(bricks.map((b) => b.volume)).toEqual([8, 0, 1]);
    expect(bricks.every((b) => b.high === Math.max(b.open, b.close) && b.low === Math.min(b.open, b.close))).toBe(true);
  });

  it('previews a forming bar without moving on', () => {
    const renko = new Renko(10);
    renko.step(at(0, 100), true, []);
    const preview: Candle[] = [];
    renko.step(at(1, 131), false, preview);
    expect(preview).toHaveLength(2);
    const committed: Candle[] = [];
    renko.step(at(1, 121), true, committed);
    expect(shape(committed)).toEqual([[1, 110, 120]]);
  });

  it('size the default box by ATR to two significant digits', () => {
    const candles = Array.from({ length: 30 }, (_, i) => ({ time: i, open: 100, high: 101.234, low: 100, close: 100.5, volume: 1 }));
    expect(atrBox(candles)).toBeCloseTo(1.2);
    expect(atrBox([])).toBeNaN();
  });
});
