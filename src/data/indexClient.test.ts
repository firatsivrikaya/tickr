import { afterEach, describe, expect, it, vi } from 'vitest';
import { perpIndexFeed } from './indexClient';

const raw = { t: 1792343460000, T: 1792343519999, s: 'xyz:XYZ100', i: '1m', o: '29027.0', c: '29022.0', h: '29027.5', l: '29021.0', v: '1.198', n: 2 };

describe('index perps', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('come from the server when it has them', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.endsWith('/status')
        ? new Response(JSON.stringify({ live: true }))
        : new Response(JSON.stringify([{ t: raw.t, o: 1, h: 3, l: 0.5, c: 2, v: 9 }])),
    );
    vi.stubGlobal('fetch', fetchFn);
    const bars = await perpIndexFeed().fetchCandles('INDEX:NDX', '1m', { limit: 1 });
    expect(bars).toEqual([{ time: raw.t, open: 1, high: 3, low: 0.5, close: 2, volume: 9 }]);
    expect(String(fetchFn.mock.calls[1][0])).toContain('/api/index/bars?symbol=NDX');
  });

  it('are asked for again when the server says to come back, until the chart is left', async () => {
    vi.useFakeTimers();
    const answers = [new Response(JSON.stringify({ retryMs: 2000 }), { status: 202 }), new Response('[]')];
    const fetchFn = vi.fn(async (url: string) => (url.endsWith('/status') ? new Response(JSON.stringify({ live: true })) : (answers.shift() ?? new Response(JSON.stringify({ retryMs: 2000 }), { status: 202 }))));
    vi.stubGlobal('fetch', fetchFn);
    const feed = perpIndexFeed();
    const bars = feed.fetchCandles('INDEX:NDX', '1m', { limit: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await bars).toEqual([]);
    const left = new AbortController();
    const dropped = feed.fetchCandles('INDEX:NDX', '5m', { limit: 1, signal: left.signal });
    const failed = expect(dropped).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(100);
    left.abort();
    await failed;
    const before = fetchFn.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchFn).toHaveBeenCalledTimes(before);
    vi.useRealTimers();
  });

  it('come straight from Hyperliquid on a deploy with no server', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.endsWith('/status') ? new Response('', { status: 404 }) : new Response(JSON.stringify([raw])),
    );
    vi.stubGlobal('fetch', fetchFn);
    const bars = await perpIndexFeed().fetchCandles('INDEX:NDX', '1m', { limit: 1 });
    expect(bars).toEqual([{ time: raw.t, open: 29027, high: 29027.5, low: 29021, close: 29022, volume: 1.198 }]);
    expect(String(fetchFn.mock.calls[1][0])).toContain('api.hyperliquid.xyz');
  });
});
