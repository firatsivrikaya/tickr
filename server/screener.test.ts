import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newYorkDay } from '../src/data/sessions.ts';
import { AlpacaClient, type RawSnapshot } from './alpaca.ts';
import { flushAll } from './jsonFile.ts';
import { buildScreener, isShare, UsualVolumes, usualOf, type Usual } from './market.ts';
import type { StockConfig } from './config.ts';

const NOW = Date.parse('2026-10-18T13:00:00Z');
const bar = (t: string, o: number, h: number, l: number, c: number, v: number, vw?: number) => ({ t, o, h, l, c, v, vw });
const asset = (s: string, x = 'NASDAQ', n = `${s} Inc.`) => [s, { s, x, n }] as const;

const FRIDAY = '2026-10-16T04:00:00Z';
const THURSDAY = '2026-10-15T04:00:00Z';
const day = (t: string) => newYorkDay(Date.parse(t));
const usual = (over: Partial<Usual> = {}): Usual => ({ day: day(THURSDAY), close: 100, volume: 1_000_000, closeBefore: 90, usual: 1_000_000, ...over });
const snap = (o: number, c: number, v: number, before = 100): RawSnapshot => ({
  dailyBar: bar(FRIDAY, o, Math.max(o, c), Math.min(o, c), c, v),
  prevDailyBar: bar(THURSDAY, before, before, before, before, 1),
  latestTrade: { p: c, t: '2026-10-16T19:59:59Z' },
});

describe('usual volumes', () => {
  const days = (n: number, last: number) => Array.from({ length: n }, (_, i) => bar(new Date(Date.parse('2026-09-01T04:00:00Z') + i * 86_400_000).toISOString(), 1, 1, 1, i, i === n - 1 ? last : 100));

  it('averages the days before the latest, which may still be going on', () => {
    expect(usualOf(days(30, 9999))).toMatchObject({ usual: 100, volume: 9999, close: 29, closeBefore: 28 });
    expect(usualOf(days(5, 1))).toBeNull();
  });

  it('leaves out warrants, rights and units', () => {
    expect(['AAPL', 'BRK.B', 'F', 'GOOGL', 'ABCDW', 'ABCDU', 'ABC.WS', 'ABCDEF'].filter(isShare)).toEqual(['AAPL', 'BRK.B', 'F', 'GOOGL']);
  });

  it('loads once a day, keeps it on disk and answers with yesterday’s meanwhile', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tickr-usual-'));
    const load = vi.fn(async (tickers: string[]) => Object.fromEntries(tickers.map((t) => [t, days(10, 100_000).map((b) => ({ ...b, c: 50, v: 100_000 }))])));
    const tickers = async () => ['AAA', 'BBBBW'];
    const first = new UsualVolumes(dir);
    const [a, b] = await Promise.all([first.get(tickers, load, NOW), first.get(tickers, load, NOW)]);
    expect([...a.keys()]).toEqual(['AAA']);
    expect(b).toBe(a);
    await first.get(tickers, load, NOW);
    expect(load).toHaveBeenCalledTimes(1);
    await flushAll();
    const again = new UsualVolumes(dir);
    expect([...(await again.get(tickers, load, NOW)).keys()]).toEqual(['AAA']);
    expect(load).toHaveBeenCalledTimes(1);
    load.mockRejectedValueOnce(new Error('down'));
    expect([...(await again.get(tickers, load, NOW + 86_400_000)).keys()]).toEqual(['AAA']);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });
});

describe('buildScreener', () => {
  const build = (stocks: Record<string, [Usual, RawSnapshot]>) =>
    buildScreener(
      new Map(Object.entries(stocks).map(([s, [u]]) => [s, u])),
      Object.fromEntries(Object.entries(stocks).map(([s, [, x]]) => [s, x])),
      new Map(Object.keys(stocks).map((s) => asset(s))),
      NOW,
    );
  const row = (u: Usual, s: RawSnapshot) => build({ AAA: [u, s] }).rows[0];

  it('puts each stock in the lists it belongs to', () => {
    const { rows, asOf } = build({
      UP: [usual(), snap(103, 110, 3_000_000)],
      DOWN: [usual(), snap(100, 95, 900_000)],
      TINY: [usual(), snap(150, 150, 100)],
      PENNY: [usual({ close: 0.5 }), snap(0.6, 0.8, 9_000_000, 0.5)],
      ASLEEP: [usual({ usual: 1000, volume: 1000 }), snap(100, 100.1, 900_000)],
    });
    expect(rows.map((r) => [r.s, r.lists])).toEqual([
      ['UP', ['active', 'gainers', 'gaps', 'volume']],
      ['DOWN', ['active', 'losers']],
      ['PENNY', ['active']],
      ['ASLEEP', ['active', 'gainers']],
    ]);
    expect(rows[0]).toMatchObject({ p: 110, pc: 100, dv: 330_000_000, rv: 3 });
    expect(rows[0].gap).toBeCloseTo(3);
    expect(asOf).toBe(Date.parse('2026-10-16T19:59:59Z'));
  });

  it('measures the same whether the day itself is already among the days loaded', () => {
    const loadedLater = usual({ day: day(FRIDAY), close: 110, volume: 3_000_000, closeBefore: 100 });
    expect(row(loadedLater, snap(103, 110, 3_000_000))).toEqual(row(usual(), snap(103, 110, 3_000_000)));
  });

  it('doesn’t take a split for a gap', () => {
    const r = row(usual({ close: 50 }), snap(51, 52, 2_000_000, 100));
    expect(r.gap).toBeCloseTo(2);
    expect(r.pc).toBe(50);
  });

  it('goes by the snapshot when the days loaded are old', () => {
    expect(row(usual({ day: day(THURSDAY) - 3, close: 7 }), snap(103, 110, 3_000_000)).pc).toBe(100);
  });

  it('keeps each list to its strongest hundred', () => {
    const many = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`S${i}`, [usual(), snap(100, 101 + i / 10, 1_000_000)] as [Usual, RawSnapshot]]));
    const { rows } = build(many);
    expect(rows.filter((r) => r.lists.includes('gainers'))).toHaveLength(100);
    expect(rows.every((r) => r.p > 115)).toBe(true);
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
        if (url.includes('/stocks/bars')) {
          return reply({ bars: { AAA: Array.from({ length: 8 }, (_, i) => bar(`2026-10-${String(8 + i).padStart(2, '0')}T04:00:00Z`, 1, 2, 1, 2, 900_000)) } });
        }
        if (url.includes('/v2/assets')) {
          return reply([{ symbol: 'AAA', name: 'AAA Inc.', exchange: 'NASDAQ', status: 'active', tradable: true }]);
        }
        if (url.includes('snapshots')) {
          return reply({ AAA: { dailyBar: bar(FRIDAY, 1, 2, 1, 2, 900_000) } });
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
    expect(calls.filter((u) => u.includes('data.test'))).toHaveLength(2);
    expect(calls.find((u) => u.includes('snapshots'))).toContain('feed=delayed_sip');
  });
});
