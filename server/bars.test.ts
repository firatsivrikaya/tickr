import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlpacaClient } from './alpaca.ts';
import type { StockConfig } from './config.ts';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-10-16T22:30:00Z');
const config: StockConfig = {
  keyId: 'k',
  secret: 's',
  feed: 'iex',
  dataUrl: 'https://data.test',
  tradingUrl: 'https://trading.test',
  streamUrl: 'wss://stream.test',
  streamLimit: 30,
};

const series = (() => {
  const out: number[] = [];
  for (let t = NOW - 200 * 24 * HOUR; t <= NOW; t += HOUR) {
    const d = new Date(t);
    if (d.getUTCDay() % 6 !== 0 && d.getUTCHours() >= 8) {
      out.push(Math.floor(t / HOUR) * HOUR);
    }
  }
  return out;
})();

let calls: URL[];
const isListing = (u: URL) => u.searchParams.get('timeframe') === '1Day' && u.searchParams.get('limit') === '1';

function fakeAlpaca(url: string) {
  const u = new URL(url);
  calls.push(u);
  const q = u.searchParams;
  const start = Date.parse(q.get('start')!);
  const end = q.has('end') ? Date.parse(q.get('end')!) : NOW;
  const feed = q.get('feed');
  let times = series.filter((t) => t >= start && t <= end && (feed === 'iex' || t <= NOW - 16 * 60_000));
  if (q.get('sort') === 'desc') {
    times = times.reverse();
  }
  const offset = Number(q.get('page_token') ?? 0);
  const size = Math.min(200, Number(q.get('limit')));
  const page = times.slice(offset, offset + size);
  const bars = page.map((t) => ({ t: new Date(t).toISOString(), o: 1, h: 2, l: 0.5, c: feed === 'iex' ? 9 : 1, v: 10 }));
  const next = offset + size < times.length ? String(offset + size) : null;
  return new Response(JSON.stringify({ bars: { AAPL: bars }, next_page_token: next }));
}

beforeEach(() => {
  calls = [];
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => fakeAlpaca(url)));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Alpaca requests', () => {
  it('runs a few at a time and retries rate-limited ones after waiting', async () => {
    let open = 0;
    let peak = 0;
    let limited = 2;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        open++;
        peak = Math.max(peak, open);
        await Promise.resolve();
        open--;
        if (limited-- > 0) {
          return new Response('{"message":"too many requests."}', { status: 429 });
        }
        return fakeAlpaca(url);
      }),
    );
    const waits: number[] = [];
    const client = new AlpacaClient(config, async (ms) => void waits.push(ms));
    const bars = await client.bars('AAPL', '1h', undefined, 1000);
    expect(bars.length).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(6);
    expect(waits).toEqual([1000, 1000]);
  });

  it('fails cleanly when Alpaca keeps refusing, leaving no unhandled rejection behind', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"message":"too many requests."}', { status: 429 })));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const client = new AlpacaClient(config, async () => {});
      await expect(client.bars('AAPL', '1h', undefined, 1000)).rejects.toThrow('too many requests');
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('background bar requests', () => {
  it('are served from cache or spare budget, and declined once the minute is busy', async () => {
    const client = new AlpacaClient(config, async () => {});
    const first = client.backgroundBars('AAPL', '1h', undefined, 1000);
    expect(first).not.toBeNull();
    await first;
    expect(client.backgroundBars('AAPL', '1h', undefined, 1000)).not.toBeNull();
    for (let i = 0; i < 45; i++) {
      await client.bars('AAPL', '1d', NOW - i * 24 * HOUR, 1000 + i);
    }
    expect(calls.length).toBeGreaterThanOrEqual(140);
    expect(client.backgroundBars('MSFT', '1h', undefined, 1000)).toBeNull();
    expect(client.backgroundBars('AAPL', '1h', undefined, 1000)).not.toBeNull();
  });
});

describe('stock bars', () => {
  it('serves fewer of the newest bars from a longer answer still fresh', async () => {
    const client = new AlpacaClient(config);
    const long = await client.bars('AAPL', '30m', undefined, 5000);
    const before = calls.length;
    const short = await client.bars('AAPL', '30m', undefined, 1001);
    expect(calls.length).toBe(before);
    expect(short).toEqual(long.slice(-1001));
  });

  it('loads coarse intraday history as parallel date windows plus the live tail', async () => {
    const bars = await new AlpacaClient(config).bars('AAPL', '1h', undefined, 1000);
    const sip = calls.filter((u) => u.searchParams.get('feed') === 'sip' && !isListing(u));
    // 1000 hourly bars at ~11.4 trading hours a day need 88 days: seven 14-day windows, one page each.
    expect(sip).toHaveLength(7);
    expect(sip.every((u) => !u.searchParams.has('page_token'))).toBe(true);
    expect(calls.filter((u) => u.searchParams.get('feed') === 'iex')).toHaveLength(1);
    const night = calls.filter((u) => u.searchParams.get('feed') === 'boats');
    expect(night.filter((u) => !u.searchParams.has('page_token'))).toHaveLength(2);
    const times = bars.map((b) => b.t);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(times.length);
    expect(times.at(-1)).toBe(series.at(-1));
    expect(bars.at(-1)!.c).toBe(9);
    expect(times[0]).toBeLessThanOrEqual(NOW - 80 * 24 * HOUR);
  });

  it('skips the overnight feed for regular-hours charts, and caches them apart from extended ones', async () => {
    const client = new AlpacaClient(config);
    const isNight = (u: URL) => u.searchParams.get('feed') === 'boats';
    const regular = await client.bars('AAPL', '1h', undefined, 1000, false, undefined, false);
    expect(calls.filter(isNight)).toHaveLength(0);
    await client.bars('AAPL', '1h', undefined, 1000);
    expect(calls.filter((u) => isNight(u) && !u.searchParams.has('page_token'))).toHaveLength(2);
    const before = calls.length;
    expect(await client.bars('AAPL', '1h', undefined, 500, false, undefined, false)).toEqual(regular.slice(-500));
    await client.bars('AAPL', '1h', undefined, 500);
    expect(calls.length).toBe(before);
  });

  it('asks only for the last days of a chart it loaded before, whatever the interval built on them', async () => {
    const client = new AlpacaClient(config);
    await client.bars('AAPL', '30m', undefined, 4000);
    const loads = () => calls.filter((u) => u.pathname === '/v2/stocks/bars').length;
    const first = loads();
    vi.setSystemTime(NOW + 60_000);
    const again = await client.bars('AAPL', '30m', undefined, 3000);
    expect(loads() - first).toBe(3);
    vi.setSystemTime(NOW + 120_000);
    expect(await new AlpacaClient(config).bars('AAPL', '30m', undefined, 3000)).toEqual(again);
  });

  it('pages daily bars newest-first instead of in date windows', async () => {
    await new AlpacaClient(config).bars('AAPL', '1d', undefined, 1000);
    const sip = calls.filter((u) => u.searchParams.get('feed') === 'sip' && !isListing(u));
    expect(sip.every((u) => u.searchParams.get('sort') === 'desc' && u.searchParams.get('start') === '2015-01-01T00:00:00Z')).toBe(true);
  });

  it('leaves out bars from before the listing, which a reused ticker has from its earlier security', async () => {
    const listed = Math.floor((NOW - 30 * 24 * HOUR) / HOUR) * HOUR;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        isListing(new URL(url))
          ? new Response(JSON.stringify({ bars: { AAPL: [{ t: new Date(listed).toISOString(), o: 1, h: 1, l: 1, c: 1, v: 1 }] } }))
          : fakeAlpaca(url),
      ),
    );
    const bars = await new AlpacaClient(config).bars('AAPL', '1h', undefined, 1000);
    expect(bars[0].t).toBe(listed);
  });
});

describe('daily bars for many stocks', () => {
  const DAY = 24 * HOUR;
  const days = Array.from({ length: 400 }, (_, i) => NOW - 16 * 60_000 - (400 - i) * DAY);
  const tickers = Array.from({ length: 60 }, (_, i) => `S${i}`);

  function fakeMany(url: string) {
    const u = new URL(url);
    calls.push(u);
    const q = u.searchParams;
    const start = Date.parse(q.get('start')!);
    const end = q.has('end') ? Date.parse(q.get('end')!) : NOW;
    const iex = q.get('feed') === 'iex';
    const rows = q
      .get('symbols')!
      .split(',')
      .flatMap((s) => (iex ? [NOW - HOUR] : days.filter((t) => t >= start && t <= end)).map((t) => ({ s, t })));
    const offset = Number(q.get('page_token') ?? 0);
    const bars: Record<string, unknown[]> = {};
    for (const r of rows.slice(offset, offset + 10_000)) {
      (bars[r.s] ??= []).push({ t: new Date(r.t).toISOString(), o: 1, h: 2, l: 0.5, c: iex ? 9 : 1, v: 10 });
    }
    return new Response(JSON.stringify({ bars, next_page_token: offset + 10_000 < rows.length ? String(offset + 10_000) : null }));
  }

  it('fetches every stock in a few calls, with today from the live feed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => fakeMany(url)));
    const out = await new AlpacaClient(config).backgroundBarsMany(tickers, '1d', 250)!;
    expect(Object.keys(out)).toHaveLength(60);
    for (const t of tickers) {
      expect(out[t]).toHaveLength(250);
      expect(out[t].at(-1)!.c).toBe(9);
    }
    expect(calls.length).toBeLessThanOrEqual(5);
  });

  it('splits long lookbacks so no stock is cut off by the page limit', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => fakeMany(url)));
    const out = await new AlpacaClient(config).backgroundBarsMany(tickers, '1d', 1000)!;
    for (const t of tickers) {
      expect(out[t].length).toBeGreaterThan(390);
    }
  });

  it('refuses intervals it does not batch', () => {
    expect(() => new AlpacaClient(config).backgroundBarsMany(tickers, '15m', 100)).toThrow('Unsupported interval');
  });
});
