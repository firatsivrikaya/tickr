import { afterEach, describe, expect, it, vi } from 'vitest';
import { FredFeed } from './fred';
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
    await expect(feed.fetchCandles('INDEX:PLATINUM', '1d')).rejects.toThrow('No daily series');
  });

  it('charts VIX on daily bars alone, refusing a minute chart as it does for any daily series', async () => {
    const fetchFn = vi.fn(async (_url: string) => Response.json([wire(1, 19.03), wire(2, 19.45)]));
    vi.stubGlobal('fetch', fetchFn);
    const feed = new FredFeed();
    expect((await feed.fetchCandles('INDEX:VIX', '1d')).map((b) => b.close)).toEqual([19.03, 19.45]);
    expect(fetchFn.mock.calls.map(([url]) => url)).toEqual(['/api/index/rates?series=cboe%3AVIX&limit=1000']);
    expect(feed.supportsInterval('INDEX:VIX', '1m')).toBe(false);
    await expect(feed.fetchCandles('INDEX:VIX', '1m')).rejects.toThrow('Only daily');
    const onCandle = vi.fn();
    feed.subscribeCandles('INDEX:VIX', '1d', onCandle)();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(onCandle).not.toHaveBeenCalled();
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
