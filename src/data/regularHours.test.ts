import { describe, expect, it } from 'vitest';
import { regularBase, resampleRegular, sessionBucket } from './regularHours';
import { newYorkTime } from './sessions';
import type { Candle, TradingSession } from './types';

const MIN = 60_000;
const ALPACA = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M'];
const OPEN_OFFSET = (9 * 60 + 30) * MIN;

const day = (d: string, close = '16:00'): TradingSession => ({
  preOpen: newYorkTime(d, '04:00'),
  open: newYorkTime(d, '09:30'),
  close: newYorkTime(d, close),
  postClose: newYorkTime(d, '20:00'),
});
const sessions = [day('2026-11-25'), day('2026-11-27', '13:00')];
const at = (d: string, t: string) => newYorkTime(d, t);

describe('regularBase', () => {
  it('picks the largest native that tiles from the 09:30 open', () => {
    expect(regularBase('1h', ALPACA, OPEN_OFFSET)).toBe('30m');
    expect(regularBase('2h', ALPACA, OPEN_OFFSET)).toBe('30m');
    expect(regularBase('45m', ALPACA, OPEN_OFFSET)).toBe('15m');
    expect(regularBase('30m', ALPACA, OPEN_OFFSET)).toBe('30m');
    expect(regularBase('7m', ALPACA, OPEN_OFFSET)).toBe('1m');
    expect(regularBase('30s', ALPACA, OPEN_OFFSET)).toBeNull();
  });
});

describe('sessionBucket', () => {
  it('anchors bars at the open and ignores extended hours', () => {
    const hour = 60 * MIN;
    expect(sessionBucket(at('2026-11-25', '09:30'), hour, sessions)).toBe(at('2026-11-25', '09:30'));
    expect(sessionBucket(at('2026-11-25', '10:29'), hour, sessions)).toBe(at('2026-11-25', '09:30'));
    expect(sessionBucket(at('2026-11-25', '15:45'), hour, sessions)).toBe(at('2026-11-25', '15:30'));
    expect(sessionBucket(at('2026-11-25', '09:00'), hour, sessions)).toBeNaN();
    expect(sessionBucket(at('2026-11-25', '16:00'), hour, sessions)).toBeNaN();
    expect(sessionBucket(at('2026-11-26', '12:00'), hour, sessions)).toBeNaN();
    expect(sessionBucket(at('2026-11-27', '13:00'), hour, sessions)).toBeNaN();
  });
});

describe('resampleRegular', () => {
  it('builds 1h bars from 09:30 with a short last bar, dropping extended hours', () => {
    // Half-hour bars from 09:00 to 16:30: 09:00 is pre-market and 16:00/16:30 are after hours.
    const base: Candle[] = Array.from({ length: 16 }, (_, i) => {
      const time = at('2026-11-25', '09:00') + i * 30 * MIN;
      return { time, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 10 };
    });
    const bars = resampleRegular(base, 60 * MIN, sessions);
    expect(bars.map((b) => (b.time - at('2026-11-25', '00:00')) / MIN / 60)).toEqual([9.5, 10.5, 11.5, 12.5, 13.5, 14.5, 15.5]);
    // 09:30 bar = 09:30 + 10:00 halves (base indexes 1 and 2).
    expect(bars[0]).toEqual({ time: at('2026-11-25', '09:30'), open: 101, high: 103, low: 100, close: 102.5, volume: 20 });
    // 15:30 bar is only the 15:30 half (index 13), since 16:00 is after hours.
    expect(bars[6]).toEqual({ time: at('2026-11-25', '15:30'), open: 113, high: 114, low: 112, close: 113.5, volume: 10 });
  });

  it('ends early-close sessions at the early close', () => {
    const base: Candle[] = [12, 12.5, 13].map((h, i) => ({
      time: at('2026-11-27', '00:00') + h * 60 * MIN,
      open: i,
      high: i,
      low: i,
      close: i,
      volume: 1,
    }));
    const bars = resampleRegular(base, 60 * MIN, sessions);
    expect(bars.map((b) => b.time)).toEqual([at('2026-11-27', '11:30'), at('2026-11-27', '12:30')]);
    expect(bars[1].volume).toBe(1);
  });
});
