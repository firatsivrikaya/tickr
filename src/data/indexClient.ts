import type { IndexStatus, WireIndexCandle } from '../../shared/indices';
import type { WireBar, WireQuote } from '../../shared/stocks';
import { DeferredFeed } from './deferredFeed';
import { serverStream, type ServerStream } from './serverStream';
import { quoteTicker, tickerOf } from './symbols';
import {
  FeedError,
  type Candle,
  type CandleRequest,
  type ConnectionState,
  type DataFeed,
  type Interval,
  type Ticker,
} from './types';

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal!.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) {
      abort();
    }
  });

class ServerIndexFeed implements DataFeed {
  private readonly base: string;
  private readonly events: ServerStream;

  constructor(base = '/api/index', events: ServerStream = serverStream) {
    this.base = base;
    this.events = events;
  }

  async fetchCandles(symbol: string, interval: Interval, opts: CandleRequest = {}) {
    const params = new URLSearchParams({ symbol: tickerOf(symbol), interval, limit: String(opts.limit ?? 1000) });
    if (opts.endTime !== undefined) {
      params.set('end', String(opts.endTime));
    }
    if (opts.background) {
      params.set('background', '1');
    }
    let res = await fetch(`${this.base}/bars?${params}`, { signal: opts.signal });
    while (res.status === 202) {
      const { retryMs } = (await res.json()) as { retryMs: number };
      await pause(retryMs, opts.signal);
      res = await fetch(`${this.base}/bars?${params}`, { signal: opts.signal });
    }
    if (res.status === 204) {
      throw new FeedError('busy', 'Skipped while index data is busy.');
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      const kind = res.status === 400 || res.status === 404 ? 'not-found' : 'unavailable';
      throw new FeedError(kind, body?.error ?? `Index data request failed (${res.status})`);
    }
    const bars = (await res.json()) as WireBar[];
    return bars.map((b): Candle => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }));
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
  ) {
    const ticker = tickerOf(symbol);
    return this.stream([`${ticker}@${interval}`], 'index-candles', onState, (list: WireIndexCandle[]) => {
      for (const b of list) {
        if (b.s !== ticker || b.i !== interval) {
          continue;
        }
        onCandle({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v });
      }
    });
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    if (symbols.length === 0) {
      return () => {};
    }
    const ids = new Map(symbols.map((id) => [tickerOf(id), id]));
    return this.stream([...ids.keys()], 'index-quotes', undefined, (quotes: WireQuote[]) => {
      for (const q of quotes) {
        const id = ids.get(q.s);
        if (id) {
          onTick(quoteTicker(id, q));
        }
      }
    });
  }

  async searchSymbols() {
    return [];
  }

  private stream(
    interests: string[],
    event: string,
    onState: ((s: ConnectionState) => void) | undefined,
    handle: (data: never) => void,
  ) {
    const release = this.events.want('index', interests);
    const off = this.events.on(event, handle);
    const offState = onState ? this.events.onState(onState) : () => {};
    return () => {
      release();
      off();
      offState();
    };
  }
}

// Index perps through tickr's server when there is one. A static deploy has no server, and Hyperliquid accepts
// requests from browsers, so the page then talks to it directly.
export function perpIndexFeed(base = '/api/index'): DataFeed {
  return new DeferredFeed(async () => {
    const status = await fetch(`${base}/status`)
      .then((r) => (r.ok ? (r.json() as Promise<IndexStatus>) : null))
      .catch(() => null);
    return status?.live ? new ServerIndexFeed(base) : new (await import('./hyperliquid')).HyperliquidFeed();
  });
}
