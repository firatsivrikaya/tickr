import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BinanceStreams } from './binanceStreams';

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: { method: string; params: string[] }[] = [];
  closed = false;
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
    this.closed = true;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop() {
    this.readyState = 3;
    this.onclose?.();
  }
  emit(stream: string, data: unknown) {
    this.onmessage?.({ data: JSON.stringify({ stream, data }) });
  }
}

const make = () => new BinanceStreams('wss://test/stream', (u) => new FakeSocket(u) as unknown as WebSocket);

describe('BinanceStreams', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
  });
  afterEach(() => vi.useRealTimers());

  it('carries every stream on one socket and never closes it when streams change', () => {
    const streams = make();
    const a: unknown[] = [];
    const b: unknown[] = [];
    const stopA = streams.subscribe('btcusdt@kline_1m', (d) => a.push(d));
    streams.subscribe('ethusdt@miniTicker', (d) => b.push(d));
    expect(FakeSocket.all).toHaveLength(1);
    const ws = FakeSocket.all[0];
    ws.open();
    expect(ws.sent).toEqual([{ method: 'SUBSCRIBE', params: ['btcusdt@kline_1m', 'ethusdt@miniTicker'], id: 1 }]);
    ws.emit('btcusdt@kline_1m', { k: 1 });
    ws.emit('ethusdt@miniTicker', { c: '2' });
    expect([a, b]).toEqual([[{ k: 1 }], [{ c: '2' }]]);

    stopA();
    streams.subscribe('btcusdt@kline_5m', () => {});
    vi.advanceTimersByTime(250);
    vi.advanceTimersByTime(250);
    expect(ws.sent.slice(1)).toEqual([
      { method: 'SUBSCRIBE', params: ['btcusdt@kline_5m'], id: 2 },
      { method: 'UNSUBSCRIBE', params: ['btcusdt@kline_1m'], id: 3 },
    ]);
    expect(ws.closed).toBe(false);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('shares a stream between listeners until the last one leaves, keeping the idle connection open', () => {
    const streams = make();
    const stop1 = streams.subscribe('x@miniTicker', () => {});
    const stop2 = streams.subscribe('x@miniTicker', () => {});
    const ws = FakeSocket.all[0];
    ws.open();
    stop1();
    vi.advanceTimersByTime(300);
    expect(ws.sent).toHaveLength(1);
    stop2();
    vi.advanceTimersByTime(300);
    expect(ws.sent[1]).toMatchObject({ method: 'UNSUBSCRIBE', params: ['x@miniTicker'] });
    vi.advanceTimersByTime(10 * 60_000);
    expect(ws.closed).toBe(false);
    streams.subscribe('y@miniTicker', () => {});
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('reconnects with backoff and subscribes again', () => {
    const streams = make();
    const states: string[] = [];
    streams.subscribe('x@miniTicker', () => {}, (s) => states.push(s));
    FakeSocket.all[0].open();
    FakeSocket.all[0].drop();
    expect(states).toEqual(['connecting', 'open', 'closed']);
    vi.advanceTimersByTime(1000);
    const again = FakeSocket.all[1];
    again.open();
    expect(again.sent).toEqual([{ method: 'SUBSCRIBE', params: ['x@miniTicker'], id: 2 }]);
    expect(states.at(-1)).toBe('open');
  });

  it('asks a quiet connection whether it is alive, and replaces one that does not answer', () => {
    const streams = make();
    const states: string[] = [];
    streams.subscribe('x@kline_1m', () => {}, (s) => states.push(s));
    const ws = FakeSocket.all[0];
    ws.open();
    vi.advanceTimersByTime(250);
    ws.emit('x@kline_1m', { k: 1 });
    vi.advanceTimersByTime(29_000);
    expect(ws.sent.map((m) => m.method)).toEqual(['SUBSCRIBE']);
    vi.advanceTimersByTime(1000);
    expect(ws.sent.at(-1)?.method).toBe('LIST_SUBSCRIPTIONS');
    ws.onmessage?.({ data: JSON.stringify({ result: ['x@kline_1m'], id: 2 }) });
    vi.advanceTimersByTime(30_000);
    expect(ws.sent.filter((m) => m.method === 'LIST_SUBSCRIPTIONS')).toHaveLength(2);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(10_000);
    expect(ws.closed).toBe(true);
    expect(states.at(-1)).toBe('closed');
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(2);
  });
});
