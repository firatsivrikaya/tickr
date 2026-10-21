import type { Candle } from '../data/types.ts';

export interface SwingPoint {
  index: number;
  price: number;
  high: boolean;
  // Volume traded from the first bar through this one.
  volume: number;
}

// TradingView's Zig Zag, after its open-source ZigZag library (MPL 2.0, tradingview.com/script/bzIRuGXC-ZigZag): a bar
// is a swing high (low) once it's the highest high (lowest low) of `depth / 2` bars on each side. A swing the other way
// joins the zig zag when it's at least the deviation (a percentage) past the last point; one the same way that goes
// further moves the last point instead.
export class ZigZag {
  readonly pivots: SwingPoint[] = [];
  private readonly span: number;
  private readonly highs: Float64Array;
  private readonly lows: Float64Array;
  private readonly volumes: Float64Array;
  private count = 0;
  // The furthest price since the last point, in the direction of the next one.
  private extreme: SwingPoint | null = null;
  private readonly deviation: number;
  // The last points as a forming bar leaves them, and the extreme it reaches, as of the last step.
  private preview: SwingPoint[] | null = null;
  tip: SwingPoint | null = null;

  constructor(depth: number, deviation: number) {
    this.span = Math.max(2, Math.floor(depth / 2));
    this.highs = new Float64Array(2 * this.span + 1);
    this.lows = new Float64Array(2 * this.span + 1);
    this.volumes = new Float64Array(2 * this.span + 1);
    this.deviation = deviation;
  }

  // `deviation` overrides the constructor's for this bar, as Auto Fib Retracement sizes it from the ATR.
  step(c: Candle, commit: boolean, deviation = this.deviation) {
    const i = this.count;
    const size = this.highs.length;
    const at = (values: Float64Array, current: number) => (k: number) => (k === 0 ? current : values[(i - k) % size]);
    const high = at(this.highs, c.high);
    const low = at(this.lows, c.low);
    const volume = at(this.volumes, (i > 0 ? this.volumes[(i - 1) % size] : 0) + c.volume);
    const tail = this.pivots.slice(-1);
    const hi = this.swing(high, volume, true, i);
    if (hi) {
      this.join(tail, hi, deviation);
    }
    const lo = this.swing(low, volume, false, i);
    if (lo) {
      this.join(tail, lo, deviation);
    }
    const last = tail[tail.length - 1];
    const changed = !!last && last !== this.pivots[this.pivots.length - 1];
    let extreme = changed ? null : this.extreme;
    if (last) {
      const from = changed ? last.index + 1 : i;
      for (let j = from; j <= i; j++) {
        const price = last.high ? low(i - j) : high(i - j);
        if (!extreme || (last.high ? price < extreme.price : price > extreme.price)) {
          extreme = { index: j, price, high: !last.high, volume: volume(i - j) };
        }
      }
    }
    this.tip = extreme && last && Math.abs(move(last.price, extreme.price)) >= deviation ? extreme : null;
    if (commit) {
      this.highs[i % size] = c.high;
      this.lows[i % size] = c.low;
      this.volumes[i % size] = volume(0);
      this.count++;
      if (tail.length) {
        this.pivots.splice(this.pivots.length ? this.pivots.length - 1 : 0, this.pivots.length ? 1 : 0, ...tail);
      }
      this.extreme = extreme;
      this.preview = null;
    } else {
      this.preview = tail;
    }
  }

  private swing(value: (k: number) => number, volume: (k: number) => number, isHigh: boolean, i: number): SwingPoint | null {
    const n = this.span;
    if (2 * n > i) {
      return null;
    }
    const price = value(n);
    for (let k = 0; k < n; k++) {
      if (isHigh ? value(k) > price : value(k) < price) {
        return null;
      }
    }
    for (let k = n + 1; k <= 2 * n; k++) {
      if (isHigh ? value(k) >= price : value(k) <= price) {
        return null;
      }
    }
    return { index: i - n, price, high: isHigh, volume: volume(n) };
  }

  // Adds the swing to the last points, or moves the last one to it.
  private join(tail: SwingPoint[], point: SwingPoint, deviation: number) {
    const last = tail[tail.length - 1];
    if (!last) {
      tail.push(point);
    } else if (last.high === point.high) {
      if (point.high ? point.price > last.price : point.price < last.price) {
        tail[tail.length - 1] = point;
      }
    } else if (point.high ? move(last.price, point.price) >= deviation : move(last.price, point.price) <= -deviation) {
      tail.push(point);
    }
  }

  // The zig zag's points, with what a forming bar changes.
  points(): SwingPoint[] {
    if (!this.preview) {
      return this.pivots;
    }
    return [...this.pivots.slice(0, Math.max(0, this.pivots.length - 1)), ...this.preview];
  }
}

const move = (from: number, to: number) => (100 * (to - from)) / Math.abs(from);
