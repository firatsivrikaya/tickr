import { describe, expect, it, vi } from 'vitest';
import { NEW_YORK_CALENDAR } from './intervals';
import { ResamplingFeed } from './resample';
import { newYorkTime } from './sessions';
import type { Candle, DataFeed, TradingSession } from './types';

const MIN = 60_000;
const day = (d: string): TradingSession => ({
  preOpen: newYorkTime(d, '04:00'),
  open: newYorkTime(d, '09:30'),
  close: newYorkTime(d, '16:00'),
  postClose: newYorkTime(d, '20:00'),
});
const SESSIONS = [day('2026-10-15'), day('2026-10-16')];

// Half-hour bars covering pre-market, regular hours and after hours on both days.
const HISTORY: Candle[] = SESSIONS.flatMap((s) =>
  Array.from({ length: 32 }, (_, i) => {
    const time = s.preOpen + i * 30 * MIN;
    return { time, open: i, high: i + 1, low: i - 1, close: i + 0.5, volume: 1 };
  }),
);

function fakeStocks() {
  let push: (c: Candle) => void = () => {};
  const inner: DataFeed = {
    fetchCandles: vi.fn(async (_s, _iv, opts: { endTime?: number; limit?: number } = {}) =>
      HISTORY.filter((c) => opts.endTime === undefined || c.time <= opts.endTime).slice(-(opts.limit ?? 1000)),
    ),
    sessions: async (_s, from, to) => SESSIONS.filter((s) => s.postClose >= from && s.preOpen <= to),
    subscribeCandles: vi.fn((_s, _iv, onCandle) => {
      push = onCandle;
      return () => {};
    }),
    subscribeTickers: () => () => {},
    searchSymbols: async () => [],
  };
  const feed = new ResamplingFeed(inner, {
    natives: ['1m', '5m', '15m', '30m', '1h', '4h', '1d'],
    calendar: NEW_YORK_CALENDAR,
    zone: 'new-york',
    liveAnyInterval: true,
  });
  return { feed, inner, push: (c: Candle) => push(c) };
}

describe('regular-hours bars', () => {
  it('builds 1h bars from 09:30 out of 30m bars, ending each session with a short bar', async () => {
    const { feed, inner } = fakeStocks();
    const bars = await feed.fetchCandles('NASDAQ:X', '1h', { regularHours: true });
    expect(inner.fetchCandles).toHaveBeenCalledWith('NASDAQ:X', '30m', expect.anything());
    const labels = bars.map((b) => new Date(b.time - 4 * 60 * MIN).toISOString().slice(5, 16));
    expect(labels).toEqual([
      '10-15T09:30', '10-15T10:30', '10-15T11:30', '10-15T12:30', '10-15T13:30', '10-15T14:30', '10-15T15:30',
      '10-16T09:30', '10-16T10:30', '10-16T11:30', '10-16T12:30', '10-16T13:30', '10-16T14:30', '10-16T15:30',
    ]);
    // 15:30 is the 24th half hour after 04:00 and stands alone, since 16:00 is after hours.
    expect(bars[6]).toEqual({ time: newYorkTime('2026-10-15', '15:30'), open: 23, high: 24, low: 22, close: 23.5, volume: 1 });
    expect(bars[0].volume).toBe(2);
  });

  it('leaves extended-hours bars in place when regular hours are not asked for', async () => {
    const { feed, inner } = fakeStocks();
    await feed.fetchCandles('NASDAQ:X', '1h');
    expect(inner.fetchCandles).toHaveBeenCalledWith('NASDAQ:X', '1h', { endTime: undefined, limit: undefined });
  });

  it('folds live base bars into the session bar and ignores after-hours trading', async () => {
    const { feed, push } = fakeStocks();
    const bars = await feed.fetchCandles('NASDAQ:X', '1h', { regularHours: true });
    const seen: Candle[] = [];
    feed.subscribeCandles('NASDAQ:X', '1h', (c) => seen.push(c), undefined, bars[bars.length - 1], { regularHours: true });
    await new Promise((r) => setTimeout(r, 0));
    const at = newYorkTime('2026-10-16', '15:30');
    push({ time: at, open: 23, high: 30, low: 22, close: 29, volume: 5 });
    push({ time: newYorkTime('2026-10-16', '16:00'), open: 29, high: 40, low: 29, close: 39, volume: 9 });
    expect(seen).toEqual([{ time: at, open: 23, high: 30, low: 22, close: 29, volume: 5 }]);
  });
});
