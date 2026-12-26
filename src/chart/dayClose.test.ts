import { describe, expect, it } from 'vitest';
import type { Candle, TradingSession } from '../data/types';
import { utcDay } from '../data/sessions';
import { previousDayClose } from './dayClose';

const H = 3_600_000;
const bar = (hour: number, close: number): Candle => ({ time: hour * H, open: close, high: close, low: close, close, volume: 1 });
const session = (day: number): TradingSession => ({
  open: (day * 24 + 14) * H,
  close: (day * 24 + 20) * H,
  preOpen: (day * 24 + 9) * H,
  nightOpen: (day * 24 + 1) * H,
  postClose: (day * 24 + 24) * H,
});

describe('previousDayClose', () => {
  const candles = [bar(15, 1), bar(19, 2), bar(21, 3), bar(34, 4), bar(39, 5)];

  it('takes the last bar of the day before without sessions', () => {
    expect(previousDayClose(candles, utcDay, null)).toBe(3);
  });

  it('skips extended hours when it knows the sessions', () => {
    expect(previousDayClose(candles, utcDay, [session(0), session(1)])).toBe(2);
  });

  it('has none on the first day', () => {
    expect(previousDayClose(candles.slice(0, 2), utcDay, null)).toBeNull();
    expect(previousDayClose([], utcDay, null)).toBeNull();
  });
});
