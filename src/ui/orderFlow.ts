import type { LiveTrade, OrderBook } from '../data/types';

// Prices are step multiples only up to float error: 100.03 / 0.01 is 10002.999999999998.
const SNAP = 1e-6;
const clean = (v: number) => Number(v.toPrecision(6));

export const stepOf = (tick: number, multiple: number) => clean(tick * multiple);

// The book's own price step: the smallest gap between the `depth` levels nearest the spread on either side, or 0
// while a side holds too few to tell.
export function bookTick(book: OrderBook, depth = 20) {
  const bids = [...book.bids.keys()].sort((a, b) => b - a).slice(0, depth);
  const asks = [...book.asks.keys()].sort((a, b) => a - b).slice(0, depth);
  let gap = Infinity;
  for (const side of [bids, asks]) {
    for (let i = 1; i < side.length; i++) {
      gap = Math.min(gap, Math.abs(side[i] - side[i - 1]));
    }
  }
  return Number.isFinite(gap) ? clean(gap) : 0;
}

export interface LadderSide {
  // Nearest the spread first; only the first `rows` are filled.
  price: Float64Array;
  size: Float64Array;
  rows: number;
  best: number;
  // How far each row is from the spread, in steps.
  rank: Float64Array;
}

export interface Ladder {
  bids: LadderSide;
  asks: LadderSide;
  spread: number;
  largest: number;
}

const newSide = (rows: number): LadderSide => ({
  price: new Float64Array(rows),
  size: new Float64Array(rows),
  rank: new Float64Array(rows),
  rows: 0,
  best: NaN,
});

export const newLadder = (rows: number): Ladder => ({ bids: newSide(rows), asks: newSide(rows), spread: NaN, largest: 0 });

// Runs over every level of the book on each hand-out, so it keeps the rows wanted in place and allocates nothing: a
// level farther out than the last row kept costs one comparison.
function fillSide(side: LadderSide, levels: Map<number, number>, step: number, bid: boolean) {
  const { rank, size, price } = side;
  const capacity = rank.length;
  let rows = 0;
  let best = NaN;
  for (const [p, quantity] of levels) {
    if (!(bid ? p <= best : p >= best)) {
      best = p;
    }
    const r = bid ? -Math.floor(p / step + SNAP) : Math.ceil(p / step - SNAP);
    let at = rows;
    while (at > 0 && rank[at - 1] > r) {
      at--;
    }
    if (at > 0 && rank[at - 1] === r) {
      size[at - 1] += quantity;
      continue;
    }
    if (at === capacity) {
      continue;
    }
    if (rows < capacity) {
      rows++;
    }
    for (let i = rows - 1; i > at; i--) {
      rank[i] = rank[i - 1];
      size[i] = size[i - 1];
    }
    rank[at] = r;
    size[at] = quantity;
  }
  // A step such as 0.01 has no exact double, so 5849007 * 0.01 is a hair off 58490.07; dividing by 100 is not.
  const perUnit = Math.round(1 / step);
  const whole = step < 1 && Math.abs(perUnit * step - 1) < SNAP;
  for (let i = 0; i < rows; i++) {
    const steps = bid ? -rank[i] : rank[i];
    price[i] = whole ? steps / perUnit : steps * step;
  }
  side.rows = rows;
  side.best = best;
}

// Groups the book into price steps (bids down to the step, asks up) and keeps the rows nearest the spread that hold
// any size.
export function fillLadder(ladder: Ladder, book: OrderBook, step: number) {
  fillSide(ladder.bids, book.bids, step, true);
  fillSide(ladder.asks, book.asks, step, false);
  ladder.spread = ladder.asks.best - ladder.bids.best;
  let largest = 0;
  for (const side of [ladder.bids, ladder.asks]) {
    for (let i = 0; i < side.rows; i++) {
      largest = Math.max(largest, side.size[i]);
    }
  }
  ladder.largest = largest;
}

export const TAPE_MINIMUMS = [0, 1000, 10_000, 100_000];
const LARGE_WHEN_UNFILTERED = 100_000;

// A trade worth marking: ten times the smallest shown, or $100k when everything is.
export const isLarge = (value: number, minimum: number) => value >= (minimum > 0 ? minimum * 10 : LARGE_WHEN_UNFILTERED);

// The latest trades worth at least `minimum` dollars, in a ring: a trade past the capacity overwrites the oldest.
export class Tape {
  readonly time: Float64Array;
  readonly price: Float64Array;
  readonly quantity: Float64Array;
  readonly buy: Uint8Array;
  size = 0;
  private next = 0;
  private floor = 0;

  constructor(readonly capacity: number, minimum = 0) {
    this.time = new Float64Array(capacity);
    this.price = new Float64Array(capacity);
    this.quantity = new Float64Array(capacity);
    this.buy = new Uint8Array(capacity);
    this.floor = minimum;
  }

  get minimum() {
    return this.floor;
  }

  // The slot the trade was written to, or -1 for one too small to keep.
  push(trade: LiveTrade) {
    if (trade.price * trade.quantity < this.floor) {
      return -1;
    }
    const slot = this.next;
    this.time[slot] = trade.time;
    this.price[slot] = trade.price;
    this.quantity[slot] = trade.quantity;
    this.buy[slot] = trade.buy ? 1 : 0;
    this.next = (slot + 1) % this.capacity;
    if (this.size < this.capacity) {
      this.size++;
    }
    return slot;
  }

  // Where the i-th newest trade is held, 0 being the latest.
  slot(i: number) {
    return (this.next - 1 - i + 2 * this.capacity) % this.capacity;
  }

  // Trades already kept that fall under a raised minimum are dropped, and every slot may change.
  setMinimum(minimum: number) {
    const kept: LiveTrade[] = [];
    for (let i = this.size - 1; i >= 0; i--) {
      const s = this.slot(i);
      kept.push({ time: this.time[s], price: this.price[s], quantity: this.quantity[s], buy: this.buy[s] === 1 });
    }
    this.floor = minimum;
    this.clear();
    kept.forEach((t) => this.push(t));
  }

  clear() {
    this.size = 0;
    this.next = 0;
  }
}
