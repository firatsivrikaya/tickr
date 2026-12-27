import { describe, expect, it, vi } from 'vitest';
import { UTC_CALENDAR } from './intervals';
import { EQUITY_FUTURES_HOURS, FUTURES_HOURS } from './marketSessions';
import { ResamplingFeed, resample } from './resample';
import type { Candle, ConnectionState, DataFeed, Ticker } from './types';

const MIN = 60_000;
const DAY_MS = 86_400_000;
const T0 = Date.UTC(2024, 0, 1);
const bar = (i: number, close: number, volume = 1): Candle => ({
  time: T0 + i * MIN,
  open: close - 1,
  high: close + 2,
  low: close - 3,
  close,
  volume,
});

function fakeFeed(history: Candle[]) {
  let push: (c: Candle) => void = () => {};
  let state: (s: ConnectionState) => void = () => {};
  const inner: DataFeed = {
    fetchCandles: vi.fn(async (_s: string, _iv: string, opts: { endTime?: number; limit?: number } = {}) => {
      const upTo = history.filter((c) => opts.endTime === undefined || c.time <= opts.endTime);
      return upTo.slice(-(opts.limit ?? 1000));
    }),
    subscribeCandles: vi.fn((_s, _iv, onCandle, onState) => {
      push = onCandle;
      state = onState ?? (() => {});
      return () => {};
    }),
    subscribeTickers: () => () => {},
    searchSymbols: async () => [],
  };
  return { inner, push: (c: Candle) => push(c), state: (s: ConnectionState) => state(s) };
}

describe('resample', () => {
  it('adds up the bought volume, unknown once any part lacks it', () => {
    const base = [0, 1, 2, 3, 4, 5].map((i): Candle => (i === 4 ? bar(i, 100, 10) : { ...bar(i, 100, 10), buyVolume: i }));
    expect(resample(base, '3m', UTC_CALENDAR).map((c) => c.buyVolume)).toEqual([3, undefined]);
  });

  it('merges base bars into buckets: first open, extreme high/low, last close, summed volume', () => {
    const base = [bar(0, 10, 1), bar(1, 12, 2), bar(2, 11, 3), bar(3, 15, 4)];
    expect(resample(base, '3m', UTC_CALENDAR)).toEqual([
      { time: T0, open: 9, high: 14, low: 7, close: 11, volume: 6 },
      { time: T0 + 3 * MIN, open: 14, high: 17, low: 12, close: 15, volume: 4 },
    ]);
  });
});

describe('ResamplingFeed', () => {
  const natives = ['1m', '5m'];

  it('passes native intervals through untouched', async () => {
    const { inner } = fakeFeed([bar(0, 1)]);
    const feed = new ResamplingFeed(inner, { natives, calendar: UTC_CALENDAR, zone: 'utc' });
    await feed.fetchCandles('X', '5m', { limit: 10 });
    expect(inner.fetchCandles).toHaveBeenCalledWith('X', '5m', { limit: 10 });
  });

  it('drops a bucket cut off by the page boundary and keeps the forming one', async () => {
    const history = Array.from({ length: 1001 }, (_, i) => bar(i, 100 + i));
    const { inner } = fakeFeed(history);
    const feed = new ResamplingFeed(inner, { natives, calendar: UTC_CALENDAR, zone: 'utc' });
    const bars = await feed.fetchCandles('X', '3m', { limit: 2 });
    expect(bars.map((b) => (b.time - T0) / MIN)).toEqual([996, 999]);
    expect(bars[1]).toEqual({ time: T0 + 999 * MIN, open: 1098, high: 1102, low: 1096, close: 1100, volume: 2 });
  });

  it('pages across market gaps without duplicates or holes', async () => {
    const history = Array.from({ length: 2400 }, (_, i) => bar(i < 1200 ? i : i + 600, 50 + (i % 7)));
    const { inner } = fakeFeed(history);
    const feed = new ResamplingFeed(inner, { natives, calendar: UTC_CALENDAR, zone: 'utc' });
    const bars = await feed.fetchCandles('X', '2m', { limit: 2000 });
    const expected = resample(history, '2m', UTC_CALENDAR);
    expect(bars).toEqual(expected);
    expect(inner.fetchCandles).toHaveBeenCalledTimes(5);
  });

  it('pages a native interval asked for beyond one page', async () => {
    const history = Array.from({ length: 3000 }, (_, i) => bar(i, 50 + (i % 7)));
    const { inner } = fakeFeed(history);
    const feed = new ResamplingFeed(inner, { natives, calendar: UTC_CALENDAR, zone: 'utc' });
    expect(await feed.fetchCandles('X', '1m', { limit: 2500 })).toEqual(history.slice(-2500));
    expect(inner.fetchCandles).toHaveBeenCalledTimes(3);
  });

  it('fills in what overlapping pages left short across market gaps', async () => {
    const history = Array.from({ length: 6000 }, (_, i) => bar(i + Math.floor(i / 1000) * 1500, 50 + (i % 7)));
    const { inner } = fakeFeed(history);
    const feed = new ResamplingFeed(inner, { natives, calendar: UTC_CALENDAR, zone: 'utc' });
    expect(await feed.fetchCandles('X', '1m', { limit: 4000 })).toEqual(history.slice(-4000));
  });

  it('loads back to a moment side by side, without holes, whatever gaps and page lengths there are', async () => {
    const gappy = Array.from({ length: 9000 }, (_, i) => bar(i + Math.floor(i / 700) * 1500 + (i % 700 > 300 ? 400 : 0), 50 + (i % 7)));
    const { inner } = fakeFeed(gappy);
    let [now, most] = [0, 0];
    const slow: DataFeed = {
      ...inner,
      fetchCandles: async (s, iv, opts) => {
        most = Math.max(most, ++now);
        const rows = await inner.fetchCandles(s, iv, opts);
        await new Promise((r) => setTimeout(r));
        now--;
        return rows.slice(opts?.endTime && opts.endTime % 3 ? -650 : -1000);
      },
    };
    const feed = new ResamplingFeed(slow, { natives, calendar: UTC_CALENDAR, zone: 'utc' });
    for (const from of [0, 1234, 7900, 8500]) {
      const bars = await feed.fetchCandles('X', '1m', { since: gappy[from].time, limit: 50_000 });
      expect(bars[0].time).toBeLessThanOrEqual(gappy[from].time);
      expect(bars).toEqual(gappy.slice(-bars.length));
    }
    expect(most).toBeGreaterThan(5);
    const early = await feed.fetchCandles('X', '1m', { since: gappy[0].time - 1e9, limit: 50_000 });
    expect(early).toEqual(gappy);
    const three = await feed.fetchCandles('X', '3m', { since: gappy[1234].time, limit: 50_000 });
    expect(three.slice(1)).toEqual(resample(gappy, '3m', UTC_CALENDAR).slice(-(three.length - 1)));
  });

  it('asks a provider that serves big pages for everything in one request', async () => {
    const history = Array.from({ length: 4500 }, (_, i) => bar(i, 50 + (i % 7)));
    const { inner } = fakeFeed(history);
    const feed = new ResamplingFeed(inner, { natives, calendar: UTC_CALENDAR, zone: 'utc', page: 5000 });
    const bars = await feed.fetchCandles('X', '2m', { limit: 2000 });
    expect(bars).toEqual(resample(history, '2m', UTC_CALENDAR).slice(-2000));
    expect(inner.fetchCandles).toHaveBeenCalledTimes(1);
    expect(inner.fetchCandles).toHaveBeenCalledWith('X', '1m', { endTime: undefined, limit: 4002 });
  });

  it('walks providers that return short pages without leaving holes', async () => {
    const history = Array.from({ length: 2000 }, (_, i) => bar(i, 80 + (i % 11)));
    const { inner } = fakeFeed(history);
    const capped: DataFeed = {
      ...inner,
      fetchCandles: async (s, iv, opts) => (await inner.fetchCandles(s, iv, opts)).slice(-300),
    };
    const feed = new ResamplingFeed(capped, { natives, calendar: UTC_CALENDAR, zone: 'utc' });
    const bars = await feed.fetchCandles('X', '2m', { limit: 1000 });
    const expected = resample(history.slice(1100), '2m', UTC_CALENDAR);
    expect(expected).toHaveLength(450);
    expect(bars).toEqual(expected);
  });

  it('keeps the oldest bucket when the provider has no older data', async () => {
    const { inner } = fakeFeed([bar(1, 5), bar(2, 6), bar(3, 7)]);
    const feed = new ResamplingFeed(inner, { natives, calendar: UTC_CALENDAR, zone: 'utc' });
    const bars = await feed.fetchCandles('X', '3m');
    expect(bars.map((b) => (b.time - T0) / MIN)).toEqual([0, 3]);
  });

  it('rejects intervals the provider cannot build', async () => {
    const { inner } = fakeFeed([]);
    const feed = new ResamplingFeed(inner, { natives, calendar: UTC_CALENDAR, zone: 'utc' });
    expect(feed.supportsInterval('X', '30s')).toBe(false);
    await expect(feed.fetchCandles('X', '30s')).rejects.toMatchObject({ kind: 'not-found' });
  });

  it('folds live base bars into the forming bar and rolls over to the next bucket', async () => {
    const { inner, push } = fakeFeed([bar(3, 10, 1), bar(4, 11, 1)]);
    const feed = new ResamplingFeed(inner, { natives, calendar: UTC_CALENDAR, zone: 'utc' });
    const [forming] = await feed.fetchCandles('X', '3m');
    const seen: Candle[] = [];
    feed.subscribeCandles('X', '3m', (c) => seen.push(c), undefined, forming);
    push(bar(4, 13, 5));
    push(bar(5, 9, 2));
    push(bar(6, 20, 1));
    expect(seen).toEqual([
      { time: T0 + 3 * MIN, open: 9, high: 15, low: 7, close: 13, volume: 6 },
      { time: T0 + 3 * MIN, open: 9, high: 15, low: 6, close: 9, volume: 8 },
      { time: T0 + 6 * MIN, open: 19, high: 22, low: 17, close: 20, volume: 1 },
    ]);
  });

  it('rebuilds the forming bar from history after a reconnect', async () => {
    const history = [bar(3, 10, 1)];
    const { inner, push, state } = fakeFeed(history);
    const feed = new ResamplingFeed(inner, { natives, calendar: UTC_CALENDAR, zone: 'utc' });
    const [forming] = await feed.fetchCandles('X', '3m');
    const seen: Candle[] = [];
    feed.subscribeCandles('X', '3m', (c) => seen.push(c), undefined, forming);
    state('open');
    push(bar(4, 11, 1));
    state('closed');
    history.push(bar(4, 12, 3), bar(5, 14, 2));
    state('open');
    await vi.waitFor(() => expect(seen.at(-1)).toEqual({ time: T0 + 3 * MIN, open: 9, high: 16, low: 7, close: 14, volume: 6 }));
  });
});

describe('ResamplingFeed with market hours', () => {
  it('builds a live month and half-year from the whole bar, not a guess at its length', async () => {
    const HOUR_MS = 3_600_000;
    const now = Date.UTC(2026, 9, 30, 20);
    const rows: Candle[] = [];
    for (let t = Date.UTC(2026, 3, 1), i = 0; t <= now; t += HOUR_MS, i++) {
      rows.push({ time: t, open: 1000 + i, high: 1000 + i, low: 1000 + i, close: 1000 + i, volume: 1 });
    }
    const inner = {
      fetchCandles: async (_s: string, _i: string, o: { endTime?: number; limit?: number } = {}) =>
        rows.filter((c) => o.endTime === undefined || c.time <= o.endTime).slice(-(o.limit ?? 1000)),
      subscribeCandles: () => () => {},
      subscribeTickers: () => () => {},
      searchSymbols: async () => [],
    } as unknown as DataFeed;
    const live = new ResamplingFeed(inner, { natives: ['1h', '1d'], calendar: UTC_CALENDAR, zone: 'utc', hours: () => FUTURES_HOURS });
    const sessionOpens = { '1M': Date.UTC(2026, 8, 30, 22), '6M': Date.UTC(2026, 5, 30, 22) };

    for (const interval of ['1M', '6M'] as const) {
      const seen: Candle[] = [];
      live.subscribeCandles('X', interval, (c) => seen.push(c), undefined, undefined, { regularHours: true });
      await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
      expect(seen.at(-1)!.open).toBe(rows.find((c) => c.time === sessionOpens[interval])!.open);
    }
  });

  it('takes the open of a live year from history when the hourly bars stop short of its start', async () => {
    const HOUR_MS = 3_600_000;
    const now = Date.UTC(2026, 9, 30, 20);
    const rows: Candle[] = [];
    for (let t = Date.UTC(2026, 3, 1), i = 0; t <= now; t += HOUR_MS, i++) {
      rows.push({ time: t, open: 1000 + i, high: 1000 + i, low: 1000 + i, close: 1000 + i, volume: 1 });
    }
    const inner = {
      fetchCandles: async (_s: string, _i: string, o: { endTime?: number; limit?: number } = {}) =>
        rows.filter((c) => o.endTime === undefined || c.time <= o.endTime).slice(-(o.limit ?? 1000)),
      subscribeCandles: () => () => {},
      subscribeTickers: () => () => {},
      searchSymbols: async () => [],
    } as unknown as DataFeed;
    const live = new ResamplingFeed(inner, { natives: ['1h', '1d'], calendar: UTC_CALENDAR, zone: 'utc', hours: () => FUTURES_HOURS });
    const unseeded: Candle[] = [];
    live.subscribeCandles('X', '12M', (c) => unseeded.push(c), undefined, undefined, { regularHours: true });
    await vi.waitFor(() => expect(unseeded.length).toBeGreaterThan(0));
    const { time, close } = unseeded.at(-1)!;
    const seed = { time, open: 900, high: 9000, low: 800, close, volume: rows.length + 100 };

    const seen: Candle[] = [];
    live.subscribeCandles('X', '12M', (c) => seen.push(c), undefined, seed, { regularHours: true });
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
    expect(seen.at(-1)).toMatchObject({ time, open: 900, high: 9000, low: 800, close });
    expect(seen.at(-1)!.volume).toBe(seed.volume);
  });

  const HOUR = 3_600_000;
  const from = Date.UTC(2026, 9, 12);
  const hourly = Array.from({ length: 24 * 14 }, (_, i): Candle => ({
    time: from + i * HOUR,
    open: i,
    high: i + 1,
    low: i - 1,
    close: i + 0.5,
    volume: 1,
  }));
  const inner: DataFeed = {
    fetchCandles: async (_s, interval, opts = {}) => {
      const rows = interval === '1h' ? hourly.filter((c) => opts.endTime === undefined || c.time <= opts.endTime) : [];
      return rows.slice(-(opts.limit ?? 1000));
    },
    subscribeCandles: () => () => {},
    subscribeTickers: () => () => {},
    searchSymbols: async () => [],
  };
  const feed = new ResamplingFeed(inner, {
    natives: ['1h', '1d'],
    calendar: UTC_CALENDAR,
    zone: 'utc',
    hours: (symbol) => (symbol === 'US100' ? FUTURES_HOURS : undefined),
  });
  const weekend = (t: number) => t >= Date.UTC(2026, 9, 16, 21) && t < Date.UTC(2026, 9, 18, 22);

  it('counts intraday bars from the session open and leaves out the daily break and the weekend', async () => {
    const bars = await feed.fetchCandles('US100', '4h', { regularHours: true });
    expect(bars.some((b) => weekend(b.time))).toBe(false);
    const monday = bars.filter((b) => b.time >= Date.UTC(2026, 9, 18, 22) && b.time < Date.UTC(2026, 9, 19, 21));
    expect(monday.map((b) => new Date(b.time).getUTCHours())).toEqual([22, 2, 6, 10, 14, 18]);
    expect(monday[5].close).toBe(hourly.find((c) => c.time === Date.UTC(2026, 9, 19, 20))!.close);
  });

  it.each([
    ['an ordinary week', Date.UTC(2026, 9, 26)],
    ['the days before an early close at 13:15', Date.UTC(2026, 11, 22, 6)],
    ['a day after one', Date.UTC(2026, 10, 28, 6)],
  ])('builds 4h bars from the hourly ones in %s', async (_when, now) => {
    vi.useFakeTimers({ toFake: ['Date'], now });
    const asked: string[] = [];
    const source: DataFeed = {
      ...inner,
      fetchCandles: async (symbol, interval, opts) => {
        asked.push(interval);
        return inner.fetchCandles(symbol, interval, opts);
      },
    };
    const futures = new ResamplingFeed(source, { natives: ['15m', '1h', '1d'], calendar: UTC_CALENDAR, zone: 'utc', hours: () => FUTURES_HOURS });
    try {
      await futures.fetchCandles('US100', '4h', { regularHours: true });
    } finally {
      vi.useRealTimers();
    }
    expect(new Set(asked)).toEqual(new Set(['1h']));
  });

  it('builds one daily bar per session, dated by the day it closes on', async () => {
    const bars = await feed.fetchCandles('US100', '1d', { regularHours: true });
    const days = bars.map((b) => new Date(b.time).toISOString().slice(0, 10));
    expect(days).toEqual([
      '2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16',
      '2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-26',
    ]);
    const tuesday = bars[6];
    expect(tuesday.open).toBe(hourly.find((c) => c.time === Date.UTC(2026, 9, 19, 22))!.open);
    expect(tuesday.close).toBe(hourly.find((c) => c.time === Date.UTC(2026, 9, 20, 20))!.close);
  });

  it('charts symbols without market hours around the clock', async () => {
    const bars = await feed.fetchCandles('TOTAL2', '4h', { regularHours: true });
    expect(bars.some((b) => weekend(b.time))).toBe(true);
  });

  it('reports the market sessions', async () => {
    const tuesday = await feed.sessions('US100', Date.UTC(2026, 9, 20), Date.UTC(2026, 9, 20));
    const span = tuesday?.map((s) => [s.open, s.close]);
    expect(span).toContainEqual([Date.UTC(2026, 9, 19, 22), Date.UTC(2026, 9, 20, 21)]);
    expect(await feed.sessions('TOTAL2', Date.UTC(2026, 9, 20), Date.UTC(2026, 9, 20))).toBeNull();
  });

  it('prices a contract at its market’s last close while that market is shut, as the chart does', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let send = (_t: Ticker) => {};
      const quoting: DataFeed = {
        ...inner,
        fetchCandles: async (_s, interval, opts = {}) => {
          const end = Math.min(opts.endTime ?? Infinity, Date.now());
          return (interval === '1h' ? hourly.filter((c) => c.time <= end) : []).slice(-(opts.limit ?? 1000));
        },
        subscribeTickers: (_symbols, onTick) => {
          send = onTick;
          return () => {};
        },
      };
      const live = new ResamplingFeed(quoting, { natives: ['1h', '1d'], calendar: UTC_CALENDAR, zone: 'utc', hours: (s) => (s === 'US100' ? FUTURES_HOURS : undefined) });
      const seen: Ticker[] = [];
      live.subscribeTickers(['US100', 'TOTAL2'], (t) => seen.push(t));

      vi.setSystemTime(Date.UTC(2026, 9, 23, 15));
      send({ symbol: 'US100', price: 1, change: 0, changePct: 0 });
      vi.setSystemTime(Date.UTC(2026, 9, 24, 12));
      send({ symbol: 'US100', price: 2, change: 0, changePct: 0 });
      send({ symbol: 'US100', price: 3, change: 0, changePct: 0 });
      send({ symbol: 'TOTAL2', price: 4, change: 0, changePct: 0 });

      const friday = hourly.find((c) => c.time === Date.UTC(2026, 9, 23, 20))!.close;
      const thursday = hourly.find((c) => c.time === Date.UTC(2026, 9, 22, 20))!.close;
      await vi.waitFor(() => expect(seen).toHaveLength(3));
      expect(seen.map((t) => t.price)).toEqual([1, 4, friday]);
      expect(seen[2]).toMatchObject({ symbol: 'US100', change: friday - thursday });
    } finally {
      vi.useRealTimers();
    }
  });

  it('charts an equity index’s cash session without extended hours, its futures session with them, and never the weekend', async () => {
    const QUARTER = 15 * 60_000;
    const quarters = Array.from({ length: 96 * 14 }, (_, i): Candle => ({ time: from + i * QUARTER, open: i, high: i, low: i, close: i, volume: 1 }));
    const perp: DataFeed = {
      ...inner,
      fetchCandles: async (_s, interval, opts = {}) => {
        const rows = interval === '15m' ? quarters : interval === '1h' ? hourly : [];
        return rows.filter((c) => opts.endTime === undefined || c.time <= opts.endTime).slice(-(opts.limit ?? 1000));
      },
    };
    const live = new ResamplingFeed(perp, { natives: ['15m', '30m', '1h', '1d'], calendar: UTC_CALENDAR, zone: 'utc', hours: () => EQUITY_FUTURES_HOURS });
    const tuesday = (bars: Candle[]) => bars.filter((b) => b.time >= Date.UTC(2026, 9, 19, 22) && b.time < Date.UTC(2026, 9, 20, 21));

    const cash = await live.fetchCandles('US100', '1h', { regularHours: true });
    expect(tuesday(cash).map((b) => new Date(b.time).toISOString().slice(11, 16))).toEqual([
      '13:30', '14:30', '15:30', '16:30', '17:30', '18:30', '19:30',
    ]);
    expect(tuesday(cash).at(-1)!.close).toBe(quarters.find((c) => c.time === Date.UTC(2026, 9, 20, 20))!.close);

    const futures = await live.fetchCandles('US100', '4h', {});
    expect(futures.some((b) => weekend(b.time))).toBe(false);
    expect(tuesday(futures).map((b) => new Date(b.time).getUTCHours())).toEqual([22, 2, 6, 10, 14, 18]);

    const days = await live.fetchCandles('US100', '1d', {});
    expect(days.map((b) => new Date(b.time).getUTCDay())).not.toContain(6);
    expect(days.map((b) => new Date(b.time).getUTCDay())).not.toContain(0);
  });

  it('fills a cash-session page from a feed that trades all day, and pages back past a night and a weekend', async () => {
    const monday = Date.UTC(2026, 9, 12);
    const minutes = Array.from({ length: 1440 * 9 }, (_, i): Candle => ({ time: monday + i * MIN, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
    const perp: DataFeed = {
      ...inner,
      fetchCandles: async (_s, interval, opts = {}) => {
        const rows = interval === '1m' ? minutes : [];
        return rows.filter((c) => opts.endTime === undefined || c.time <= opts.endTime).slice(-(opts.limit ?? 1000));
      },
    };
    const live = new ResamplingFeed(perp, { natives: ['1m', '5m', '1h', '1d'], calendar: UTC_CALENDAR, zone: 'utc', hours: () => EQUITY_FUTURES_HOURS });
    const cashOpen = (day: number) => Date.UTC(2026, 9, day, 13, 30);

    const untilTuesdayOpen = await live.fetchCandles('US100', '1m', { regularHours: true, limit: 300, endTime: cashOpen(20) + 19 * MIN });
    expect(untilTuesdayOpen).toHaveLength(300);
    expect(untilTuesdayOpen.at(-1)!.time).toBe(cashOpen(20) + 19 * MIN);
    expect(untilTuesdayOpen[0].time).toBeLessThan(Date.UTC(2026, 9, 19, 21));

    const overWeekend = await live.fetchCandles('US100', '1m', { regularHours: true, limit: 5, endTime: cashOpen(19) - 1 });
    expect(overWeekend.map((b) => b.time)).toEqual([10, 11, 12, 13, 14].map((m) => Date.UTC(2026, 9, 16, 20, m)));
  });

  it('carries a session chart back with the usual bars where the ones lined up with its open run out', async () => {
    const QUARTER = 15 * 60_000;
    const recent = Date.UTC(2026, 9, 21);
    const quarters = Array.from({ length: 96 * 5 }, (_, i): Candle => ({ time: recent + i * QUARTER, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
    const perp: DataFeed = {
      ...inner,
      fetchCandles: async (_s, interval, opts = {}) => {
        const rows = interval === '15m' ? quarters : interval === '1h' ? hourly : interval === '4h' ? fours : [];
        return rows.filter((c) => opts.endTime === undefined || c.time <= opts.endTime).slice(-(opts.limit ?? 1000));
      },
    };
    const fours = Array.from({ length: 6 * 30 }, (_, i): Candle => ({ time: from - 16 * DAY_MS + i * 4 * HOUR, open: -1, high: -1, low: -1, close: -1, volume: 1 }));
    const live = new ResamplingFeed(perp, { natives: ['15m', '1h', '4h', '1d'], calendar: UTC_CALENDAR, zone: 'utc', hours: () => EQUITY_FUTURES_HOURS });

    const latest = await live.fetchCandles('US100', '1h', { regularHours: true });
    expect(latest[0].time).toBeLessThan(recent);
    const older = await live.fetchCandles('US100', '1h', { regularHours: true, endTime: recent - 1 });
    const monday = older.filter((b) => b.time >= Date.UTC(2026, 9, 19) && b.time < Date.UTC(2026, 9, 20));
    expect(monday.map((b) => new Date(b.time).toISOString().slice(11, 16))).toEqual([
      '13:30', '14:30', '15:30', '16:30', '17:30', '18:30', '19:30',
    ]);
    const nine = hourly.find((c) => c.time === Date.UTC(2026, 9, 19, 13))!;
    expect(monday[0]).toMatchObject({ open: nine.open, close: nine.close });

    const four = await live.fetchCandles('US100', '4h', { regularHours: true, endTime: recent - 1 });
    const mondayFour = four.filter((b) => b.time >= Date.UTC(2026, 9, 19) && b.time < Date.UTC(2026, 9, 20));
    expect(mondayFour.map((b) => [new Date(b.time).toISOString().slice(11, 16), b.open])).toEqual([['13:30', nine.open], ['17:30', nine.open + 4]]);
    expect(four.some((b) => b.time < from && b.open === -1)).toBe(true);
  });

  it('carries a 4h session chart on past every small bar there is when they fill less than the first page', async () => {
    const QUARTER = 15 * 60_000;
    const now = Date.UTC(2026, 11, 7, 18);
    const hours = Array.from({ length: 24 * 150 }, (_, i): Candle => ({ time: now - (24 * 150 - i) * HOUR, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
    const quarters = Array.from({ length: 5000 }, (_, i): Candle => ({ time: now - (5000 - i) * QUARTER, open: 2, high: 2, low: 2, close: 2, volume: 1 }));
    const perp: DataFeed = {
      ...inner,
      fetchCandles: async (_s, interval, opts = {}) => {
        const rows = interval === '15m' ? quarters : interval === '1h' ? hours : [];
        return rows.filter((c) => opts.endTime === undefined || c.time <= opts.endTime).slice(-(opts.limit ?? 1000));
      },
    };
    const live = new ResamplingFeed(perp, { natives: ['15m', '1h', '1d'], calendar: UTC_CALENDAR, zone: 'utc', hours: () => EQUITY_FUTURES_HOURS });
    const bars = await live.fetchCandles('US100', '4h', { regularHours: true });
    expect(bars[0].time).toBeLessThan(quarters[0].time - 30 * DAY_MS);
  });
});

