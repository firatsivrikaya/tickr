import { afterEach, describe, expect, it, vi } from 'vitest';
import { FredFeed } from './fred';
import { UTC_CALENDAR } from './intervals';
import { ResamplingFeed } from './resample';
import type { Ticker } from './types';

const wire = (t: number, c: number) => ({ t, o: c, h: c, l: c, c, v: 0 });

describe('FRED feed', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks the server for the series behind a symbol, daily only', async () => {
    const fetchFn = vi.fn(async (_url: string) => Response.json([wire(1, 5.05), wire(2, 5.1)]));
    vi.stubGlobal('fetch', fetchFn);
    const feed = new FredFeed();
    const bars = await feed.fetchCandles('INDEX:US10Y', '1d', { limit: 500, endTime: 9 });
    expect(fetchFn.mock.calls[0][0]).toBe('/api/index/rates?series=DGS10&limit=500&end=9');
    expect(bars.map((b) => b.close)).toEqual([5.05, 5.1]);
    expect(feed.supportsInterval('INDEX:US10Y', '1d')).toBe(true);
    expect(feed.supportsInterval('INDEX:US10Y', '1h')).toBe(false);
    await expect(feed.fetchCandles('INDEX:US10Y', '1h')).rejects.toThrow('Only daily');
    await expect(feed.fetchCandles('INDEX:GOLD', '1d')).rejects.toThrow('No daily series');
  });

  it('charts VIX intraday from its minute bars, built up to any interval, and follows them every minute', async () => {
    vi.useFakeTimers();
    let minutes = [wire(0, 20), wire(60_000, 21), wire(120_000, 22)];
    const fetchFn = vi.fn(async (url: string) =>
      Response.json(url.includes('interval=1m') ? minutes.slice(-Number(new URL(url, 'http://x').searchParams.get('limit'))) : [wire(0, 20)]),
    );
    vi.stubGlobal('fetch', fetchFn);
    const feed = new ResamplingFeed(new FredFeed(), { natives: ['1m', '1d'], calendar: UTC_CALENDAR, zone: 'utc' });
    expect(feed.supportsInterval('INDEX:VIX', '5m')).toBe(true);
    expect(feed.supportsInterval('INDEX:US10Y', '5m')).toBe(false);
    const [bar] = await feed.fetchCandles('INDEX:VIX', '5m');
    expect(bar).toMatchObject({ time: 0, open: 20, high: 22, low: 20, close: 22 });
    const seen: number[] = [];
    const stop = new FredFeed().subscribeCandles('INDEX:VIX', '1m', (c) => seen.push(c.close));
    await vi.waitFor(() => expect(seen).toEqual([21, 22]));
    minutes = [wire(120_000, 22), wire(180_000, 23)];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen).toEqual([21, 22, 23]);
    stop();
    vi.useRealTimers();
  });

  it('quotes the latest value against the day before', async () => {
    vi.stubGlobal('fetch', async () => Response.json([wire(1, 5), wire(2, 5.1)]));
    const ticks: Ticker[] = [];
    const stop = new FredFeed().subscribeTickers(['INDEX:US10Y'], (t) => ticks.push(t));
    await vi.waitFor(() => expect(ticks).toHaveLength(1));
    stop();
    expect(ticks[0].symbol).toBe('INDEX:US10Y');
    expect(ticks[0].price).toBe(5.1);
    expect(ticks[0].change).toBeCloseTo(0.1);
    expect(ticks[0].changePct).toBeCloseTo(2);
  });
});
