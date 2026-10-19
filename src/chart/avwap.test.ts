import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { AnchoredVwap } from './avwap';

const bar = (time: number, price: number, volume: number): Candle => ({ time, open: price, high: price, low: price, close: price, volume });

describe('anchored VWAP', () => {
  it('weights typical price by volume from the anchor bar on', () => {
    const candles = [bar(0, 50, 9), bar(1, 10, 1), bar(2, 20, 3), bar(3, 40, 1)];
    const vwap = new AnchoredVwap(1);
    vwap.update(candles);
    expect([vwap.at(0), vwap.at(1), vwap.at(2), vwap.at(3)]).toEqual([NaN, 10, 17.5, 22]);
  });

  it('extends as bars close and redoes only the forming bar on a tick', () => {
    const candles = [bar(0, 10, 1), bar(1, 20, 1)];
    const vwap = new AnchoredVwap(0);
    vwap.update(candles);
    expect(vwap.at(1)).toBe(15);
    candles[1] = bar(1, 40, 1);
    vwap.update(candles);
    expect(vwap.at(1)).toBe(25);
    candles.push(bar(2, 10, 2));
    vwap.update(candles);
    expect(vwap.at(2)).toBe(17.5);
    expect(vwap.matches(candles, 0)).toBe(true);
    expect(vwap.matches([bar(-1, 1, 1), ...candles], 1)).toBe(false);
  });
});
