import { describe, expect, it, vi } from 'vitest';
import type { Ticker } from '../src/data/types.ts';
import type { WireQuote } from '../shared/stocks.ts';
import type { Listener, StockHub } from './hub.ts';
import { FeedPrices, HubPrices, type DayQuote } from './prices.ts';

describe('FeedPrices', () => {
  it("streams a feed's tickers as prices, resubscribing only when the symbols change", () => {
    const ticks: ((t: Ticker) => void)[] = [];
    const stop = vi.fn();
    const subscribeTickers = vi.fn((_symbols: string[], onTick: (t: Ticker) => void) => {
      ticks.push(onTick);
      return stop;
    });
    const prices: [string, number, DayQuote | undefined][] = [];
    const source = new FeedPrices({ subscribeTickers }, (symbol, price, quote) => prices.push([symbol, price, quote]));
    source.setSymbols(['BINANCE:ETHUSDT', 'BINANCE:BTCUSDT', 'BINANCE:ETHUSDT']);
    source.setSymbols(['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT']);
    expect(subscribeTickers).toHaveBeenCalledTimes(1);
    expect(subscribeTickers).toHaveBeenCalledWith(['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT'], expect.any(Function));
    ticks[0]({ symbol: 'BINANCE:BTCUSDT', price: 80_000, change: -1500, changePct: -1.8 });
    expect(prices).toEqual([['BINANCE:BTCUSDT', 80_000, { price: 80_000, change: -1500, time: undefined }]]);
    source.setSymbols([]);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(subscribeTickers).toHaveBeenCalledTimes(1);
  });
});

describe('HubPrices', () => {
  it("passes the hub's quotes on as prices with the change since the previous close and the trade time", () => {
    const listeners = new Set<Listener>();
    const hub = { add: (l: Listener) => listeners.add(l), remove: (l: Listener) => listeners.delete(l) } as unknown as StockHub;
    const prices: [string, number, DayQuote | undefined][] = [];
    const source = new HubPrices(hub, (symbol, price, quote) => prices.push([symbol, price, quote]));
    source.setSymbols(['NASDAQ:NVDA', 'NYSE:GE']);
    expect(listeners.size).toBe(1);
    const quotes: WireQuote[] = [
      { s: 'NVDA', p: 180, pc: 196, t: 1_700_000_000_000 },
      { s: 'MSFT', p: 400, pc: 390 },
    ];
    for (const l of listeners) {
      l.send('quotes', quotes);
    }
    expect(prices).toEqual([['NASDAQ:NVDA', 180, { price: 180, change: -16, time: 1_700_000_000_000 }]]);
    source.close();
    expect(listeners.size).toBe(0);
  });
});
