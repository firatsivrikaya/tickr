import { describe, expect, it } from 'vitest';
import {
  buyingPower,
  cancelOrder,
  closeOrderFor,
  equity,
  modifyOrder,
  sanitizeAccount,
  newAccount,
  onPrice,
  PaperError,
  placeOrder,
  positionOf,
  validateOrder,
  type OrderInput,
} from './paper.ts';

const S = 'BINANCE:BTCUSDT';
let n = 0;
const id = () => `id${++n}`;
const at = (price: number) => (s: string) => (s === S ? price : undefined);
const order = (o: Partial<OrderInput>): OrderInput => validateOrder({ symbol: S, side: 'buy', type: 'market', qty: 1, ...o });

describe('paper trading', () => {
  it('fills a market order on the next price and values the position', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ qty: 2 }), id(), 0, at(100));
    expect(onPrice(a, S, 101, 1, id)).toHaveLength(1);
    expect(positionOf(a, S)).toEqual({ symbol: S, qty: 2, avgPrice: 101 });
    expect(a.cash).toBe(10_000 - 202);
    expect(equity(a, at(110))).toBe(10_000 + 18);
    expect(a.orders).toEqual([]);
  });

  it('fills limits at their price or better and stops once touched', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ type: 'limit', price: 95 }), id(), 0, at(100));
    placeOrder(a, order({ type: 'stop', price: 105, side: 'buy' }), id(), 0, at(100));
    expect(onPrice(a, S, 96, 1, id)).toEqual([]);
    expect(onPrice(a, S, 94, 2, id)[0].price).toBe(94);
    expect(onPrice(a, S, 106, 3, id)[0].price).toBe(106);
    expect(positionOf(a, S)).toEqual({ symbol: S, qty: 2, avgPrice: 100 });
  });

  it('realises profit when a position shrinks, and flips through zero at the new price', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ qty: 2 }), id(), 0, at(100));
    onPrice(a, S, 100, 1, id);
    placeOrder(a, order({ side: 'sell', qty: 3 }), id(), 2, at(110));
    const [fill] = onPrice(a, S, 110, 3, id);
    expect(fill.realized).toBe(20);
    expect(positionOf(a, S)).toEqual({ symbol: S, qty: -1, avgPrice: 110 });
    expect(equity(a, at(110))).toBe(10_020);
  });

  it('places a bracket after the entry fills, and one exit cancels the other', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ qty: 1, takeProfit: 120, stopLoss: 90 }), id(), 0, at(100));
    onPrice(a, S, 100, 1, id);
    expect(a.orders.map((o) => [o.type, o.side, o.price, o.reduceOnly])).toEqual([
      ['limit', 'sell', 120, true],
      ['stop', 'sell', 90, true],
    ]);
    const [fill] = onPrice(a, S, 89, 2, id);
    expect(fill.realized).toBe(-11);
    expect(a.orders).toEqual([]);
    expect(a.positions).toEqual([]);
  });

  it('drops exits when the position is closed another way', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ qty: 1, stopLoss: 90 }), id(), 0, at(100));
    onPrice(a, S, 100, 1, id);
    placeOrder(a, closeOrderFor(a, S), id(), 2, at(105));
    onPrice(a, S, 105, 3, id);
    expect(a.positions).toEqual([]);
    expect(a.orders).toEqual([]);
  });

  it('moves a resting order, keeping its bracket on the right sides', () => {
    const a = newAccount(10_000, 0);
    const o = placeOrder(a, order({ type: 'limit', price: 95, takeProfit: 110, stopLoss: 90 }), id(), 0, at(100));
    modifyOrder(a, o.id, 97);
    expect(a.orders[0].price).toBe(97);
    expect(() => modifyOrder(a, o.id, 89)).toThrow('stop-loss must be below');
    expect(() => modifyOrder(a, 'gone', 1)).toThrow('no longer open');
  });

  it('rebuilds an account from a backup, dropping what doesn’t check out', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ type: 'limit', price: 95 }), id(), 0, at(100));
    const raw = JSON.parse(JSON.stringify(a));
    raw.positions.push({ symbol: S, qty: 2, avgPrice: 100 }, { symbol: 'bad', qty: 1, avgPrice: 1 });
    raw.orders.push({ id: 'x', symbol: S, side: 'up', type: 'market', qty: 1 });
    const clean = sanitizeAccount(raw)!;
    expect(clean.positions).toEqual([{ symbol: S, qty: 2, avgPrice: 100 }]);
    expect(clean.orders.map((o) => o.price)).toEqual([95]);
    expect(sanitizeAccount({ version: 2 })).toBeNull();
  });

  it('refuses orders it cannot honour', () => {
    const a = newAccount(1_000, 0);
    expect(() => placeOrder(a, order({ qty: 11 }), id(), 0, at(100))).toThrow('buying power');
    expect(() => placeOrder(a, order({ takeProfit: 90 }), id(), 0, at(100))).toThrow('take-profit must be above');
    expect(() => placeOrder(a, order({ side: 'sell', reduceOnly: true }), id(), 0, at(100))).toThrow('no position');
    expect(() => placeOrder(a, order({}), id(), 0, () => undefined)).toThrow('No price');
    expect(() => validateOrder({ symbol: S, side: 'buy', type: 'limit', qty: 1 })).toThrow(PaperError);
    expect(() => cancelOrder(a, 'nope')).toThrow('no longer open');
    expect(buyingPower(a, at(100))).toBe(1_000);
  });
});
