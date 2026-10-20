import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlpacaClient, buildScreener, type RawSnapshot } from './alpaca.ts';
import type { StockConfig } from './config.ts';

const NOW = Date.parse('2026-10-18T13:00:00Z');
const bar = (t: string, o: number, h: number, l: number, c: number, v: number, vw?: number) => ({ t, o, h, l, c, v, vw });
const asset = (s: string, x = 'NASDAQ', n = `${s} Inc.`) => [s, { s, x, n }] as const;

describe('buildScreener', () => {
  const snapshots: Record<string, RawSnapshot> = {
    // Friday: closed at 110 after 100 on Thursday, 2M shares at a volume-weighted 105 → $210M.
    AAA: {
      dailyBar: bar('2026-10-16T04:00:00Z', 101, 112, 99, 110, 2_000_000, 105),
      prevDailyBar: bar('2026-10-15T04:00:00Z', 98, 101, 97, 100, 1_500_000),
      latestTrade: { p: 110, t: '2026-10-16T19:59:59Z' },
    },
    // No volume-weighted price: dollar volume falls back to the close, 500K × 4 = $2M.
    BBB: {
      dailyBar: bar('2026-10-16T04:00:00Z', 5, 5, 3, 4, 500_000),
      prevDailyBar: bar('2026-10-15T04:00:00Z', 5, 5, 5, 5, 100),
      latestTrade: { p: 4, t: '2026-10-16T20:30:00Z' },
    },
    NOASSET: { dailyBar: bar('2026-10-16T04:00:00Z', 1, 1, 1, 1, 1), latestTrade: { p: 1, t: '2026-10-16T19:00:00Z' } },
  };
  const assets = new Map([asset('AAA'), asset('BBB', 'NYSE'), asset('CCC')]);

  it('joins lists with snapshots, tags each symbol and drops what cannot be charted', () => {
    const { rows, asOf } = buildScreener(
      { active: ['AAA', 'BBB', 'AAA'], gainers: ['AAA'], losers: ['BBB', 'NOASSET', 'CCC'] },
      snapshots,
      assets,
      NOW,
    );
    expect(rows).toEqual([
      { s: 'AAA', x: 'NASDAQ', n: 'AAA Inc.', p: 110, pc: 100, h: 112, l: 99, dv: 210_000_000, lists: ['active', 'gainers'] },
      { s: 'BBB', x: 'NYSE', n: 'BBB Inc.', p: 4, pc: 5, h: 5, l: 3, dv: 2_000_000, lists: ['active', 'losers'] },
    ]);
    expect(asOf).toBe(Date.parse('2026-10-16T20:30:00Z'));
  });
});

describe('AlpacaClient.screener', () => {
  afterEach(() => vi.unstubAllGlobals());

  const config: StockConfig = {
    keyId: 'k',
    secret: 's',
    feed: 'iex',
    dataUrl: 'https://data.test',
    tradingUrl: 'https://trading.test',
    streamUrl: 'wss://stream.test',
    streamLimit: 30,
  };

  function stubAlpaca() {
    const calls: string[] = [];
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url);
        if (url.includes('most-actives')) {
          return reply({ most_actives: [{ symbol: 'AAA' }] });
        }
        if (url.includes('movers')) {
          return reply({ gainers: [{ symbol: 'AAA' }], losers: [] });
        }
        if (url.includes('/v2/assets')) {
          return reply([{ symbol: 'AAA', name: 'AAA Inc.', exchange: 'NASDAQ', status: 'active', tradable: true }]);
        }
        if (url.includes('snapshots')) {
          return reply({ AAA: { dailyBar: bar('2026-10-16T04:00:00Z', 1, 2, 1, 2, 10) } });
        }
        return new Response('{}', { status: 404 });
      }),
    );
    return calls;
  }

  it('uses the delayed consolidated feed on the free plan and serves repeat requests from cache', async () => {
    const calls = stubAlpaca();
    const client = new AlpacaClient(config);
    const first = await client.screener();
    await client.screener();
    expect(first.delayedMinutes).toBe(15);
    expect(first.rows.map((r) => r.s)).toEqual(['AAA']);
    expect(calls.filter((u) => u.includes('data.test'))).toHaveLength(4);
    expect(calls.find((u) => u.includes('snapshots'))).toContain('feed=delayed_sip');
  });
});
