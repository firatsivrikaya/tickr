import { describe, expect, it } from 'vitest';
import { buy, removeHolding, sell, setHolding, valuate, type Holding } from './portfolio';

const aapl: Holding = { symbol: 'NASDAQ:AAPL', qty: 10, cost: 150 };
const btc: Holding = { symbol: 'BINANCE:BTCUSDT', qty: 0.5, cost: 60_000 };

describe('portfolio', () => {
  it('keeps one holding per symbol', () => {
    const list = setHolding(setHolding([], aapl), btc);
    expect(setHolding(list, { ...aapl, qty: 12 })).toEqual([{ ...aapl, qty: 12 }, btc]);
    expect(removeHolding(list, aapl.symbol)).toEqual([btc]);
  });

  it('averages purchases into the cost and sells at the same average', () => {
    const bought = buy(buy([], aapl.symbol, 10, 150), aapl.symbol, 30, 190);
    expect(bought).toEqual([{ symbol: aapl.symbol, qty: 40, cost: 180 }]);
    expect(sell(bought, aapl.symbol, 15)).toEqual([{ symbol: aapl.symbol, qty: 25, cost: 180 }]);
    expect(sell(bought, aapl.symbol, 40)).toEqual([]);
    expect(sell([{ ...btc, qty: 0.3 }], btc.symbol, 0.1)).toEqual([{ ...btc, qty: 0.2 }]);
    expect(sell(bought, btc.symbol, 1)).toBe(bought);
  });

  it('values holdings at their latest prices', () => {
    const quotes: Record<string, { price: number; change: number }> = {
      'NASDAQ:AAPL': { price: 200, change: 2 },
      'BINANCE:BTCUSDT': { price: 80_000, change: -1_000 },
    };
    const v = valuate([aapl, btc], (s) => quotes[s]);
    expect(v.value).toBe(2_000 + 40_000);
    expect(v.cost).toBe(1_500 + 30_000);
    expect(v.gain).toBe(10_500);
    expect(v.gainPct).toBeCloseTo((42_000 / 31_500 - 1) * 100);
    expect(v.today).toBe(20 - 500);
    expect(v.rows.map((r) => r.symbol)).toEqual(['BINANCE:BTCUSDT', 'NASDAQ:AAPL']);
    const apple = v.rows[1];
    expect(apple.gain).toBe(500);
    expect(apple.gainPct).toBeCloseTo(33.333, 3);
    expect(apple.share).toBeCloseTo((2_000 / 42_000) * 100);
  });

  it('counts a holding without a price yet at cost', () => {
    const v = valuate([aapl], () => undefined);
    expect(v.value).toBe(1_500);
    expect(v.gain).toBe(0);
    expect(v.today).toBe(0);
  });
});
