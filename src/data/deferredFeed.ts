import { FeedError, type Candle, type CandleRequest, type ConnectionState, type DataFeed, type Interval, type Ticker } from './types';

// A feed that only exists once a promise settles: one loaded on first use, or one a request has to choose. Calls
// wait for it; a failure is reported to them and the next call tries again.
export class DeferredFeed implements DataFeed {
  private feed: DataFeed | null = null;
  private choice: Promise<DataFeed> | null = null;
  private readonly choose: () => Promise<DataFeed>;

  constructor(choose: () => Promise<DataFeed>) {
    this.choose = choose;
  }

  private ready() {
    this.choice ??= this.choose().then(
      (feed) => (this.feed = feed),
      () => {
        this.choice = null;
        throw new FeedError('network', 'Couldn’t load this market’s data. Check your connection and try again.');
      },
    );
    return this.choice;
  }

  private later(start: (feed: DataFeed) => () => void, onFail?: () => void) {
    if (this.feed) {
      return start(this.feed);
    }
    let stop: (() => void) | null = null;
    let closed = false;
    this.ready().then(
      (feed) => {
        if (!closed) {
          stop = start(feed);
        }
      },
      () => {
        if (!closed) {
          onFail?.();
        }
      },
    );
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
    return this.later(
      (feed) => feed.subscribeCandles(symbol, interval, onCandle, onState),
      () => onState?.('closed'),
    );
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    return this.later((feed) => feed.subscribeTickers(symbols, onTick));
  }

  async searchSymbols() {
    return [];
  }
}
