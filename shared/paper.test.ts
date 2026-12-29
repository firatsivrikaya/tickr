import { describe, expect, it } from 'vitest';
import {
  buyingPower,
  cancelOrder,
  closeOrderFor,
  equity,
  exitsOf,
  modifyOrder,
  sanitizeAccount,
  newAccount,
  onPrice,
  PaperError,
  placeOrder,
  positionOf,
  reverseOrderFor,
  setExits,
  validateOrder,
  type OrderInput,
  type PaperAccount,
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
    expect(onPrice(a, S, 101, 1, id).fills).toHaveLength(1);
    expect(positionOf(a, S)).toEqual({ symbol: S, qty: 2, avgPrice: 101 });
    expect(a.cash).toBe(10_000 - 202);
    expect(equity(a, at(110))).toBe(10_000 + 18);
    expect(a.orders).toEqual([]);
  });

  it('fills limits at their price or better and stops once touched', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ type: 'limit', price: 95 }), id(), 0, at(100));
    placeOrder(a, order({ type: 'stop', price: 105, side: 'buy' }), id(), 0, at(100));
    expect(onPrice(a, S, 96, 1, id).fills).toEqual([]);
    expect(onPrice(a, S, 94, 2, id).fills[0].price).toBe(94);
    expect(onPrice(a, S, 106, 3, id).fills[0].price).toBe(106);
    expect(positionOf(a, S)).toEqual({ symbol: S, qty: 2, avgPrice: 100 });
  });

  it('realises profit when a position shrinks, and flips through zero at the new price', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ qty: 2 }), id(), 0, at(100));
    onPrice(a, S, 100, 1, id).fills;
    placeOrder(a, order({ side: 'sell', qty: 3 }), id(), 2, at(110));
    const [fill] = onPrice(a, S, 110, 3, id).fills;
    expect(fill.realized).toBe(20);
    expect(positionOf(a, S)).toEqual({ symbol: S, qty: -1, avgPrice: 110 });
    expect(equity(a, at(110))).toBe(10_020);
  });

  it('places a bracket after the entry fills, and one exit cancels the other', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ qty: 1, takeProfit: 120, stopLoss: 90 }), id(), 0, at(100));
    onPrice(a, S, 100, 1, id).fills;
    expect(a.orders.map((o) => [o.type, o.side, o.price, o.reduceOnly])).toEqual([
      ['limit', 'sell', 120, true],
      ['stop', 'sell', 90, true],
    ]);
    const [fill] = onPrice(a, S, 89, 2, id).fills;
    expect(fill.realized).toBe(-11);
    expect(a.orders).toEqual([]);
    expect(a.positions).toEqual([]);
  });

  it('drops exits when the position is closed another way', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ qty: 1, stopLoss: 90 }), id(), 0, at(100));
    onPrice(a, S, 100, 1, id).fills;
    placeOrder(a, closeOrderFor(a, S), id(), 2, at(105));
    onPrice(a, S, 105, 3, id).fills;
    expect(a.positions).toEqual([]);
    expect(a.orders).toEqual([]);
  });

  it('trails a sell stop up behind the price and fills when the price falls back by the distance', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ qty: 1 }), id(), 0, at(100));
    onPrice(a, S, 100, 1, id);
    const stop = placeOrder(a, order({ side: 'sell', type: 'trailing', trail: 5, reduceOnly: true }), id(), 2, at(100));
    expect(stop.price).toBe(95);
    expect(onPrice(a, S, 104, 3, id)).toEqual({ fills: [], moved: true });
    expect(a.orders[0].price).toBe(99);
    onPrice(a, S, 110, 4, id);
    expect(onPrice(a, S, 107, 5, id)).toEqual({ fills: [], moved: false });
    expect(a.orders[0].price).toBe(105);
    const [fill] = onPrice(a, S, 104.5, 6, id).fills;
    expect(fill).toMatchObject({ side: 'sell', price: 104.5, realized: 4.5 });
    expect(a.positions).toEqual([]);
  });

  it('trails a buy stop down behind the price', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ type: 'trailing', trail: 5 }), id(), 0, at(100));
    expect(a.orders[0].price).toBe(105);
    onPrice(a, S, 96, 1, id);
    expect(a.orders[0].price).toBe(101);
    expect(onPrice(a, S, 101.5, 2, id).fills[0].price).toBe(101.5);
    expect(positionOf(a, S)).toEqual({ symbol: S, qty: 1, avgPrice: 101.5 });
  });

  it('asks a trailing stop for its distance, and leaves its level to the market', () => {
    const a = newAccount(10_000, 0);
    expect(() => order({ type: 'trailing' })).toThrow('distance');
    expect(() => order({ type: 'trailing', trail: -1 })).toThrow('distance');
    expect(() => placeOrder(a, order({ side: 'sell', type: 'trailing', trail: 100 }), id(), 0, at(100))).toThrow('less than the price');
    const o = placeOrder(a, order({ type: 'trailing', trail: 5 }), id(), 0, at(100));
    expect(() => modifyOrder(a, o.id, 103, at(100))).toThrow('moves by itself');
    expect(sanitizeAccount(structuredClone(a))!.orders[0]).toMatchObject({ type: 'trailing', trail: 5, price: 105 });
  });

  it('moves a resting order, keeping its bracket on the right sides', () => {
    const a = newAccount(10_000, 0);
    const o = placeOrder(a, order({ type: 'limit', price: 95, takeProfit: 110, stopLoss: 90 }), id(), 0, at(100));
    modifyOrder(a, o.id, 97, at(100));
    expect(a.orders[0].price).toBe(97);
    expect(() => modifyOrder(a, o.id, 89, at(100))).toThrow('stop-loss must be below');
    expect(() => modifyOrder(a, 'gone', 1, at(100))).toThrow('no longer open');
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

  it('books a short’s gain when the price falls and its loss when it rises', () => {
    const a = newAccount(10_000, 0);
    placeOrder(a, order({ side: 'sell', qty: 2 }), id(), 0, at(100));
    onPrice(a, S, 100, 1, id);
    placeOrder(a, order({ side: 'buy', qty: 1 }), id(), 2, at(90));
    expect(onPrice(a, S, 90, 3, id).fills[0]).toMatchObject({ realized: 10 });
    placeOrder(a, order({ side: 'buy', qty: 1 }), id(), 4, at(110));
    expect(onPrice(a, S, 110, 5, id).fills[0]).toMatchObject({ realized: -10 });
  });

  it('fills a limit sell at the better market price when it opens past the limit', () => {
    const a = newAccount(10_000, 0);
    a.positions.push({ symbol: S, qty: 1, avgPrice: 90 });
    placeOrder(a, order({ side: 'sell', type: 'limit', qty: 1, price: 100 }), id(), 0, at(95));
    expect(onPrice(a, S, 105, 1, id).fills[0]).toMatchObject({ price: 105 });
  });

  describe('managing a position', () => {
    const held = (qty: number) => {
      const acct = newAccount(1000);
      placeOrder(acct, order({ side: qty > 0 ? 'buy' : 'sell', qty: Math.abs(qty) }), id(), 0, at(100));
      onPrice(acct, S, 100, 0, id);
      return acct;
    };
    const fill = (acct: PaperAccount, input: OrderInput, price: number) => {
      placeOrder(acct, input, id(), 0, at(price));
      onPrice(acct, S, price, 0, id);
    };

    it('closes a part, and its exits shrink with it', () => {
      const acct = held(4);
      setExits(acct, S, { takeProfit: 120, stopLoss: 90 }, 100, 0, id);
      fill(acct, closeOrderFor(acct, S, 0.25), 110);
      expect(positionOf(acct, S)).toMatchObject({ qty: 3, avgPrice: 100 });
      expect(acct.fills[0].realized).toBe(10);
      expect(acct.orders.map((o) => o.qty)).toEqual([3, 3]);
      expect(() => closeOrderFor(acct, S, 1.5)).toThrow(PaperError);
      expect(() => closeOrderFor(acct, S, 0)).toThrow(PaperError);
    });

    it('reverses with all the cash in use, and the old exits go', () => {
      const acct = held(10);
      setExits(acct, S, { stopLoss: 90 }, 100, 0, id);
      fill(acct, reverseOrderFor(acct, S), 105);
      expect(positionOf(acct, S)).toMatchObject({ qty: -10, avgPrice: 105 });
      expect(acct.fills[0].realized).toBe(50);
      expect(acct.orders).toEqual([]);
    });

    it('puts exits on a position, replaces them and takes them off', () => {
      const acct = held(-2);
      setExits(acct, S, { takeProfit: 80, stopLoss: 110 }, 100, 0, id);
      expect(exitsOf(acct, S)).toEqual({ takeProfit: 80, stopLoss: 110 });
      setExits(acct, S, { takeProfit: 85, stopLoss: 105 }, 100, 0, id);
      expect(acct.orders).toHaveLength(2);
      expect(() => setExits(acct, S, { takeProfit: 101 }, 100, 0, id)).toThrow('The take-profit must be below the price now.');
      expect(() => setExits(acct, S, { stopLoss: 99 }, 100, 0, id)).toThrow('The stop-loss must be above the price now.');
      expect(exitsOf(acct, S)).toEqual({ takeProfit: 85, stopLoss: 105 });
      onPrice(acct, S, 84, 0, id);
      expect([acct.positions, acct.orders]).toEqual([[], []]);
      const other = held(1);
      setExits(other, S, { stopLoss: 90 }, 100, 0, id);
      setExits(other, S, {}, 100, 0, id);
      expect(other.orders).toEqual([]);
    });
  });

  describe('buying power with orders waiting', () => {
    const at = (price: number) => () => price;
    const place = (a: PaperAccount, order: OrderInput, id: string) => placeOrder(a, order, id, 0, at(100));
    const limit = (qty: number, price: number): OrderInput => ({ symbol: 'BINANCE:AAAUSDT', side: 'buy', type: 'limit', qty, price });

    it('holds back what resting orders would spend', () => {
      const a = newAccount(100_000);
      place(a, limit(1000, 90), 'one');
      expect(buyingPower(a, at(100))).toBe(10_000);
      expect(() => place(a, limit(1000, 90), 'two')).toThrow(/buying power/);
      expect(a.orders).toHaveLength(1);
    });

    it('frees it when the order is cancelled', () => {
      const a = newAccount(100_000);
      place(a, limit(1000, 90), 'one');
      cancelOrder(a, 'one');
      expect(buyingPower(a, at(100))).toBe(100_000);
    });

    it('holds back nothing for orders that only close a position', () => {
      const a = newAccount(100_000);
      a.positions.push({ symbol: 'BINANCE:AAAUSDT', qty: 100, avgPrice: 100 });
      a.cash -= 10_000;
      const before = buyingPower(a, at(100));
      place(a, { symbol: 'BINANCE:AAAUSDT', side: 'sell', type: 'limit', qty: 100, price: 110, reduceOnly: true }, 'tp');
      expect(buyingPower(a, at(100))).toBe(before);
    });

    it('refuses moving a resting order to where the account can’t pay for it', () => {
      const a = newAccount(100_000);
      place(a, limit(1000, 90), 'one');
      expect(() => modifyOrder(a, 'one', 150, at(100))).toThrow(/buying power/);
      expect(a.orders[0].price).toBe(90);
      expect(modifyOrder(a, 'one', 95, at(100)).price).toBe(95);
    });
  });
});
