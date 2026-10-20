import { marketZone } from './indices';
import type { SymbolInfo } from './symbols';
import { FeedError, type Candle, type CandleRequest, type ConnectionState, type DataFeed, type Interval, type Ticker } from './types';

// The formula feed, loaded the first time a formula is charted, watched or typed into search.
export class LazySpreadFeed implements DataFeed {
  private feed: DataFeed | null = null;
  private loading: Promise<DataFeed> | null = null;
  private readonly legs: () => DataFeed;

  constructor(legs: () => DataFeed) {
    this.legs = legs;
  }

  private load() {
    this.loading ??= import('./spread').then(
      ({ SpreadFeed }) => (this.feed = new SpreadFeed(this.legs)),
      () => {
        this.loading = null;
        throw new FeedError('unavailable', 'Couldn’t load formula charts. Check your connection and try again.');
      },
    );
    return this.loading;
  }

  // Subscriptions return synchronously, so they start once the feed is here; stopping first cancels them.
  private later(start: (feed: DataFeed) => () => void, onFail?: () => void) {
    let stop: (() => void) | null = null;
    let stopped = false;
    this.load().then(
      (feed) => {
        if (!stopped) {
          stop = start(feed);
        }
      },
      () => !stopped && onFail?.(),
    );
    return () => {
      stopped = true;
      stop?.();
    };
  }

  async fetchCandles(symbol: string, interval: Interval, opts?: CandleRequest) {
    return (await this.load()).fetchCandles(symbol, interval, opts);
  }

  supportsInterval(symbol: string, interval: Interval) {
    return this.feed?.supportsInterval?.(symbol, interval) ?? true;
  }

  exchangeZone(symbol: string) {
    return marketZone(symbol);
  }

  async sessions(symbol: string, from: number, to: number) {
    return (await this.load()).sessions?.(symbol, from, to) ?? null;
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
    request?: Pick<CandleRequest, 'regularHours'>,
  ) {
    return this.later((f) => f.subscribeCandles(symbol, interval, onCandle, onState, seed, request), () => onState?.('closed'));
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    return this.later((f) => f.subscribeTickers(symbols, onTick));
  }

  async searchSymbols(query: string): Promise<SymbolInfo[]> {
    return /[-+*/()]/.test(query) ? (await this.load()).searchSymbols(query) : [];
  }
}
