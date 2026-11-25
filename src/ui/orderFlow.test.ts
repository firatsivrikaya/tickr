import { describe, expect, it } from 'vitest';
import type { LiveTrade, OrderBook } from '../data/types';
import { bookTick, fillLadder, isLarge, newLadder, stepOf, Tape, type LadderSide } from './orderFlow';

const book = (): OrderBook => ({
  bids: new Map([
    [99.97, 4],
    [100.03, 1],
    [99.5, 5],
    [100, 3],
    [100.02, 2],
  ]),
  asks: new Map([
    [100.4, 4],
    [100.06, 2],
    [100.05, 1],
    [100.11, 3],
  ]),
  time: 0,
});

const rows = (side: LadderSide) => Array.from({ length: side.rows }, (_, i) => [side.price[i], side.size[i]]);

describe('bookTick', () => {
  it('is the smallest gap between levels near the spread', () => {
    expect(bookTick(book())).toBe(0.01);
  });

  it('looks only as deep as asked', () => {
    const b: OrderBook = { bids: new Map([[100, 1], [99, 1], [98.5, 1]]), asks: new Map([[101, 1], [103, 1]]), time: 0 };
    expect(bookTick(b, 2)).toBe(1);
    expect(bookTick(b, 3)).toBe(0.5);
  });

  it('is 0 while neither side has two levels', () => {
    expect(bookTick({ bids: new Map([[100, 1]]), asks: new Map(), time: 0 })).toBe(0);
  });
});

describe('fillLadder', () => {
  it('keeps the rows nearest the spread on each side, whatever order the book holds them in', () => {
    const ladder = newLadder(3);
    fillLadder(ladder, book(), 0.01);
    expect(rows(ladder.bids)).toEqual([
      [100.03, 1],
      [100.02, 2],
      [100, 3],
    ]);
    expect(rows(ladder.asks)).toEqual([
      [100.05, 1],
      [100.06, 2],
      [100.11, 3],
    ]);
    expect(ladder.bids.best).toBe(100.03);
    expect(ladder.asks.best).toBe(100.05);
    expect(ladder.spread).toBeCloseTo(0.02, 10);
    expect(ladder.largest).toBe(3);
  });

  it('adds up the levels of a wider step, bids down to it and asks up', () => {
    const ladder = newLadder(5);
    fillLadder(ladder, book(), stepOf(0.01, 10));
    expect(rows(ladder.bids)).toEqual([
      [100, 6],
      [99.9, 4],
      [99.5, 5],
    ]);
    expect(rows(ladder.asks)).toEqual([
      [100.1, 3],
      [100.2, 3],
      [100.4, 4],
    ]);
    expect(ladder.bids.best).toBe(100.03);
    expect(ladder.largest).toBe(6);
  });

  it('keeps every digit of a large price at a small step', () => {
    const ladder = newLadder(2);
    const b: OrderBook = { bids: new Map([[58490.07, 1], [58490.06, 2], [58489.99, 3]]), asks: new Map([[58490.08, 4], [58490.13, 5]]), time: 0 };
    fillLadder(ladder, b, 0.01);
    expect(rows(ladder.bids)).toEqual([
      [58490.07, 1],
      [58490.06, 2],
    ]);
    expect(rows(ladder.asks)).toEqual([
      [58490.08, 4],
      [58490.13, 5],
    ]);
    fillLadder(ladder, b, 0.1);
    expect(rows(ladder.bids)).toEqual([
      [58490, 3],
      [58489.9, 3],
    ]);
    expect(rows(ladder.asks)).toEqual([
      [58490.1, 4],
      [58490.2, 5],
    ]);
  });

  it('starts over on each book', () => {
    const ladder = newLadder(3);
    fillLadder(ladder, book(), 0.01);
    fillLadder(ladder, { bids: new Map([[50, 7]]), asks: new Map(), time: 0 }, 1);
    expect(rows(ladder.bids)).toEqual([[50, 7]]);
    expect(rows(ladder.asks)).toEqual([]);
    expect(ladder.spread).toBeNaN();
    expect(ladder.largest).toBe(7);
  });
});

const trade = (time: number, price: number, quantity: number, buy = true): LiveTrade => ({ time, price, quantity, buy });
const shown = (tape: Tape) =>
  Array.from({ length: tape.size }, (_, i) => {
    const s = tape.slot(i);
    return trade(tape.time[s], tape.price[s], tape.quantity[s], tape.buy[s] === 1);
  });

describe('Tape', () => {
  it('holds the latest trades, newest first, dropping the oldest past its capacity', () => {
    const tape = new Tape(3);
    tape.push(trade(1, 10, 1));
    tape.push(trade(2, 11, 1, false));
    expect(shown(tape)).toEqual([trade(2, 11, 1, false), trade(1, 10, 1)]);
    tape.push(trade(3, 12, 1));
    tape.push(trade(4, 13, 1));
    expect(shown(tape)).toEqual([trade(4, 13, 1), trade(3, 12, 1), trade(2, 11, 1, false)]);
  });

  it('leaves out trades worth less than its minimum', () => {
    const tape = new Tape(3, 1000);
    expect(tape.push(trade(1, 100, 9.99))).toBe(-1);
    expect(tape.push(trade(2, 100, 10))).toBe(0);
    expect(shown(tape)).toEqual([trade(2, 100, 10)]);
  });

  it('drops the trades it holds that fall under a raised minimum, and keeps them all when it is lowered', () => {
    const tape = new Tape(3);
    tape.push(trade(1, 100, 1));
    tape.push(trade(2, 100, 50));
    tape.push(trade(3, 100, 2));
    tape.push(trade(4, 100, 20));
    tape.setMinimum(1000);
    expect(shown(tape)).toEqual([trade(4, 100, 20), trade(2, 100, 50)]);
    tape.setMinimum(0);
    tape.push(trade(5, 100, 1));
    expect(shown(tape)).toEqual([trade(5, 100, 1), trade(4, 100, 20), trade(2, 100, 50)]);
  });

  it('forgets everything when cleared', () => {
    const tape = new Tape(2);
    tape.push(trade(1, 10, 1));
    tape.clear();
    expect(tape.size).toBe(0);
  });
});

describe('isLarge', () => {
  it('marks ten times the minimum, or $100k when every trade is shown', () => {
    expect(isLarge(9999, 1000)).toBe(false);
    expect(isLarge(10_000, 1000)).toBe(true);
    expect(isLarge(99_999, 0)).toBe(false);
    expect(isLarge(100_000, 0)).toBe(true);
  });
});
