import type { WireBar } from '../../shared/stocks';
import { indexFred } from './indices';
import type { SymbolInfo } from './symbols';
import {
  FeedError,
  type Candle,
  type CandleRequest,
  type ConnectionState,
  type DataFeed,
  type Interval,
  type Ticker,
} from './types';

// FRED publishes once a business day, so the latest value is looked up again on this schedule rather than streamed.
const REFRESH_MS = 30 * 60_000;

// Official daily series from the Federal Reserve (FRED), through tickr's server: one value per business day, no
// live updates.
export class FredFeed implements DataFeed {
  private readonly base: string;

  constructor(base = '/api/index') {
    this.base = base;
  }

  private series(symbol: string) {
    const series = indexFred(symbol);
    if (!series) {
      throw new FeedError('not-found', `No daily series for ${symbol}.`);
    }
    return series;
  }

  async fetchCandles(symbol: string, interval: Interval, opts: CandleRequest = {}) {
    if (interval !== '1d') {
      throw new FeedError('not-found', 'Only daily values are published for this rate.');
    }
    const params = new URLSearchParams({ series: this.series(symbol), limit: String(opts.limit ?? 1000) });
    if (opts.endTime !== undefined) {
      params.set('end', String(opts.endTime));
    }
    const res = await fetch(`${this.base}/rates?${params}`);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      const kind = res.status === 404 ? 'not-found' : 'unavailable';
      throw new FeedError(kind, body?.error ?? `Rates request failed (${res.status})`);
    }
    const bars = (await res.json()) as WireBar[];
    return bars.map((b): Candle => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }));
  }

  supportsInterval(_symbol: string, interval: Interval) {
    return interval === '1d';
  }

  subscribeCandles(
    _symbol: string,
    _interval: Interval,
    _onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
  ) {
    onState?.('open');
    return () => {};
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    if (symbols.length === 0) {
      return () => {};
    }
    let stopped = false;
    const refresh = () => {
      for (const symbol of symbols) {
        this.fetchCandles(symbol, '1d', { limit: 2 })
          .then((bars) => {
            const [prev, last] = bars.length > 1 ? bars : [bars[0], bars[0]];
            if (stopped || !last) {
              return;
            }
            const change = last.close - prev.close;
            onTick({ symbol, price: last.close, change, changePct: prev.close ? (change / prev.close) * 100 : 0 });
          })
          .catch(() => {});
      }
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  async searchSymbols(): Promise<SymbolInfo[]> {
    return [];
  }
}
