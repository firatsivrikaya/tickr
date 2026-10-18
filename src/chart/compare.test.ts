import { describe, expect, it } from 'vitest';
import { alignCloses, mergeCandle } from './compare';

const bar = (time: number, close: number) => ({ time, open: close, high: close, low: close, close, volume: 0 });

describe('alignCloses', () => {
  it('forward-fills the other series onto the main timeline', () => {
    const closes = alignCloses([1, 2, 3, 4, 5], [bar(2, 20), bar(4, 40)]);
    expect(closes).toEqual([NaN, 20, 20, 40, 40]);
  });

  it('uses the latest bar at or before each main time', () => {
    expect(alignCloses([10, 20], [bar(5, 1), bar(9, 2), bar(19, 3), bar(25, 4)])).toEqual([2, 3]);
  });
});

describe('mergeCandle', () => {
  it('replaces the forming bar and appends new ones, ignoring stale updates', () => {
    const candles = [bar(1, 1), bar(2, 2)];
    mergeCandle(candles, bar(2, 3));
    mergeCandle(candles, bar(3, 4));
    mergeCandle(candles, bar(1, 9));
    expect(candles.map((c) => c.close)).toEqual([1, 3, 4]);
  });
});
