import { afterEach, describe, expect, it, vi } from 'vitest';
import { dividendAdjusted, StocksFeed } from './stocks';

afterEach(() => vi.unstubAllGlobals());

const bar = (c: number) => ({ t: 1, o: 1, h: 1, l: 1, c, v: 1 });

const connected = (answer: () => Response) =>
  vi.fn(async (url: string) => (url.endsWith('/status') ? Response.json({ configured: true }) : answer()));
const barCalls = (fetch: ReturnType<typeof connected>) => fetch.mock.calls.map(([url]) => url).filter((url) => !url.endsWith('/status'));

describe('splits', () => {
  it('turns Alpaca\u2019s rates into the shares each one became, under the symbols asked for', async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        NVDA: [{ d: '2021-07-20', from: 1, to: 4 }, { d: '2024-06-10', from: 1, to: 10 }],
        GE: [{ d: '2021-08-02', from: 8, to: 1 }],
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const feed = new StocksFeed();
    expect(await feed.fetchSplits(['NASDAQ:NVDA', 'NYSE:GE'])).toEqual({
      'NASDAQ:NVDA': [{ date: '2021-07-20', ratio: 4 }, { date: '2024-06-10', ratio: 10 }],
      'NYSE:GE': [{ date: '2021-08-02', ratio: 0.125 }],
    });
    expect(String(fetch.mock.calls[0][0 as never])).toContain('/splits?symbols=NVDA%2CGE');
    vi.unstubAllGlobals();
  });
});

describe('background daily bars', () => {
  it('asks for stocks requested together in one call', async () => {
    const fetch = connected(() => new Response(JSON.stringify({ AAPL: [bar(1)], MSFT: [bar(2)] })));
    vi.stubGlobal('fetch', fetch);
    const feed = new StocksFeed('/api/us', { subscribe: () => () => {} } as never);
    const [a, m, n] = await Promise.all(
      ['NASDAQ:AAPL', 'NASDAQ:MSFT', 'NYSE:NONE'].map((s) => feed.fetchCandles(s, '1d', { limit: 200, background: true })),
    );
    expect(barCalls(fetch)).toHaveLength(1);
    expect(barCalls(fetch)[0]).toContain('/api/us/bars/many?symbols=AAPL%2CMSFT%2CNONE');
    expect([a[0].close, m[0].close, n]).toEqual([1, 2, []]);
  });

  it('reports a busy server to every stock in the batch', async () => {
    vi.stubGlobal('fetch', connected(() => new Response(null, { status: 204 })));
    const feed = new StocksFeed('/api/us', { subscribe: () => () => {} } as never);
    const results = await Promise.allSettled(['NASDAQ:AAPL', 'NASDAQ:MSFT'].map((s) => feed.fetchCandles(s, '1d', { background: true })));
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
  });
});

describe('bars for one stock', () => {
  it('ask the server to leave out the overnight session only for regular-hours charts', async () => {
    const fetch = connected(() => new Response(JSON.stringify([bar(1)])));
    vi.stubGlobal('fetch', fetch);
    const feed = new StocksFeed('/api/us', { subscribe: () => () => {} } as never);
    await feed.fetchCandles('NASDAQ:AAPL', '30m', { regularHours: true });
    await feed.fetchCandles('NASDAQ:AAPL', '30m');
    expect(new URL(barCalls(fetch)[0], 'http://x').searchParams.get('hours')).toBe('regular');
    expect(barCalls(fetch)[1]).not.toContain('hours');
  });
});

describe('dividend-adjusted bars', () => {
  it('are batched apart from unadjusted ones', async () => {
    const fetch = vi.fn(async (url: string) =>
      Response.json(url.endsWith('/status') ? { configured: true } : { AAPL: [bar(url.includes('adjust=dividends') ? 97 : 100)] }),
    );
    vi.stubGlobal('fetch', fetch);
    const stocks = new StocksFeed('/api/us', { subscribe: () => () => {} } as never);
    const feeds = [dividendAdjusted(stocks), stocks];
    const [adjusted, plain] = await Promise.all(feeds.map((f) => f.fetchCandles('NASDAQ:AAPL', '1d', { background: true })));
    expect([adjusted[0].close, plain[0].close]).toEqual([97, 100]);
  });
});

describe('batched daily bars', () => {
  it('asks in one call without the background budget', async () => {
    const fetch = connected(() => new Response(JSON.stringify({ AAPL: [bar(1)], MSFT: [bar(2)] })));
    vi.stubGlobal('fetch', fetch);
    const feed = new StocksFeed('/api/us', { subscribe: () => () => {} } as never);
    const [a, m] = await Promise.all(
      ['NASDAQ:AAPL', 'NASDAQ:MSFT'].map((s) => feed.fetchCandles(s, '1d', { limit: 200, batch: true })),
    );
    expect(barCalls(fetch)).toHaveLength(1);
    expect(barCalls(fetch)[0]).not.toContain('background');
    expect([a[0].close, m[0].close]).toEqual([1, 2]);
  });
});

describe('batched recent intraday bars', () => {
  it('asks for a short stretch of 5-minute and hourly bars for many stocks in one call', async () => {
    const fetch = connected(() => new Response(JSON.stringify({ AAPL: [bar(1)], MSFT: [bar(2)] })));
    vi.stubGlobal('fetch', fetch);
    const feed = new StocksFeed('/api/us', { subscribe: () => () => {} } as never);
    for (const interval of ['5m', '1h'] as const) {
      fetch.mockClear();
      const [a, m] = await Promise.all(['NASDAQ:AAPL', 'NASDAQ:MSFT'].map((s) => feed.fetchCandles(s, interval, { limit: 300, batch: true })));
      expect(barCalls(fetch)).toHaveLength(1);
      expect(barCalls(fetch)[0]).toContain(`/api/us/bars/many?symbols=AAPL%2CMSFT&interval=${interval}`);
      expect([a[0].close, m[0].close]).toEqual([1, 2]);
    }
  });
});

describe('trading calendar', () => {
  const day = { d: '2024-07-03', pre: '04:00', o: '09:30', c: '13:00', post: '17:00' };

  it('asks for a past year once, then reads it from storage', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    });
    const fetch = vi.fn(async (url: string) => Response.json(url.endsWith('/status') ? { configured: true } : [day]));
    vi.stubGlobal('fetch', fetch);
    const span = [Date.UTC(2024, 6, 1), Date.UTC(2024, 6, 31)] as const;
    const first = await new StocksFeed('/api/us', { subscribe: () => () => {} } as never).sessions('NASDAQ:AAPL', ...span);
    const again = await new StocksFeed('/api/us', { subscribe: () => () => {} } as never).sessions('NASDAQ:AAPL', ...span);
    expect(fetch.mock.calls.filter(([url]) => url.includes('/calendar'))).toHaveLength(1);
    expect(again).toEqual(first);
    expect(first).toHaveLength(1);
  });
});

describe('without US stocks connected', () => {
  it('asks only whether they are connected, so nothing fails on the way', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    const fetch = vi.fn(async (url: string) => Response.json(url.includes('/api/us/status') ? { configured: false } : null));
    vi.stubGlobal('fetch', fetch);
    const feed = new StocksFeed('/api/us', { subscribe: () => () => {} } as never);
    await expect(feed.sessions('NASDAQ:AAPL', Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 31))).rejects.toThrow('Alpaca');
    await feed.fetchEvents('NASDAQ:AAPL');
    await expect(feed.fetchCandles('NASDAQ:AAPL', '1d', { background: true })).rejects.toThrow('Alpaca');
    await expect(feed.fetchCandles('NASDAQ:AAPL', '1h')).rejects.toThrow('Alpaca');
    expect(fetch.mock.calls.map(([url]) => url).filter((url) => url.startsWith('/api/us/'))).toEqual(['/api/us/status']);
  });
});
