import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HyperliquidStream, perpCandles } from './hyperliquid';
import { quoteTicker } from './symbols';

const raw = { t: 1792343460000, T: 1792343519999, s: 'xyz:XYZ100', i: '1m', o: '29027.0', c: '29022.0', h: '29027.5', l: '29021.0', v: '1.198', n: 22 };

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop() {
    this.readyState = 3;
    this.onclose?.();
  }
  emit(channel: string, data: unknown) {
    this.onmessage?.({ data: JSON.stringify({ channel, data }) });
  }
}

const fakeStream = () => new HyperliquidStream('wss://test', (u) => new FakeSocket(u) as unknown as WebSocket);

describe('Hyperliquid payloads', () => {
  it('measure a quote against the price a day ago', () => {
    const t = quoteTicker('INDEX:NDX', { s: 'NDX', p: 29025, pc: 29112 });
    expect(t.change).toBe(-87);
    expect(t.changePct).toBeCloseTo((-87 / 29112) * 100, 12);
  });

  it('asks for the window that holds the bars wanted and drops any newer than the end', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify([raw, { ...raw, t: raw.t + 60_000 }])));
    const rows = await perpCandles('NDX', '1m', { endTime: raw.t + 30_000, limit: 3 }, fetchFn as unknown as typeof fetch);
    expect(rows).toEqual([{ time: raw.t, open: 29027, high: 29027.5, low: 29021, close: 29022, volume: 1.198 }]);
    const body = JSON.parse((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body).toEqual({
      type: 'candleSnapshot',
      req: { coin: 'xyz:XYZ100', interval: '1m', startTime: raw.t + 30_000 - 180_000, endTime: raw.t + 30_000 },
    });
  });

  it('report upstream failures and unknown symbols as feed errors', async () => {
    const down = async () => new Response('busy', { status: 429 });
    await expect(perpCandles('SPX', '1h', {}, down as typeof fetch)).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(perpCandles('DJI', '1h')).rejects.toMatchObject({ kind: 'not-found' });
  });
});

describe('HyperliquidStream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
  });
  afterEach(() => vi.useRealTimers());

  const subs = (ws: FakeSocket) => ws.sent.filter((m) => (m as { method: string }).method !== 'ping');

  it('subscribes once per channel however many listen, and leaves when the last one goes', () => {
    const stream = fakeStream();
    const a = vi.fn();
    const b = vi.fn();
    const stopA = stream.candles('NDX', '1m', a);
    const stopB = stream.candles('NDX', '1m', b);
    expect(FakeSocket.all).toHaveLength(1);
    const ws = FakeSocket.all[0];
    ws.open();
    expect(subs(ws)).toEqual([{ method: 'subscribe', subscription: { type: 'candle', coin: 'xyz:XYZ100', interval: '1m' } }]);
    ws.emit('candle', raw);
    ws.emit('candle', { ...raw, i: '5m' });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    stopA();
    stopA();
    expect(subs(ws)).toHaveLength(1);
    stopB();
    expect(subs(ws)[1]).toEqual({ method: 'unsubscribe', subscription: { type: 'candle', coin: 'xyz:XYZ100', interval: '1m' } });
    vi.advanceTimersByTime(30_000);
    expect(ws.readyState).toBe(3);
  });

  it('hands someone joining an open channel its latest price at once', () => {
    const stream = fakeStream();
    stream.quotes('KS200', () => {});
    const ws = FakeSocket.all[0];
    ws.open();
    ws.emit('activeAssetCtx', { coin: 'xyz:KR200', ctx: { midPx: '863.6', prevDayPx: '856.75' } });
    const late = vi.fn();
    stream.quotes('KS200', late);
    expect(late).toHaveBeenCalledWith({ s: 'KS200', p: 863.6, pc: 856.75 });
    expect(subs(ws)).toHaveLength(1);
  });

  it('prices quotes at the mid, or the mark when the book is empty, and skips ones without a price', () => {
    const stream = fakeStream();
    const quote = vi.fn();
    stream.quotes('NDX', quote);
    const ws = FakeSocket.all[0];
    ws.open();
    const ctx = { prevDayPx: '29112.0', markPx: '29024.0', midPx: '29025.0' };
    ws.emit('activeAssetCtx', { coin: 'xyz:XYZ100', ctx });
    ws.emit('activeAssetCtx', { coin: 'xyz:XYZ100', ctx: { ...ctx, midPx: null } });
    ws.emit('activeAssetCtx', { coin: 'xyz:XYZ100', ctx: { markPx: 'x' } });
    expect(quote.mock.calls).toEqual([[{ s: 'NDX', p: 29025, pc: 29112 }], [{ s: 'NDX', p: 29024, pc: 29112 }]]);
  });

  it('reconnects with backoff and restores its channels', () => {
    const stream = fakeStream();
    const states: string[] = [];
    stream.onState((s) => states.push(s));
    const quote = vi.fn();
    stream.quotes('SPX', quote);
    FakeSocket.all[0].open();
    FakeSocket.all[0].drop();
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    const ws = FakeSocket.all[1];
    ws.open();
    expect(subs(ws)).toEqual([{ method: 'subscribe', subscription: { type: 'activeAssetCtx', coin: 'xyz:SP500' } }]);
    ws.emit('activeAssetCtx', { coin: 'xyz:SP500', ctx: { midPx: '7621.5', prevDayPx: '7600.0' } });
    ws.emit('activeAssetCtx', { coin: 'xyz:SP500', ctx: { midPx: '7621.5', prevDayPx: '7600.0', markPx: '7621.4' } });
    expect(quote).toHaveBeenCalledTimes(1);
    expect(quote).toHaveBeenCalledWith({ s: 'SPX', p: 7621.5, pc: 7600 });
    expect(states).toEqual(['closed', 'connecting', 'open', 'connecting', 'open']);
  });
});

describe('a connection that has died without closing', () => {
  it('is replaced once it has gone quiet, and left alone while it answers', async () => {
    vi.useFakeTimers();
    const before = FakeSocket.all.length;
    const stream = fakeStream();
    stream.quotes('NDX', () => {});
    const socket = FakeSocket.all[before];
    socket.readyState = 1;
    socket.onopen?.();
    await vi.advanceTimersByTimeAsync(70_000);
    socket.emit('pong', {});
    await vi.advanceTimersByTimeAsync(70_000);
    expect(FakeSocket.all.length).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeSocket.all.length).toBe(before + 2);
    stream.close();
    vi.useRealTimers();
  });
});
