import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerStream } from './serverStream';
import type { ConnectionState } from './types';

class FakeSource {
  static all: FakeSource[] = [];
  readyState = 0;
  closed = false;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private readonly listeners = new Map<string, (e: Event) => void>();
  constructor(readonly url: string) {
    FakeSource.all.push(this);
  }
  addEventListener(type: string, fn: (e: Event) => void) {
    this.listeners.set(type, fn);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    this.listeners.get(type)?.({ type, data: JSON.stringify(data) } as unknown as Event);
  }
}

describe('ServerStream', () => {
  let stream: ServerStream;
  const open = () => FakeSource.all.filter((s) => !s.closed);

  beforeEach(() => {
    vi.useFakeTimers();
    FakeSource.all = [];
    stream = new ServerStream('/api/stream', (u) => new FakeSource(u) as unknown as EventSource);
  });
  afterEach(() => vi.useRealTimers());

  it('batches everything a tab wants into one connection', () => {
    stream.wantAlerts();
    stream.want('chart', ['AAPL']);
    stream.want('watch', ['MSFT', 'AAPL']);
    stream.want('index', ['NDX@1h', 'NDX']);
    vi.advanceTimersByTime(25);
    expect(open()).toHaveLength(1);
    expect(decodeURIComponent(open()[0].url)).toBe('/api/stream?alerts=1&chart=AAPL&watch=AAPL,MSFT&index=NDX,NDX@1h');
  });

  it('reference-counts symbols and closes the old stream when the set changes', () => {
    const a = stream.want('watch', ['AAPL']);
    const b = stream.want('watch', ['AAPL', 'NVDA']);
    vi.advanceTimersByTime(25);
    b();
    vi.advanceTimersByTime(25);
    expect(FakeSource.all).toHaveLength(2);
    expect(FakeSource.all[0].closed).toBe(true);
    expect(decodeURIComponent(open()[0].url)).toBe('/api/stream?watch=AAPL');
    a();
    vi.advanceTimersByTime(25);
    expect(open()).toHaveLength(0);
  });

  it('lets go of its connection while paused and takes back everything wanted by then', () => {
    stream.want('watch', ['AAPL']);
    vi.advanceTimersByTime(25);
    stream.pause();
    stream.want('watch', ['MSFT']);
    vi.advanceTimersByTime(60_000);
    expect(open()).toHaveLength(0);
    stream.resume();
    vi.advanceTimersByTime(25);
    expect(open()).toHaveLength(1);
    expect(decodeURIComponent(open()[0].url)).toBe('/api/stream?watch=AAPL,MSFT');
  });

  it('routes events to handlers registered before or after connecting', () => {
    const early = vi.fn();
    stream.on('quotes', early);
    stream.want('watch', ['AAPL']);
    vi.advanceTimersByTime(25);
    const late = vi.fn();
    stream.on('trades', late);
    open()[0].emit('quotes', [{ s: 'AAPL' }]);
    open()[0].emit('trades', [{ s: 'AAPL' }]);
    expect(early).toHaveBeenCalledWith([{ s: 'AAPL' }]);
    expect(late).toHaveBeenCalledWith([{ s: 'AAPL' }]);
  });

  it("gives a late listener each streamed symbol's latest price, and forgets symbols no longer streamed", async () => {
    const chart = stream.want('index', ['KS200']);
    stream.on('index-quotes', () => {});
    vi.advanceTimersByTime(20);
    open()[0].emit('index-quotes', [{ s: 'KS200', p: 863.6 }]);
    const watch = stream.want('index', ['KS200']);
    const late = vi.fn();
    stream.on('index-quotes', late);
    await Promise.resolve();
    expect(late).toHaveBeenCalledWith([{ s: 'KS200', p: 863.6 }]);
    expect(FakeSource.all).toHaveLength(1);
    chart();
    watch();
    vi.advanceTimersByTime(20);
    const after = vi.fn();
    stream.on('index-quotes', after);
    await Promise.resolve();
    expect(after).not.toHaveBeenCalled();
  });

  it('does not report "connecting" when switching symbols on an open stream', () => {
    const states: ConnectionState[] = [];
    stream.onState((s) => states.push(s));
    stream.want('chart', ['AAPL']);
    vi.advanceTimersByTime(25);
    open()[0].onopen?.();
    stream.want('chart', ['MSFT']);
    vi.advanceTimersByTime(25);
    open()[0].onopen?.();
    expect(states).toEqual(['closed', 'connecting', 'open']);
  });

  it('opens the stream again after an answer that ends it for good, such as a proxy error while tickr restarts', () => {
    const states: ConnectionState[] = [];
    stream.onState((s) => states.push(s));
    stream.wantAlerts();
    vi.advanceTimersByTime(25);
    const first = open()[0];
    first.onopen?.();
    first.readyState = 2;
    first.onerror?.();
    expect(states.at(-1)).toBe('closed');
    vi.advanceTimersByTime(1000);
    expect(FakeSource.all).toHaveLength(2);
    const second = FakeSource.all[1];
    expect(second.url).toBe(first.url);
    second.readyState = 2;
    second.onerror?.();
    vi.advanceTimersByTime(1000);
    expect(FakeSource.all).toHaveLength(2);
    vi.advanceTimersByTime(1000);
    expect(FakeSource.all).toHaveLength(3);
    FakeSource.all[2].onopen?.();
    expect(states.at(-1)).toBe('open');
  });
});
