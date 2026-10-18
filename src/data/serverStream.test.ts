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
});
