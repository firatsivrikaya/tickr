import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HyperliquidStream } from '../src/data/hyperliquid.ts';
import type { Listener, StockHub } from './hub.ts';
import { indexInterests, IndexPrices, streamIndex } from './indices.ts';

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
  });
});
