import type { WireQuote } from '../shared/stocks.ts';
import { tickerOf } from '../src/data/symbols.ts';
import type { DataFeed } from '../src/data/types.ts';
import type { Listener, StockHub } from './hub.ts';

// The day's change as the browser's portfolio counts it: since the previous regular close for stocks (extended hours
// included in `price`), over the last 24 hours for crypto. Absent from sources that know only the price.
export interface DayQuote {
  price: number;
  change: number;
  time?: number;
}

export type PriceListener = (symbol: string, price: number, quote?: DayQuote) => void;

export interface PriceSource {
  setSymbols(ids: string[]): void;
  close(): void;
}

export class FeedPrices implements PriceSource {
  private readonly feed: Pick<DataFeed, 'subscribeTickers'>;
  private readonly onPrice: PriceListener;
  private stop = () => {};
  private key = '';

  constructor(feed: Pick<DataFeed, 'subscribeTickers'>, onPrice: PriceListener) {
    this.feed = feed;
    this.onPrice = onPrice;
  }

  setSymbols(ids: string[]) {
    const key = [...new Set(ids)].sort().join(',');
    if (key === this.key) {
      return;
    }
    this.close();
    this.key = key;
    if (key) {
      this.stop = this.feed.subscribeTickers(key.split(','), (t) => this.onPrice(t.symbol, t.price, { price: t.price, change: t.change, time: t.time }));
    }
  }

  close() {
    this.stop();
    this.stop = () => {};
    this.key = '';
  }
}

export class HubPrices implements PriceSource {
  private readonly hub: StockHub;
  private readonly onPrice: PriceListener;
  private listener: Listener | null = null;
  private key = '';

  constructor(hub: StockHub, onPrice: PriceListener) {
    this.hub = hub;
    this.onPrice = onPrice;
  }

  setSymbols(ids: string[]) {
    const key = [...ids].sort().join(',');
    if (key === this.key) {
      return;
    }
    this.close();
    this.key = key;
    if (ids.length === 0) {
      return;
    }
    const byTicker = new Map(ids.map((id) => [tickerOf(id), id]));
    const listener: Listener = {
      chart: new Set(),
      watch: new Set(byTicker.keys()),
      send: (event, data) => {
        if (event !== 'quotes') {
          return;
        }
        for (const q of data as WireQuote[]) {
          const id = byTicker.get(q.s);
          if (id) {
            this.onPrice(id, q.p, { price: q.p, change: q.p - q.pc, time: q.t });
          }
        }
      },
    };
    this.listener = listener;
    this.hub.add(listener);
  }

  close() {
    if (this.listener) {
      this.hub.remove(this.listener);
    }
    this.listener = null;
    this.key = '';
  }
}
