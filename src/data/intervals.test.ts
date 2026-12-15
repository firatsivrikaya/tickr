import { describe, expect, it } from 'vitest';
import { TIMEFRAMES } from '../../shared/stocks';
import {
  NEW_YORK_CALENDAR,
  UTC_CALENDAR,
  baseInterval,
  intervalLabel,
  intervalMs,
  intervalName,
  isInterval,
  parseInterval,
  parseMoment,
  periodStart,
} from './intervals';

const BINANCE = ['1s', '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'];
const ALPACA = Object.keys(TIMEFRAMES);

describe('parseInterval', () => {
  it.each([
    ['5', '5m'],
    ['45 min', '45m'],
    ['90s', '90s'],
    ['60s', '1m'],
    ['120', '2h'],
    ['4H', '4h'],
    ['24h', '1d'],
    ['D', '1d'],
    ['1D', '1d'],
    ['2w', '2w'],
    ['M', '1M'],
    ['3M', '3M'],
    ['6mo', '6M'],
  ])('%s → %s', (text, expected) => expect(parseInterval(text)).toBe(expected));

  it.each(['', '0', '-5', '1.5h', 'abc', '5x', '100000s', 'BTCUSDT'])('rejects %j', (text) => {
    expect(parseInterval(text)).toBeNull();
  });

  it('recognises only canonical ids as stored intervals', () => {
    expect(isInterval('4h')).toBe(true);
    expect(isInterval('240m')).toBe(false);
    expect(isInterval('1D')).toBe(false);
    expect(isInterval(42)).toBe(false);
  });

  it('labels and sizes intervals', () => {
    expect(['1d', '2w', '1M', '7m'].map(intervalLabel)).toEqual(['1D', '2W', '1M', '7m']);
    expect(intervalMs('90s')).toBe(90_000);
    expect(intervalMs('3h')).toBe(10_800_000);
  });
});

describe('periodStart', () => {
  const t = Date.UTC(2024, 6, 17, 13, 47, 31);

  it('anchors intraday buckets to the start of the day', () => {
    // 13:47 is minute 827 of the day; 7-minute buckets start at minute 826.
    expect(periodStart(t, '7m', UTC_CALENDAR)).toBe(Date.UTC(2024, 6, 17, 13, 46));
    expect(periodStart(t, '90m', UTC_CALENDAR)).toBe(Date.UTC(2024, 6, 17, 13, 30));
    expect(periodStart(t, '15s', UTC_CALENDAR)).toBe(Date.UTC(2024, 6, 17, 13, 47, 30));
    // 13:47 UTC is 09:47 in New York (EDT), so 2-hour buckets from New York midnight start at 08:00 local.
    expect(periodStart(t, '2h', NEW_YORK_CALENDAR)).toBe(Date.UTC(2024, 6, 17, 12));
  });

  it('groups days, weeks and months on calendar boundaries', () => {
    // 17 Jul 2024 is day 19921 since the epoch; 2-day groups start on even days, i.e. 16 Jul.
    expect(periodStart(t, '2d', UTC_CALENDAR)).toBe(Date.UTC(2024, 6, 16));
    expect(periodStart(t, '1w', UTC_CALENDAR)).toBe(Date.UTC(2024, 6, 15));
    expect(periodStart(t, '3M', UTC_CALENDAR)).toBe(Date.UTC(2024, 6, 1));
    expect(periodStart(Date.UTC(2024, 4, 9), '3M', UTC_CALENDAR)).toBe(Date.UTC(2024, 3, 1));
    expect(periodStart(t, '1d', NEW_YORK_CALENDAR)).toBe(Date.UTC(2024, 6, 17, 4));
    expect(periodStart(t, '1M', NEW_YORK_CALENDAR)).toBe(Date.UTC(2024, 6, 1, 4));
  });

  it('is idempotent on its own output', () => {
    for (const iv of ['7m', '45m', '3h', '2d', '2w', '6M']) {
      const start = periodStart(t, iv, NEW_YORK_CALENDAR);
      expect(periodStart(start, iv, NEW_YORK_CALENDAR)).toBe(start);
    }
  });
});

describe('baseInterval', () => {
  it('uses natives directly and builds others from the largest exact divisor', () => {
    expect(baseInterval('4h', BINANCE)).toBe('4h');
    expect(baseInterval('45m', BINANCE)).toBe('15m');
    expect(baseInterval('7m', BINANCE)).toBe('1m');
    expect(baseInterval('10h', BINANCE)).toBe('2h');
    expect(baseInterval('10s', BINANCE)).toBe('1s');
    expect(baseInterval('2d', BINANCE)).toBe('1d');
    expect(baseInterval('6d', BINANCE)).toBe('1d');
    expect(baseInterval('3M', BINANCE)).toBe('1M');
  });

  it('returns null when the provider has nothing to build from', () => {
    expect(baseInterval('30s', ALPACA)).toBeNull();
    expect(baseInterval('2h', ALPACA)).toBe('1h');
    expect(baseInterval('3m', ALPACA)).toBe('1m');
  });

  it('cuts a stock 4h bar at 04:00, 08:00, 12:00 and 16:00 in New York, summer and winter', () => {
    expect(baseInterval('4h', ALPACA)).toBe('1h');
    expect(periodStart(Date.UTC(2026, 10, 6, 18, 15), '4h', NEW_YORK_CALENDAR)).toBe(Date.UTC(2026, 10, 6, 17));
    expect(periodStart(Date.UTC(2026, 6, 17, 17, 15), '4h', NEW_YORK_CALENDAR)).toBe(Date.UTC(2026, 6, 17, 16));
  });

  it('builds weeks and months from days when the provider has no calendar-aligned bars of its own', () => {
    expect(baseInterval('1w', ['1h', '1d'])).toBe('1d');
    expect(baseInterval('3M', ['1h', '1d'])).toBe('1d');
    expect(baseInterval('1w', ['1h'])).toBeNull();
    expect(baseInterval('2d', ['1h'])).toBeNull();
  });
});

describe('parseMoment', () => {
  it('reads a day as its middle and a day with a time as that minute, in local time', () => {
    expect(parseMoment('2026-03-14')).toBe(new Date(2026, 2, 14, 12).getTime());
    expect(parseMoment(' 2026-3-4 9:05 ')).toBe(new Date(2026, 2, 4, 9, 5).getTime());
    expect(parseMoment('2026-03-14T15:30')).toBe(new Date(2026, 2, 14, 15, 30).getTime());
  });

  it('refuses what is not a date, and days that do not exist', () => {
    expect(parseMoment('14/03/2026')).toBeNull();
    expect(parseMoment('2026-02-30')).toBeNull();
    expect(parseMoment('2026-13-01')).toBeNull();
    expect(parseMoment('soon')).toBeNull();
  });
});

describe('bars of trades', () => {
  it('are typed as 100T or 100 ticks, whole and up to 10,000', () => {
    expect(['100T', '100t', '100 ticks', '0T', '10001T'].map(parseInterval)).toEqual(['100T', '100T', '100T', null, null]);
    expect(intervalName('100T')).toBe('100 trades');
  });

  it('are never built from bars of time', () => {
    expect(baseInterval('100T', ['1s', '1m', '1h'])).toBeNull();
  });
});
