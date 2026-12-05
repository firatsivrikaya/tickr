import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HyperliquidStream } from '../src/data/hyperliquid.ts';
import type { Listener, StockHub } from './hub.ts';
import { flushAll } from './jsonFile.ts';
import { createIndexApi, FredBars, FredRates, indexInterests, IndexPrices, streamIndex } from './indices.ts';

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: { method: string; subscription: unknown }[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor() {
    FakeSocket.all.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = 3;
  }
  emit(channel: string, data: unknown) {
    this.onmessage?.({ data: JSON.stringify({ channel, data }) });
  }
}

const candle = (t: number, c: string) => ({ t, s: 'xyz:XYZ100', i: '1h', o: '29000', h: '29100', l: '28950', c, v: '12.5' });
const ctx = (midPx: string) => ({ coin: 'xyz:XYZ100', ctx: { midPx, prevDayPx: '29112.0' } });

describe('index stream interests', () => {
  it('keep only known perps and the intervals Hyperliquid serves', () => {
    const url = new URL('http://x/api/stream?index=NDX,NDX@1h,SPX@1w,DJI,N225@1d,NDX@1h@x,ndx,NDX');
    expect(indexInterests(url)).toEqual(['NDX', 'NDX@1h', 'N225@1d']);
  });
});

describe('index fan-out', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
  });
  afterEach(() => vi.useRealTimers());

  it('serves every tab from one upstream connection, coalescing bursts', () => {
    const stream = new HyperliquidStream('wss://test', () => new FakeSocket() as unknown as WebSocket);
    const tabA: [string, unknown][] = [];
    const tabB: [string, unknown][] = [];
    const stopA = streamIndex(stream, ['NDX', 'NDX@1h'], (e, d) => tabA.push([e, d]));
    const stopB = streamIndex(stream, ['NDX@1h'], (e, d) => tabB.push([e, d]));
    expect(FakeSocket.all).toHaveLength(1);
    const ws = FakeSocket.all[0];
    ws.readyState = 1;
    ws.onopen?.();
    expect(ws.sent.map((m) => m.method)).toEqual(['subscribe', 'subscribe']);

    ws.emit('activeAssetCtx', ctx('29020.0'));
    ws.emit('activeAssetCtx', ctx('29025.0'));
    ws.emit('candle', candle(1792342800000, '29020.0'));
    ws.emit('candle', candle(1792342800000, '29025.0'));
    expect(tabA).toEqual([]);
    vi.advanceTimersByTime(100);
    const bar = { s: 'NDX', i: '1h', t: 1792342800000, o: 29000, h: 29100, l: 28950, c: 29025, v: 12.5 };
    expect(tabA).toEqual([
      ['index-quotes', [{ s: 'NDX', p: 29025, pc: 29112 }]],
      ['index-candles', [bar]],
    ]);
    expect(tabB).toEqual([['index-candles', [bar]]]);

    stopA();
    expect(ws.sent.filter((m) => m.method === 'unsubscribe')).toEqual([
      { method: 'unsubscribe', subscription: { type: 'activeAssetCtx', coin: 'xyz:XYZ100' } },
    ]);
    ws.emit('candle', candle(1792346400000, '29030.0'));
    vi.advanceTimersByTime(100);
    expect(tabA).toHaveLength(2);
    expect(tabB).toHaveLength(2);
    stopB();
    expect(ws.sent.filter((m) => m.method === 'unsubscribe')).toHaveLength(2);
  });

  it('feeds alerts perp prices as they come, and ETF-based ones scaled from the stock hub', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-04T15:00:00Z'));
    const stream = new HyperliquidStream('wss://test', () => new FakeSocket() as unknown as WebSocket);
    const listeners = new Set<Listener>();
    const hub = { add: (l: Listener) => listeners.add(l), remove: (l: Listener) => listeners.delete(l) } as unknown as StockHub;
    const onPrice = vi.fn();
    const prices = new IndexPrices(stream, hub, onPrice);
    prices.setSymbols(['INDEX:NDX', 'INDEX:DJI']);
    FakeSocket.all[0].emit('activeAssetCtx', ctx('29025.0'));
    expect(onPrice).toHaveBeenLastCalledWith('INDEX:NDX', 29025);
    const [etf] = listeners;
    expect([...etf.watch]).toEqual(['DIA']);
    etf.send('quotes', [{ s: 'DIA', p: 428.5, pc: 427 }]);
    expect(onPrice).toHaveBeenLastCalledWith('INDEX:DJI', 42850);
    prices.close();
    expect(listeners.size).toBe(0);
    FakeSocket.all[0].emit('activeAssetCtx', ctx('29026.0'));
    expect(onPrice).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('keeps a perp’s prices from alerts while the market it stands in for is shut, as on a weekend', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const stream = new HyperliquidStream('wss://test', () => new FakeSocket() as unknown as WebSocket);
    const onPrice = vi.fn();
    const prices = new IndexPrices(stream, null, onPrice);
    prices.setSymbols(['INDEX:NDX']);
    const socket = FakeSocket.all.at(-1)!;
    vi.setSystemTime(Date.parse('2026-12-05T07:18:00Z'));
    socket.emit('activeAssetCtx', ctx('26800.0'));
    vi.setSystemTime(Date.parse('2026-12-04T22:30:00Z'));
    socket.emit('activeAssetCtx', ctx('26801.0'));
    expect(onPrice).not.toHaveBeenCalled();
    vi.setSystemTime(Date.parse('2026-12-04T21:30:00Z'));
    socket.emit('activeAssetCtx', ctx('26802.0'));
    expect(onPrice).toHaveBeenCalledWith('INDEX:NDX', 26802);
    prices.close();
    vi.useRealTimers();
  });
});

const FRED_CSV = 'observation_date,DGS10\n2026-10-12,\n2026-10-13,5.05\n2026-10-14,.\n2026-10-15,5.10\n';
const day = (d: string) => Date.parse(`${d}T00:00:00Z`);

describe('FRED daily rates', () => {
  it('leaves out days the market was shut, so the next day opens at the real close before', async () => {
    const csv = 'observation_date,NASDAQ100\n2019-04-18,7713\n2019-04-19,7700\n2019-04-22,7730\n';
    const rates = new FredRates((async () => new Response(csv)) as unknown as typeof fetch);
    const bars = await rates.bars('NASDAQ100');
    expect(bars.map((b) => new Date(b.t).toISOString().slice(0, 10))).toEqual(['2019-04-18', '2019-04-22']);
    expect(bars[1].o).toBe(7713);
  });

  it('chart one bar per published day from the previous close, skipping holidays', async () => {
    const rates = new FredRates((async () => new Response(FRED_CSV)) as unknown as typeof fetch);
    expect(await rates.bars('DGS10')).toEqual([
      { t: day('2026-10-13'), o: 5.05, h: 5.05, l: 5.05, c: 5.05, v: 0 },
      { t: day('2026-10-15'), o: 5.05, h: 5.1, l: 5.05, c: 5.1, v: 0 },
    ]);
  });

  it('fetch once per hour, share a request in flight and fall back to a stale copy', async () => {
    let now = 0;
    let fail = false;
    const fetchFn = vi.fn(async () => (fail ? new Response('down', { status: 503 }) : new Response(FRED_CSV)));
    const rates = new FredRates(fetchFn as unknown as typeof fetch, () => now);
    const [a, b] = await Promise.all([rates.bars('DGS10'), rates.bars('DGS10')]);
    expect(a).toBe(b);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now = 30 * 60_000;
    await rates.bars('DGS10');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now = 2 * 60 * 60_000;
    fail = true;
    expect(await rates.bars('DGS10')).toBe(a);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    await expect(new FredRates(fetchFn as unknown as typeof fetch).bars('DGS10')).rejects.toThrow('FRED: 503');
  });

  it('keep their last copy across a restart, however old, for when the source is down', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tickr-rates-'));
    let now = 0;
    let up = true;
    const fetchFn = vi.fn(async () => (up ? new Response(FRED_CSV) : new Response('down', { status: 503 })));
    const start = () => new FredRates(fetchFn as unknown as typeof fetch, () => now, {}, dir);
    const first = await start().bars('DGS10');
    await flushAll();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now = 30 * 60_000;
    expect(await start().bars('DGS10')).toEqual(first);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now = 30 * 24 * 60 * 60_000;
    up = false;
    expect(await start().bars('DGS10')).toEqual(first);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    rmSync(dir, { recursive: true, force: true });
  });

  it('treat a damaged copy as none', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tickr-rates-'));
    writeFileSync(join(dir, 'DGS10.json'), '{"at":');
    const fetchFn = vi.fn(async () => new Response(FRED_CSV));
    expect(await new FredRates(fetchFn as unknown as typeof fetch, () => 0, {}, dir).bars('DGS10')).not.toHaveLength(0);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    rmSync(dir, { recursive: true, force: true });
  });

  it('answer a chart a copy under a day old at once and refresh it behind the answer', async () => {
    let now = 0;
    let csv = FRED_CSV;
    const fetchFn = vi.fn(async () => new Response(csv));
    const rates = new FredRates(fetchFn as unknown as typeof fetch, () => now);
    const first = await rates.bars('DGS10');
    now = 2 * 60 * 60_000;
    csv = FRED_CSV.trimEnd().split('\n').slice(0, -1).join('\n') + '\n';
    expect(await rates.bars('DGS10', true)).toBe(first);
    await vi.waitFor(() => expect(rates.bars('DGS10', true)).resolves.not.toBe(first));
    now = 3 * 24 * 60 * 60_000;
    const waited = rates.bars('DGS10', true);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    await waited;
  });

  it('hand a prefixed series to its source, and refuse a prefix no source has', async () => {
    const bars = [{ t: 0, o: 1, h: 1, l: 1, c: 1, v: 0 }];
    const cboe = { bars: vi.fn(async () => bars) };
    const rates = new FredRates((async () => new Response(FRED_CSV)) as unknown as typeof fetch, () => 0, { cboe });
    expect(await rates.bars('cboe:VIX')).toBe(bars);
    expect(cboe.bars).toHaveBeenCalledWith('VIX');
    await expect(rates.bars('ecb:DXY')).rejects.toThrow('Unknown series');
    await expect(rates.bars('constructor:X')).rejects.toThrow('Unknown series');
  });

  it('serve known series only, up to an end time', async () => {
    const fetchFn = async () => new Response(FRED_CSV);
    const api = createIndexApi(fetchFn as unknown as typeof fetch);
    const call = async (path: string) => {
      let status = 0;
      let body = '';
      const res = {
        writeHead: (s: number) => ((status = s), res),
        setHeader: () => res,
        end: (b?: string) => ((body = b ?? ''), res),
      };
      await api({ url: path, method: 'GET' } as never, res as never);
      return { status, body: JSON.parse(body || 'null') };
    };
    expect((await call('/api/index/rates?series=DGS10')).body.map((b: { c: number }) => b.c)).toEqual([5.05, 5.1]);
    expect((await call(`/api/index/rates?series=DGS10&end=${day('2026-10-14')}`)).body).toHaveLength(1);
    expect((await call('/api/index/rates?series=DGS10&limit=1')).body[0].c).toBe(5.1);
    expect((await call('/api/index/rates?series=PCOPPUSDM')).status).toBe(404);
  });

  it('price alerts on series without a perp as each value is published', async () => {
    vi.useFakeTimers();
    let csv = 'observation_date,UNRATE\n2026-08-01,4.3\n2026-09-01,4.2\n';
    let now = 0;
    const rates = new FredRates((async () => new Response(csv)) as unknown as typeof fetch, () => now);
    const onPrice = vi.fn();
    const stream = new HyperliquidStream('wss://test', () => new FakeSocket() as unknown as WebSocket);
    const prices = new IndexPrices(stream, null, onPrice, rates);
    prices.setSymbols(['INDEX:USUR']);
    await vi.advanceTimersByTimeAsync(0);
    expect(onPrice).toHaveBeenLastCalledWith('INDEX:USUR', 4.2);
    csv += '2026-10-01,4.4\n';
    now = 2 * 60 * 60_000;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(onPrice).toHaveBeenLastCalledWith('INDEX:USUR', 4.4);
    prices.close();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(onPrice).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('feed indicator alerts from the shared cache, a new daily value arriving as a new bar', async () => {
    vi.useFakeTimers();
    let csv = FRED_CSV;
    let now = 0;
    const rates = new FredRates((async () => new Response(csv)) as unknown as typeof fetch, () => now);
    const bars = new FredBars(rates);
    expect((await bars.fetchCandles('INDEX:US10Y', '1d')).map((c) => c.close)).toEqual([5.05, 5.1]);
    const candles: number[] = [];
    const stop = bars.subscribeCandles('INDEX:US10Y', '1d', (c) => candles.push(c.close));
    await vi.advanceTimersByTimeAsync(0);
    csv += '2026-10-16,5.02\n';
    now = 2 * 60 * 60_000;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(candles).toEqual([5.02]);
    stop();
    vi.useRealTimers();
  });
});
