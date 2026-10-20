import type { Candle } from '../data/types.ts';

export interface SwingPoint {
  index: number;
  price: number;
  high: boolean;
}

interface State {
  // 1 while rising toward a high, -1 while falling toward a low, 0 before the first swing of `deviation`.
  dir: 1 | -1 | 0;
  high: number;
  highAt: number;
  low: number;
  lowAt: number;
}

// Turning points that are each at least `deviation` (0.05 for 5%) away from the one before, judged on highs and
// lows: the latest high or low becomes a pivot once price has moved that far back from it.
export class ZigZag {
  readonly pivots: SwingPoint[] = [];
  private state: State = { dir: 0, high: -Infinity, highAt: -1, low: Infinity, lowAt: -1 };
  private count = 0;
  private readonly deviation: number;
  // The pivot a forming bar would confirm, and the extreme the current swing has reached, both as of the last step.
  pending: SwingPoint | null = null;
  tip: SwingPoint | null = null;

  constructor(deviation: number) {
    this.deviation = deviation;
  }

  step(c: Candle, commit: boolean) {
    const s = commit ? this.state : { ...this.state };
    const i = this.count;
    let confirmed: SwingPoint | null = null;
    if (s.dir >= 0 && c.high > s.high) {
      [s.high, s.highAt] = [c.high, i];
    }
    if (s.dir <= 0 && c.low < s.low) {
      [s.low, s.lowAt] = [c.low, i];
    }
    if (s.dir === 0) {
      if (s.lowAt < s.highAt && s.high >= s.low * (1 + this.deviation)) {
        confirmed = { index: s.lowAt, price: s.low, high: false };
        s.dir = 1;
      } else if (s.highAt < s.lowAt && s.low <= s.high * (1 - this.deviation)) {
        confirmed = { index: s.highAt, price: s.high, high: true };
        s.dir = -1;
      }
    } else if (s.dir === 1 && s.highAt !== i && c.low <= s.high * (1 - this.deviation)) {
      confirmed = { index: s.highAt, price: s.high, high: true };
      [s.dir, s.low, s.lowAt] = [-1, c.low, i];
    } else if (s.dir === -1 && s.lowAt !== i && c.high >= s.low * (1 + this.deviation)) {
      confirmed = { index: s.lowAt, price: s.low, high: false };
      [s.dir, s.high, s.highAt] = [1, c.high, i];
    }
    if (commit) {
      if (confirmed) {
        this.pivots.push(confirmed);
      }
      this.count++;
    }
    this.pending = commit ? null : confirmed;
    this.tip = s.dir === 1 ? { index: s.highAt, price: s.high, high: true } : s.dir === -1 ? { index: s.lowAt, price: s.low, high: false } : null;
  }

  // Confirmed pivots, with the one a forming bar confirms.
  points(): SwingPoint[] {
    return this.pending ? [...this.pivots, this.pending] : this.pivots;
  }
}
