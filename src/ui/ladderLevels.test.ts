import { describe, expect, it } from 'vitest';
import type { OrderBook } from '../data/types';
import { askLevel, bidLevel, fillRows, midOf, priceAt, startingStep, stepsFor, tickOf } from './ladderLevels';

const book = (bids: [number, number][], asks: [number, number][], low = -Infinity, high = Infinity): OrderBook => ({
  bids: new Map(bids),
  asks: new Map(asks),
  time: 0,
  low,
  high,
});
const rows = (n: number) => ({ bids: new Float64Array(n), asks: new Float64Array(n) });

describe('the depth ladder', () => {
  it("finds the exchange's price step from the prices in the book", () => {
    expect(tickOf(book([[45376.8, 1], [45376.75, 1]], [[45377.1, 1]]))).toBe(0.05);
    expect(tickOf(book([[0.00001234, 1]], [[0.00001235, 1]]))).toBe(0.00000001);
  });

  it('offers steps from the tick up and starts on one whose rows span a readable range', () => {
    const steps = stepsFor(0.01, 45000);
    expect(steps.slice(0, 5)).toEqual([0.01, 0.02, 0.05, 0.1, 0.2]);
    expect(steps.at(-1)).toBe(200);
    expect(startingStep(steps, 45000)).toBe(5);
    expect(startingStep(stepsFor(0.01, 56), 56)).toBe(0.01);
  });

  it('puts a bid on the row at or below it and an ask on the row at or above it', () => {
    const r = rows(4);
    fillRows(r, book([[100.4, 1], [100, 2], [99.9, 4]], [[100.6, 8], [101, 16], [101.1, 32]]), 1, 102);
    expect([...r.bids]).toEqual([0, 0, 3, 4]);
    expect([...r.asks]).toEqual([32, 24, 0, 0]);
  });

  it('keeps prices on their own row despite float dust', () => {
    for (let i = 1; i < 2000; i++) {
      const price = Number((i * 0.07).toFixed(2));
      expect(priceAt(bidLevel(price, 0.01), 0.01)).toBe(price);
      expect(priceAt(askLevel(price, 0.01), 0.01)).toBe(price);
    }
  });

  it('marks sizes past the end of the snapshot as unknown', () => {
    const r = rows(5);
    fillRows(r, book([[99, 1]], [[101, 1]], 98.5, 101.5), 1, 102);
    expect([...r.asks]).toEqual([NaN, 1, 0, 0, 0]);
    expect([...r.bids]).toEqual([0, 0, 0, 1, NaN]);
  });

  it('has no middle price while a side is empty', () => {
    expect(midOf(book([[99, 1]], [[101, 1]]))).toBe(100);
    expect(midOf(book([[99, 1]], []))).toBeUndefined();
  });
});
