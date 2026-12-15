import type { OrderBook } from '../data/types';

// Binance prices have at most 8 decimals.
const UNITS = 1e8;
const EPS = 1e-6;
const READABLE_STEPS = 20_000;

export interface LadderRows {
  bids: Float64Array;
  asks: Float64Array;
}

// The exchange's price step is the largest number every price in the book is a multiple of.
export function tickOf(book: OrderBook) {
  let tick = 0;
  for (const side of [book.bids, book.asks]) {
    for (const price of side.keys()) {
      let rest = Math.round(price * UNITS);
      while (rest) {
        [tick, rest] = [rest, tick % rest];
      }
    }
  }
  return tick / UNITS;
}

const clean = (v: number) => Number(v.toPrecision(12));

export function stepsFor(tick: number, price: number) {
  const steps: number[] = [];
  for (let scale = 1; steps.length < 40; scale *= 10) {
    for (const n of [1, 2, 5]) {
      const step = clean(tick * n * scale);
      if (steps.length && step > price / 100) {
        return steps;
      }
      steps.push(step);
    }
  }
  return steps;
}

export const startingStep = (steps: number[], price: number) => steps.find((s) => s >= price / READABLE_STEPS) ?? steps[steps.length - 1];

export const bidLevel = (price: number, step: number) => Math.floor(price / step + EPS);
export const askLevel = (price: number, step: number) => Math.ceil(price / step - EPS);
export const priceAt = (level: number, step: number) => clean(level * step);

// Row i is level `top - i`. A size the snapshot didn't reach is NaN rather than a misleading 0.
export function fillRows(rows: LadderRows, book: OrderBook, step: number, top: number) {
  const n = rows.bids.length;
  for (let i = 0; i < n; i++) {
    const price = (top - i) * step;
    rows.bids[i] = price < book.low - step * EPS ? NaN : 0;
    rows.asks[i] = price > book.high + step * EPS ? NaN : 0;
  }
  for (const [price, qty] of book.bids) {
    const i = top - bidLevel(price, step);
    if (i >= 0 && i < n) {
      rows.bids[i] += qty;
    }
  }
  for (const [price, qty] of book.asks) {
    const i = top - askLevel(price, step);
    if (i >= 0 && i < n) {
      rows.asks[i] += qty;
    }
  }
}

export function midOf(book: OrderBook) {
  let bid = -Infinity;
  let ask = Infinity;
  for (const p of book.bids.keys()) {
    bid = Math.max(bid, p);
  }
  for (const p of book.asks.keys()) {
    ask = Math.min(ask, p);
  }
  const mid = (bid + ask) / 2;
  return Number.isFinite(mid) ? mid : undefined;
}
