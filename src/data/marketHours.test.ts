import { describe, expect, it } from 'vitest';
import { extendedQuote, marketState } from './marketHours';
import { newYorkTime } from './sessions';
import type { TradingSession } from './types';

const day = (d: string, close = '16:00', post = '20:00'): TradingSession => ({
  nightOpen: newYorkTime(d, '04:00'),
  preOpen: newYorkTime(d, '04:00'),
  open: newYorkTime(d, '09:30'),
  close: newYorkTime(d, close),
  postClose: newYorkTime(d, post),
});

// Thanksgiving week 2026: Wednesday normal, Thursday closed, Friday closes early, then Monday.
const sessions = [day('2026-11-25'), day('2026-11-27', '13:00', '17:00'), day('2026-11-30')];
const at = (d: string, t: string) => newYorkTime(d, t);

describe('newYorkTime', () => {
  it('converts New York wall time across daylight saving', () => {
    expect(newYorkTime('2026-07-01', '09:30')).toBe(Date.UTC(2026, 6, 1, 13, 30));
    expect(newYorkTime('2026-12-01', '09:30')).toBe(Date.UTC(2026, 11, 1, 14, 30));
  });
});

describe('marketState', () => {
  it('walks through pre-market, regular hours and after hours', () => {
    expect(marketState(sessions, at('2026-11-25', '08:00'))).toEqual({
      phase: 'pre',
      changesAt: at('2026-11-25', '09:30'),
      nextOpen: at('2026-11-25', '09:30'),
      holiday: false,
    });
    expect(marketState(sessions, at('2026-11-25', '12:00'))).toEqual({
      phase: 'open',
      changesAt: at('2026-11-25', '16:00'),
      nextOpen: at('2026-11-27', '09:30'),
      holiday: false,
    });
    expect(marketState(sessions, at('2026-11-25', '17:00')).phase).toBe('post');
  });

  it('is closed over the holiday and points at the next open', () => {
    expect(marketState(sessions, at('2026-11-26', '12:00'))).toEqual({
      phase: 'closed',
      changesAt: at('2026-11-27', '04:00'),
      nextOpen: at('2026-11-27', '09:30'),
      holiday: true,
    });
  });

  it('calls only a skipped weekday a holiday', () => {
    expect(marketState(sessions, at('2026-11-26', '22:00')).holiday).toBe(true);
    expect(marketState(sessions, at('2026-11-25', '21:00')).holiday).toBe(false);
    expect(marketState(sessions, at('2026-11-27', '02:00')).holiday).toBe(false);
    expect(marketState(sessions, at('2026-11-28', '10:00')).holiday).toBe(false);
  });

  it('follows early closes', () => {
    expect(marketState(sessions, at('2026-11-27', '13:30'))).toEqual({
      phase: 'post',
      changesAt: at('2026-11-27', '17:00'),
      nextOpen: at('2026-11-30', '09:30'),
      holiday: false,
    });
    expect(marketState(sessions, at('2026-11-28', '10:00')).nextOpen).toBe(at('2026-11-30', '09:30'));
  });

  it('reports no next open past the end of the calendar', () => {
    expect(marketState(sessions, at('2026-12-01', '21:00'))).toEqual({
      phase: 'closed',
      changesAt: null,
      nextOpen: null,
      holiday: false,
    });
  });
});

describe('extendedQuote', () => {
  const tick = (price: number, time: number, change = 0) => ({ symbol: 'NASDAQ:X', price, change, changePct: 1, regularClose: 100, time });

  it('shows after-hours trades against the regular close while after-hours runs, and not once the market is shut', () => {
    expect(extendedQuote(sessions, tick(98, at('2026-11-25', '17:00')), at('2026-11-25', '18:00'))).toEqual({
      label: 'After hours',
      price: 98,
      change: -2,
      changePct: -2,
    });
    expect(extendedQuote(sessions, tick(98, at('2026-11-25', '19:59')), at('2026-11-26', '12:00'))).toBeNull();
  });

  it('shows pre-market trades against the previous close', () => {
    expect(extendedQuote(sessions, tick(103, at('2026-11-27', '08:00'), 3), at('2026-11-27', '08:01'))).toEqual({
      label: 'Pre-market',
      price: 103,
      change: 3,
      changePct: 1,
    });
  });

  it('hides during regular hours and when the latest trade was a regular one', () => {
    expect(extendedQuote(sessions, tick(101, at('2026-11-25', '17:00')), at('2026-11-25', '12:00'))).toBeNull();
    expect(extendedQuote(sessions, tick(101, at('2026-11-25', '15:59')), at('2026-11-25', '18:00'))).toBeNull();
  });
});

describe('overnight prices', () => {
  it('shows overnight trades against the regular close', () => {
    const t = { symbol: 'NASDAQ:X', price: 101, change: 0, changePct: 0, regularClose: 100, time: at('2026-11-25', '22:00'), extended: 'overnight' as const, delayed: true };
    expect(extendedQuote(sessions, t, at('2026-11-25', '22:20'))).toEqual({ label: 'Overnight', price: 101, change: 1, changePct: 1, delayed: true });
  });
});
