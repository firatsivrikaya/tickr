import { describe, expect, it, vi } from 'vitest';
import type { Ticker } from '../src/data/types.ts';
import { FeedPrices } from './prices.ts';

describe('FeedPrices', () => {
  it("streams a feed's tickers as prices, resubscribing only when the symbols change", () => {
    const ticks: ((t: Ticker) => void)[] = [];
    const stop = vi.fn();
    const subscribeTickers = vi.fn((_symbols: string[], onTick: (t: Ticker) => void) => {
      ticks.push(onTick);
      return stop;
    });
    const prices: [string, number][] = [];
    const source = new FeedPrices({ subscribeTickers }, (symbol, price) => prices.push([symbol, price]));
    source.setSymbols(['BINANCE:ETHUSDT', 'BINANCE:BTCUSDT', 'BINANCE:ETHUSDT']);
    source.setSymbols(['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT']);
    expect(subscribeTickers).toHaveBeenCalledTimes(1);
    expect(subscribeTickers).toHaveBeenCalledWith(['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT'], expect.any(Function));
    ticks[0]({ symbol: 'BINANCE:BTCUSDT', price: 80_000, change: 0, changePct: 0 });
    expect(prices).toEqual([['BINANCE:BTCUSDT', 80_000]]);
    source.setSymbols([]);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(subscribeTickers).toHaveBeenCalledTimes(1);
  });
});
