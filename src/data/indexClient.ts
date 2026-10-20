import type { IndexStatus, WireIndexCandle } from '../../shared/indices';
import type { WireBar, WireQuote } from '../../shared/stocks';
import { HyperliquidFeed, quoteTicker } from './hyperliquid';
import { serverStream, type ServerStream } from './serverStream';
import { tickerOf } from './symbols';
import {
  FeedError,
  type Candle,
  type CandleRequest,
  type ConnectionState,
  type DataFeed,
  type Interval,
  type Ticker,
} from './types';

// Index perps through tickr's server, which keeps one upstream connection for every tab and for alerts.
export class ServerIndexFeed implements DataFeed {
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
    const res = await fetch(`${this.base}/bars?${params}`);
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

// Waits for the choice between the server and the exchange, which only a request can make.
class DeferredFeed implements DataFeed {
  private feed: DataFeed | null = null;
  private choice: Promise<DataFeed> | null = null;
  private readonly choose: () => Promise<DataFeed>;

  constructor(choose: () => Promise<DataFeed>) {
    this.choose = choose;
  }

  private ready() {
    this.choice ??= this.choose().then((feed) => (this.feed = feed));
    return this.choice;
  }

  private later(start: (feed: DataFeed) => () => void) {
    if (this.feed) {
      return start(this.feed);
    }
    let stop: (() => void) | null = null;
    let closed = false;
    void this.ready().then((feed) => {
      if (!closed) {
        stop = start(feed);
      }
    });
    return () => {
      closed = true;
      stop?.();
    };
  }

  async fetchCandles(symbol: string, interval: Interval, opts?: CandleRequest) {
    return (await this.ready()).fetchCandles(symbol, interval, opts);
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
  ) {
    return this.later((feed) => feed.subscribeCandles(symbol, interval, onCandle, onState));
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    return this.later((feed) => feed.subscribeTickers(symbols, onTick));
  }

  async searchSymbols() {
    return [];
  }
}

// Index perps through tickr's server when there is one. A static deploy has no server, and Hyperliquid accepts
// requests from browsers, so the page then talks to it directly.
export function perpIndexFeed(base = '/api/index'): DataFeed {
  return new DeferredFeed(async () => {
    const status = await fetch(`${base}/status`)
      .then((r) => (r.ok ? (r.json() as Promise<IndexStatus>) : null))
      .catch(() => null);
    return status?.live ? new ServerIndexFeed(base) : new HyperliquidFeed();
  });
}
