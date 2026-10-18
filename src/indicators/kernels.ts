import type { Candle } from '../data/types';

export interface Kernel {
  step(x: number, commit: boolean): number;
}

export type Bar = Pick<Candle, 'high' | 'low' | 'close'>;

export class Window {
  private readonly ring: Float64Array;
  private readonly scratch: Float64Array;
  private head = 0;
  count = 0;

  constructor(readonly size: number) {
    this.ring = new Float64Array(size);
    this.scratch = new Float64Array(size);
  }

  push(x: number) {
    if (Number.isNaN(x) && this.count === 0) return;
    this.ring[this.head] = x;
    this.head = (this.head + 1) % this.size;
    if (this.count < this.size) this.count++;
  }

  ago(k: number) {
    return this.ring[(this.head - 1 - k + this.size) % this.size];
  }

  view(x: number): Float64Array | null {
    if ((Number.isNaN(x) && this.count === 0) || this.count + 1 < this.size) return null;
    for (let k = 0; k < this.size - 1; k++) this.scratch[k] = this.ago(this.size - 2 - k);
    this.scratch[this.size - 1] = x;
    return this.scratch;
  }
}

abstract class Windowed implements Kernel {
  protected readonly win: Window;

  constructor(size: number) {
    this.win = new Window(size);
  }

  step(x: number, commit: boolean) {
    const w = this.win.view(x);
    const v = w ? this.reduce(w) : NaN;
    if (commit) this.win.push(x);
    return v;
  }

  protected abstract reduce(w: Float64Array): number;
}

export class Sum implements Kernel {
  private readonly win: Window;
  private total = 0;

  constructor(private readonly period: number) {
    this.win = new Window(period);
  }

  step(x: number, commit: boolean) {
    if (Number.isNaN(x) && this.win.count === 0) return NaN;
    const dropped = this.win.count === this.period ? this.win.ago(this.period - 1) : 0;
    const v = this.win.count + 1 >= this.period ? this.total - dropped + x : NaN;
    if (commit) {
      this.total += x - dropped;
      this.win.push(x);
    }
    return v;
  }
}

export class Sma implements Kernel {
  private readonly sum: Sum;

  constructor(private readonly period: number) {
    this.sum = new Sum(period);
  }

  step(x: number, commit: boolean) {
    return this.sum.step(x, commit) / this.period;
  }
}

class Smooth implements Kernel {
  private count = 0;
  private seed = 0;
  private prev = NaN;

  constructor(
    private readonly period: number,
    private readonly alpha: number,
  ) {}

  step(x: number, commit: boolean) {
    if (Number.isNaN(x) && this.count === 0) return NaN;
    const n = this.count + 1;
    const v =
      n < this.period
        ? NaN
        : n === this.period
          ? (this.seed + x) / this.period
          : x * this.alpha + this.prev * (1 - this.alpha);
    if (commit) {
      this.count = n;
      if (n <= this.period) this.seed += x;
      this.prev = v;
    }
    return v;
  }
}

export class Ema extends Smooth {
  constructor(period: number) {
    super(period, 2 / (period + 1));
  }
}

export class Rma extends Smooth {
  constructor(period: number) {
    super(period, 1 / period);
  }
}

export class Wma extends Windowed {
  protected reduce(w: Float64Array) {
    let num = 0;
    for (let k = 0; k < w.length; k++) num += w[k] * (k + 1);
    return num / ((w.length * (w.length + 1)) / 2);
  }
}

export class Stdev extends Windowed {
  protected reduce(w: Float64Array) {
    let mean = 0;
    for (const v of w) mean += v;
    mean /= w.length;
    let sq = 0;
    for (const v of w) sq += (v - mean) ** 2;
    return Math.sqrt(sq / w.length);
  }
}

export class MeanDev extends Windowed {
  protected reduce(w: Float64Array) {
    let mean = 0;
    for (const v of w) mean += v;
    mean /= w.length;
    let dev = 0;
    for (const v of w) dev += Math.abs(v - mean);
    return dev / w.length;
  }
}

export class Highest extends Windowed {
  protected reduce(w: Float64Array) {
    let m = -Infinity;
    for (const v of w) if (v > m) m = v;
    return m;
  }
}

export class Lowest extends Windowed {
  protected reduce(w: Float64Array) {
    let m = Infinity;
    for (const v of w) if (v < m) m = v;
    return m;
  }
}

/** Bars elapsed since the window's extreme, as Aroon counts them: 0 = current bar. */
export class BarsSinceExtreme extends Windowed {
  constructor(
    size: number,
    private readonly dir: 1 | -1,
  ) {
    super(size);
  }

  protected reduce(w: Float64Array) {
    let at = 0;
    for (let k = 1; k < w.length; k++) if (this.dir * w[k] >= this.dir * w[at]) at = k;
    return w.length - 1 - at;
  }
}

export class Lag extends Windowed {
  constructor(bars: number) {
    super(bars + 1);
  }

  protected reduce(w: Float64Array) {
    return w[0];
  }
}

export class Linreg extends Windowed {
  protected reduce(w: Float64Array) {
    const n = w.length;
    let sy = 0;
    let sxy = 0;
    for (let k = 0; k < n; k++) {
      sy += w[k];
      sxy += k * w[k];
    }
    const sx = (n * (n - 1)) / 2;
    const sxx = ((n - 1) * n * (2 * n - 1)) / 6;
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    return (sy - slope * sx) / n + slope * (n - 1);
  }
}

export class Alma extends Windowed {
  private readonly weights: Float64Array;
  private readonly norm: number;

  constructor(size: number, offset: number, sigma: number) {
    super(size);
    const m = offset * (size - 1);
    const s = size / sigma;
    this.weights = new Float64Array(size).map((_, k) => Math.exp(-((k - m) ** 2) / (2 * s * s)));
    this.norm = this.weights.reduce((a, b) => a + b, 0);
  }

  protected reduce(w: Float64Array) {
    let sum = 0;
    for (let k = 0; k < w.length; k++) sum += w[k] * this.weights[k];
    return sum / this.norm;
  }
}

export class Prev implements Kernel {
  private last = NaN;

  step(x: number, commit: boolean) {
    const v = this.last;
    if (commit) this.last = x;
    return v;
  }
}

export class Cum implements Kernel {
  private total = 0;

  step(x: number, commit: boolean) {
    const v = this.total + x;
    if (commit) this.total = v;
    return v;
  }
}

export class Cross {
  private a = NaN;
  private b = NaN;

  step(a: number, b: number, commit: boolean): 1 | 0 | -1 {
    const r = this.a <= this.b && a > b ? 1 : this.a >= this.b && a < b ? -1 : 0;
    if (commit) {
      this.a = a;
      this.b = b;
    }
    return r;
  }
}

// Pivots only confirm on closed bars, so a forming bar never yields one.
export class Pivot {
  private readonly win: Window;

  constructor(
    left: number,
    private readonly right: number,
    private readonly beats: (a: number, b: number) => boolean,
  ) {
    this.win = new Window(left + right + 1);
  }

  step(x: number, commit: boolean) {
    if (!commit) return NaN;
    this.win.push(x);
    if (this.win.count < this.win.size) return NaN;
    const center = this.win.ago(this.right);
    for (let k = 0; k < this.win.size; k++) if (k !== this.right && !this.beats(center, this.win.ago(k))) return NaN;
    return center;
  }
}

export class TrueRange {
  private prevClose = NaN;

  constructor(private readonly firstBar: 'range' | 'nan' = 'range') {}

  step(c: Bar, commit: boolean) {
    const v = Number.isNaN(this.prevClose)
      ? this.firstBar === 'range'
        ? c.high - c.low
        : NaN
      : Math.max(c.high - c.low, Math.abs(c.high - this.prevClose), Math.abs(c.low - this.prevClose));
    if (commit) this.prevClose = c.close;
    return v;
  }
}

export class Atr {
  private readonly tr = new TrueRange();
  private readonly rma: Rma;

  constructor(period: number) {
    this.rma = new Rma(period);
  }

  step(c: Bar, commit: boolean) {
    return this.rma.step(this.tr.step(c, commit), commit);
  }
}

export class Rsi implements Kernel {
  private prev = NaN;
  private readonly gain: Rma;
  private readonly loss: Rma;

  constructor(period: number) {
    this.gain = new Rma(period);
    this.loss = new Rma(period);
  }

  step(x: number, commit: boolean) {
    const d = x - this.prev;
    const g = this.gain.step(Number.isNaN(d) ? NaN : Math.max(d, 0), commit);
    const l = this.loss.step(Number.isNaN(d) ? NaN : Math.max(-d, 0), commit);
    if (commit) this.prev = x;
    if (Number.isNaN(g)) return NaN;
    if (l === 0) return g === 0 ? 50 : 100;
    return 100 - 100 / (1 + g / l);
  }
}

export class Stoch implements Kernel {
  private readonly hh: Highest;
  private readonly ll: Lowest;

  constructor(period: number) {
    this.hh = new Highest(period);
    this.ll = new Lowest(period);
  }

  stepBar(close: number, high: number, low: number, commit: boolean) {
    const h = this.hh.step(high, commit);
    const l = this.ll.step(low, commit);
    if (Number.isNaN(h) || Number.isNaN(l)) return NaN;
    return h === l ? 50 : (100 * (close - l)) / (h - l);
  }

  step(x: number, commit: boolean) {
    return this.stepBar(x, x, x, commit);
  }
}

export class SuperTrend {
  private readonly atr: Atr;
  private upper = NaN;
  private lower = NaN;
  private trend = 1;
  private prevClose = NaN;

  constructor(
    period: number,
    private readonly mult: number,
  ) {
    this.atr = new Atr(period);
  }

  step(c: Bar, commit: boolean) {
    const a = this.atr.step(c, commit);
    let { upper, lower, trend } = this;
    if (!Number.isNaN(a)) {
      const mid = (c.high + c.low) / 2;
      const basicUpper = mid + this.mult * a;
      const basicLower = mid - this.mult * a;
      const first = Number.isNaN(upper);
      upper = first || basicUpper < upper || this.prevClose > upper ? basicUpper : upper;
      lower = first || basicLower > lower || this.prevClose < lower ? basicLower : lower;
      if (trend === -1 && c.close > upper) trend = 1;
      else if (trend === 1 && c.close < lower) trend = -1;
    }
    if (commit) {
      this.upper = upper;
      this.lower = lower;
      this.trend = trend;
      this.prevClose = c.close;
    }
    return Number.isNaN(a) ? { line: NaN, dir: 0 } : { line: trend === 1 ? lower : upper, dir: trend };
  }
}

export class Psar {
  private bars = 0;
  private below = true;
  private sar = NaN;
  private ep = NaN;
  private af = 0;
  private h1 = NaN;
  private l1 = NaN;
  private h2 = NaN;
  private l2 = NaN;
  private c1 = NaN;

  constructor(
    private readonly start: number,
    private readonly inc: number,
    private readonly max: number,
  ) {}

  step(c: Bar, commit: boolean) {
    let { below, sar, ep, af } = this;
    let v = NaN;
    if (this.bars > 0) {
      let flipped = false;
      if (this.bars === 1) {
        below = c.close > this.c1;
        ep = below ? c.high : c.low;
        sar = below ? this.l1 : this.h1;
        af = this.start;
        flipped = true;
      }
      sar += af * (ep - sar);
      if (below && sar > c.low) {
        [flipped, below, sar, ep, af] = [true, false, Math.max(c.high, ep), c.low, this.start];
      } else if (!below && sar < c.high) {
        [flipped, below, sar, ep, af] = [true, true, Math.min(c.low, ep), c.high, this.start];
      }
      if (!flipped && below && c.high > ep) [ep, af] = [c.high, Math.min(af + this.inc, this.max)];
      if (!flipped && !below && c.low < ep) [ep, af] = [c.low, Math.min(af + this.inc, this.max)];
      const twoBack = this.bars > 1;
      sar = below
        ? Math.min(sar, this.l1, twoBack ? this.l2 : this.l1)
        : Math.max(sar, this.h1, twoBack ? this.h2 : this.h1);
      v = sar;
    }
    if (commit) {
      Object.assign(this, { below, sar, ep, af, h2: this.h1, l2: this.l1, h1: c.high, l1: c.low, c1: c.close });
      this.bars++;
    }
    return { sar: v, below };
  }
}

export class Dmi {
  private prevHigh = NaN;
  private prevLow = NaN;
  private readonly tr = new TrueRange('nan');
  private readonly trS: Rma;
  private readonly plusS: Rma;
  private readonly minusS: Rma;
  private readonly adxS: Rma;

  constructor(period: number) {
    [this.trS, this.plusS, this.minusS, this.adxS] = [1, 2, 3, 4].map(() => new Rma(period));
  }

  step(c: Bar, commit: boolean) {
    let plusDM = NaN;
    let minusDM = NaN;
    if (!Number.isNaN(this.prevHigh)) {
      const up = c.high - this.prevHigh;
      const down = this.prevLow - c.low;
      plusDM = up > down && up > 0 ? up : 0;
      minusDM = down > up && down > 0 ? down : 0;
    }
    const tr = this.trS.step(this.tr.step(c, commit), commit);
    const sp = this.plusS.step(plusDM, commit);
    const sm = this.minusS.step(minusDM, commit);
    const plus = tr > 0 ? (100 * sp) / tr : NaN;
    const minus = tr > 0 ? (100 * sm) / tr : NaN;
    const sum = plus + minus;
    const dx = Number.isNaN(sum) ? NaN : (100 * Math.abs(plus - minus)) / (sum === 0 ? 1 : sum);
    const adx = this.adxS.step(dx, commit);
    if (commit) {
      this.prevHigh = c.high;
      this.prevLow = c.low;
    }
    return { plus, minus, adx };
  }
}

interface Hlc {
  h: number;
  l: number;
  c: number;
}

export class FloorPivots {
  private key = NaN;
  private partial = true;
  private cur: Hlc = { h: -Infinity, l: Infinity, c: NaN };
  private prev: Hlc | null = null;

  constructor(private readonly sessionOf: (time: number) => number) {}

  step(c: Bar & { time: number }, commit: boolean) {
    const k = this.sessionOf(c.time);
    let { key, partial, prev } = this;
    let cur = this.cur;
    if (Number.isNaN(key)) {
      key = k;
    } else if (k !== key) {
      // The first loaded session is usually cut off, so it can't seed levels.
      prev = partial ? null : cur;
      partial = false;
      key = k;
      cur = { h: -Infinity, l: Infinity, c: NaN };
    }
    const next = { h: Math.max(cur.h, c.high), l: Math.min(cur.l, c.low), c: c.close };
    if (commit) Object.assign(this, { key, partial, prev, cur: next });
    if (!prev) return null;
    const p = (prev.h + prev.l + prev.c) / 3;
    const range = prev.h - prev.l;
    return {
      p,
      r1: 2 * p - prev.l,
      s1: 2 * p - prev.h,
      r2: p + range,
      s2: p - range,
      r3: prev.h + 2 * (p - prev.l),
      s3: prev.l - 2 * (prev.h - p),
    };
  }
}

export class Kama implements Kernel {
  private readonly win: Window;
  private prev = NaN;
  private readonly fast: number;
  private readonly slow: number;

  constructor(period: number, fast: number, slow: number) {
    this.win = new Window(period + 1);
    this.fast = 2 / (fast + 1);
    this.slow = 2 / (slow + 1);
  }

  step(x: number, commit: boolean) {
    const w = this.win.view(x);
    let v = NaN;
    if (w) {
      let noise = 0;
      for (let k = 1; k < w.length; k++) noise += Math.abs(w[k] - w[k - 1]);
      const er = noise === 0 ? 0 : Math.abs(x - w[0]) / noise;
      const sc = (er * (this.fast - this.slow) + this.slow) ** 2;
      const base = Number.isNaN(this.prev) ? w[w.length - 2] : this.prev;
      v = base + sc * (x - base);
    }
    if (commit) {
      this.win.push(x);
      this.prev = v;
    }
    return v;
  }
}

export class McGinley implements Kernel {
  private readonly ema: Ema;
  private prev = NaN;

  constructor(private readonly period: number) {
    this.ema = new Ema(period);
  }

  step(x: number, commit: boolean) {
    const seed = this.ema.step(x, commit);
    const v = Number.isNaN(this.prev) ? seed : this.prev + (x - this.prev) / (this.period * (x / this.prev) ** 4);
    if (commit) this.prev = v;
    return v;
  }
}

export class Hma implements Kernel {
  private readonly half: Wma;
  private readonly full: Wma;
  private readonly root: Wma;

  constructor(period: number) {
    this.half = new Wma(Math.max(1, Math.floor(period / 2)));
    this.full = new Wma(period);
    this.root = new Wma(Math.max(1, Math.floor(Math.sqrt(period))));
  }

  step(x: number, commit: boolean) {
    return this.root.step(2 * this.half.step(x, commit) - this.full.step(x, commit), commit);
  }
}

export class Dema implements Kernel {
  private readonly e1: Ema;
  private readonly e2: Ema;

  constructor(period: number) {
    this.e1 = new Ema(period);
    this.e2 = new Ema(period);
  }

  step(x: number, commit: boolean) {
    const a = this.e1.step(x, commit);
    return 2 * a - this.e2.step(a, commit);
  }
}

export class Tema implements Kernel {
  private readonly e1: Ema;
  private readonly e2: Ema;
  private readonly e3: Ema;

  constructor(period: number) {
    this.e1 = new Ema(period);
    this.e2 = new Ema(period);
    this.e3 = new Ema(period);
  }

  step(x: number, commit: boolean) {
    const a = this.e1.step(x, commit);
    const b = this.e2.step(a, commit);
    return 3 * a - 3 * b + this.e3.step(b, commit);
  }
}

export class Zlema implements Kernel {
  private readonly lag: Lag;
  private readonly ema: Ema;

  constructor(period: number) {
    this.lag = new Lag(Math.floor((period - 1) / 2));
    this.ema = new Ema(period);
  }

  step(x: number, commit: boolean) {
    return this.ema.step(2 * x - this.lag.step(x, commit), commit);
  }
}
