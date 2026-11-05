import type { Candle } from '../data/types.ts';

export interface Kernel {
  step(x: number, commit: boolean): number;
}

export type Bar = Pick<Candle, 'high' | 'low' | 'close'>;

export class Window {
  private readonly ring: Float64Array;
  private readonly scratch: Float64Array;
  private head = 0;
  count = 0;

  readonly size: number;

  constructor(size: number) {
    this.size = size;
    this.ring = new Float64Array(size);
    this.scratch = new Float64Array(size);
  }

  push(x: number) {
    if (Number.isNaN(x) && this.count === 0) {
      return;
    }
    this.ring[this.head] = x;
    this.head = this.head + 1 === this.size ? 0 : this.head + 1;
    if (this.count < this.size) {
      this.count++;
    }
  }

  ago(k: number) {
    const i = this.head - 1 - k;
    return this.ring[i < 0 ? i + this.size : i];
  }

  total() {
    let sum = 0;
    for (let k = 0; k < this.count; k++) {
      sum += this.ring[k];
    }
    return sum;
  }

  view(x: number): Float64Array | null {
    if ((Number.isNaN(x) && this.count === 0) || this.count + 1 < this.size) {
      return null;
    }
    for (let k = 0; k < this.size - 1; k++) {
      this.scratch[k] = this.ago(this.size - 2 - k);
    }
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
    if (commit) {
      this.win.push(x);
    }
    return v;
  }

  protected abstract reduce(w: Float64Array): number;
}

const RESYNC = 512;

export class Sum implements Kernel {
  private last = NaN;
  private readonly win: Window;
  private total = 0;
  private commits = 0;

  private readonly period: number;

  constructor(period: number) {
    this.period = period;
    this.win = new Window(period);
  }

  // Pine leaves na values out, so a window holds the last `period` values there were. Here and in the kernels with a
  // running total a gap repeats the latest result and moves nothing on, or one na would poison that total for good.
  step(x: number, commit: boolean) {
    if (Number.isNaN(x)) {
      return this.last;
    }
    const dropped = this.win.count === this.period ? this.win.ago(this.period - 1) : 0;
    const v = this.win.count + 1 >= this.period ? this.total - dropped + x : NaN;
    if (commit) {
      this.last = v;
      this.total += x - dropped;
      this.win.push(x);
      if (++this.commits % RESYNC === 0) {
        this.total = this.win.total();
      }
    }
    return v;
  }
}

class Extreme {
  private readonly idx: Float64Array;
  private readonly val: Float64Array;
  private head = 0;
  private size = 0;
  private count = 0;
  age = 0;

  private readonly period: number;
  private readonly dir: 1 | -1;

  constructor(
    period: number,
    dir: 1 | -1,
  ) {
    this.period = period;
    this.dir = dir;
    this.idx = new Float64Array(period + 1);
    this.val = new Float64Array(period + 1);
  }

  private slot(k: number) {
    const j = this.head + k;
    return j >= this.val.length ? j - this.val.length : j;
  }

  ready(x: number) {
    return !(Number.isNaN(x) && this.count === 0) && this.count + 1 >= this.period;
  }

  peek(x: number) {
    const i = this.count;
    const k = this.size > 0 && this.idx[this.slot(0)] <= i - this.period ? 1 : 0;
    if (k < this.size) {
      const j = this.slot(k);
      if (this.dir * this.val[j] > this.dir * x) {
        this.age = i - this.idx[j];
        return this.val[j];
      }
    }
    this.age = 0;
    return x;
  }

  push(x: number) {
    if (Number.isNaN(x) && this.count === 0) {
      return;
    }
    const i = this.count++;
    while (this.size > 0 && this.dir * this.val[this.slot(this.size - 1)] <= this.dir * x) {
      this.size--;
    }
    const j = this.slot(this.size);
    this.idx[j] = i;
    this.val[j] = x;
    this.size++;
    while (this.idx[this.head] <= i - this.period) {
      this.head = this.head + 1 === this.val.length ? 0 : this.head + 1;
      this.size--;
    }
  }
}

class Moments {
  private readonly ring: Float64Array;
  private head = 0;
  private count = 0;
  private s = 0;
  private ws = 0;
  private ss = 0;
  shift = 0;
  ps = 0;
  pws = 0;
  pss = 0;

  readonly period: number;

  constructor(period: number) {
    this.period = period;
    this.ring = new Float64Array(period);
  }

  ready(x: number) {
    return !(Number.isNaN(x) && this.count === 0) && this.count + 1 >= this.period;
  }

  preview(x: number) {
    const d = x - this.shift;
    if (this.count < this.period) {
      this.ps = this.s + d;
      this.pws = this.ws + this.period * d;
      this.pss = this.ss + d * d;
    } else {
      const o = this.ring[this.head] - this.shift;
      this.ps = this.s - o + d;
      this.pws = this.ws - this.s + this.period * d;
      this.pss = this.ss - o * o + d * d;
    }
  }

  push(x: number) {
    if (Number.isNaN(x) && this.count === 0) {
      return;
    }
    if (this.count === 0) {
      this.shift = x;
    }
    const d = x - this.shift;
    if (this.count < this.period) {
      this.ws += (this.count + 1) * d;
      this.s += d;
      this.ss += d * d;
    } else {
      const o = this.ring[this.head] - this.shift;
      this.ws += this.period * d - this.s;
      this.s += d - o;
      this.ss += d * d - o * o;
    }
    this.ring[this.head] = x;
    this.head = this.head + 1 === this.period ? 0 : this.head + 1;
    if (++this.count % RESYNC === 0) {
      this.resync();
    }
  }

  // Re-centre on the latest value and recompute exactly, so rounding error can't accumulate.
  private resync() {
    const n = Math.min(this.count, this.period);
    const start = this.count >= this.period ? this.head : 0;
    this.shift = this.ring[(start + n - 1) % this.period];
    this.s = this.ws = this.ss = 0;
    for (let k = 0; k < n; k++) {
      const d = this.ring[(start + k) % this.period] - this.shift;
      this.s += d;
      this.ws += (k + 1) * d;
      this.ss += d * d;
    }
  }
}

abstract class MomentKernel implements Kernel {
  protected readonly m: Moments;
  private last = NaN;

  constructor(period: number) {
    this.m = new Moments(period);
  }

  step(x: number, commit: boolean) {
    if (Number.isNaN(x)) {
      return this.last;
    }
    let v = NaN;
    if (this.m.ready(x)) {
      this.m.preview(x);
      v = this.value();
    }
    if (commit) {
      this.last = v;
      this.m.push(x);
    }
    return v;
  }

  protected abstract value(): number;
}

export class Sma implements Kernel {
  private readonly sum: Sum;

  private readonly period: number;

  constructor(period: number) {
    this.period = period;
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

  private readonly period: number;
  private readonly alpha: number;

  constructor(
    period: number,
    alpha: number,
  ) {
    this.period = period;
    this.alpha = alpha;
  }

  step(x: number, commit: boolean) {
    if (Number.isNaN(x)) {
      return this.prev;
    }
    const n = this.count + 1;
    const v =
      n < this.period
        ? NaN
        : n === this.period
          ? (this.seed + x) / this.period
          : x * this.alpha + this.prev * (1 - this.alpha);
    if (commit) {
      this.count = n;
      if (n <= this.period) {
        this.seed += x;
      }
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

export class Wma extends MomentKernel {
  protected value() {
    const n = this.m.period;
    return this.m.shift + this.m.pws / ((n * (n + 1)) / 2);
  }
}

export class Stdev extends MomentKernel {
  protected value() {
    const n = this.m.period;
    const mean = this.m.ps / n;
    const variance = this.m.pss / n - mean * mean;
    return variance <= 1e-14 * this.m.shift * this.m.shift ? 0 : Math.sqrt(variance);
  }
}

export class MeanDev implements Kernel {
  private readonly sum: Sum;
  private readonly win: Window;

  private readonly period: number;

  constructor(period: number) {
    this.period = period;
    this.sum = new Sum(period);
    this.win = new Window(period);
  }

  step(x: number, commit: boolean) {
    const total = this.sum.step(x, false);
    let v = NaN;
    if (!Number.isNaN(total)) {
      const mean = total / this.period;
      v = Math.abs(x - mean);
      for (let k = 0; k < this.period - 1; k++) {
        v += Math.abs(this.win.ago(k) - mean);
      }
      v /= this.period;
    }
    if (commit) {
      this.sum.step(x, true);
      this.win.push(x);
    }
    return v;
  }
}

class ExtremeKernel implements Kernel {
  protected readonly ext: Extreme;
  protected last = NaN;

  constructor(period: number, dir: 1 | -1) {
    this.ext = new Extreme(period, dir);
  }

  step(x: number, commit: boolean) {
    if (Number.isNaN(x)) {
      return this.last;
    }
    const v = this.ext.ready(x) ? this.read(x) : NaN;
    if (commit) {
      this.last = v;
      this.ext.push(x);
    }
    return v;
  }

  protected read(x: number) {
    return this.ext.peek(x);
  }
}

export class Highest extends ExtremeKernel {
  constructor(period: number) {
    super(period, 1);
  }
}

export class Lowest extends ExtremeKernel {
  constructor(period: number) {
    super(period, -1);
  }
}

// A window of values, as Highest's, but the answer is an offset the script reads back in bars, so gaps count.
export class BarsSinceExtreme extends ExtremeKernel {
  private readonly barOf: Float64Array;
  private bar = 0;
  private values = 0;

  constructor(period: number, dir: 1 | -1) {
    super(period, dir);
    this.barOf = new Float64Array(period + 1);
  }

  step(x: number, commit: boolean) {
    if (Number.isNaN(x)) {
      const v = this.last + 1;
      if (commit) {
        this.last = v;
        this.bar++;
      }
      return v;
    }
    const v = super.step(x, false);
    if (commit) {
      super.step(x, true);
      this.barOf[this.values % this.barOf.length] = this.bar;
      this.values++;
      this.bar++;
      this.last = v;
    }
    return v;
  }

  protected read(x: number) {
    this.ext.peek(x);
    const { age } = this.ext;
    return age === 0 ? 0 : this.bar - this.barOf[(this.values - age) % this.barOf.length];
  }
}

export class Lag implements Kernel {
  private readonly win: Window;

  private readonly bars: number;

  constructor(bars: number) {
    this.bars = bars;
    this.win = new Window(Math.max(1, bars));
  }

  step(x: number, commit: boolean) {
    if (Number.isNaN(x) && this.win.count === 0) {
      return NaN;
    }
    const v = this.bars === 0 ? x : this.win.count >= this.bars ? this.win.ago(this.bars - 1) : NaN;
    if (commit) {
      this.win.push(x);
    }
    return v;
  }
}

export class Linreg extends MomentKernel {
  protected value() {
    const n = this.m.period;
    const sx = (n * (n - 1)) / 2;
    const sxx = ((n - 1) * n * (2 * n - 1)) / 6;
    const sxy = this.m.pws - this.m.ps;
    const slope = n === 1 ? 0 : (n * sxy - sx * this.m.ps) / (n * sxx - sx * sx);
    return this.m.shift + (this.m.ps - slope * sx) / n + slope * (n - 1);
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
    for (let k = 0; k < w.length; k++) {
      sum += w[k] * this.weights[k];
    }
    return sum / this.norm;
  }
}

export class Prev implements Kernel {
  private last = NaN;

  step(x: number, commit: boolean) {
    const v = this.last;
    if (commit) {
      this.last = x;
    }
    return v;
  }
}

export class Cum implements Kernel {
  private total = 0;

  step(x: number, commit: boolean) {
    const v = this.total + x;
    if (commit) {
      this.total = v;
    }
    return v;
  }
}

abstract class PairKernel {
  private readonly a: Window;
  private readonly b: Window;

  constructor(n: number) {
    this.a = new Window(n);
    this.b = new Window(n);
  }

  step(x: number, y: number, commit: boolean) {
    const wa = this.a.view(x);
    const wb = this.b.view(y);
    let v = NaN;
    if (wa && wb) {
      const n = wa.length;
      let sa = 0;
      let sb = 0;
      for (let k = 0; k < n; k++) {
        sa += wa[k];
        sb += wb[k];
      }
      const ma = sa / n;
      const mb = sb / n;
      let cov = 0;
      let va = 0;
      let vb = 0;
      for (let k = 0; k < n; k++) {
        cov += (wa[k] - ma) * (wb[k] - mb);
        va += (wa[k] - ma) ** 2;
        vb += (wb[k] - mb) ** 2;
      }
      v = this.reduce(cov, va, vb);
    }
    if (commit) {
      this.a.push(x);
      this.b.push(y);
    }
    return v;
  }

  protected abstract reduce(cov: number, va: number, vb: number): number;
}

export class Correlation extends PairKernel {
  protected reduce(cov: number, va: number, vb: number) {
    return va === 0 || vb === 0 ? NaN : cov / Math.sqrt(va * vb);
  }
}

// How far the first series moves for each move of the second: their covariance over the second's variance.
export class Beta extends PairKernel {
  protected reduce(cov: number, _va: number, vb: number) {
    return vb === 0 ? NaN : cov / vb;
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
  private readonly dir: 1 | -1;

  private readonly right: number;

  constructor(
    left: number,
    right: number,
    kind: 'high' | 'low',
  ) {
    this.right = right;
    this.win = new Window(left + right + 1);
    this.dir = kind === 'high' ? 1 : -1;
  }

  step(x: number, commit: boolean) {
    if (!commit) {
      return NaN;
    }
    this.win.push(x);
    if (this.win.count < this.win.size) {
      return NaN;
    }
    const center = this.dir * this.win.ago(this.right);
    for (let k = 0; k < this.win.size; k++) {
      if (k !== this.right && !(center > this.dir * this.win.ago(k))) {
        return NaN;
      }
    }
    return this.dir * center;
  }
}

// Bill Williams' fractal as TradingView's built-in finds it: a bar beyond the n bars after it and the n before those,
// where up to four bars just before it may equal it.
export class Fractal {
  private readonly win: Window;
  private readonly dir: 1 | -1;

  private readonly n: number;

  constructor(n: number, kind: 'high' | 'low') {
    this.n = n;
    this.win = new Window(2 * n + 5);
    this.dir = kind === 'high' ? 1 : -1;
  }

  step(x: number, commit: boolean) {
    if (commit) {
      this.win.push(x);
    }
    const { n, dir, win } = this;
    const count = win.count + (commit ? 0 : 1);
    if (count < 2 * n + 1) {
      return NaN;
    }
    const center = dir * this.at(x, n, commit);
    for (let k = 0; k < n; k++) {
      if (!(dir * this.at(x, k, commit) < center)) {
        return NaN;
      }
    }
    for (let equal = 0; equal <= 4 && 2 * n + equal < count; equal++) {
      let found = true;
      for (let k = 1; k <= n + equal && found; k++) {
        const v = dir * this.at(x, n + k, commit);
        found = k <= equal ? v <= center : v < center;
      }
      if (found) {
        return dir * center;
      }
    }
    return NaN;
  }

  // The value k bars back, counting a forming bar x that isn't in the window yet.
  private at(x: number, k: number, committed: boolean) {
    if (committed) {
      return this.win.ago(k);
    }
    return k === 0 ? x : this.win.ago(k - 1);
  }
}

export class TrueRange {
  private prevClose = NaN;

  private readonly firstBar: 'range' | 'nan';

  constructor(firstBar: 'range' | 'nan' = 'range') {
    this.firstBar = firstBar;
  }

  step(c: Bar, commit: boolean) {
    const v = Number.isNaN(this.prevClose)
      ? this.firstBar === 'range'
        ? c.high - c.low
        : NaN
      : Math.max(c.high - c.low, Math.abs(c.high - this.prevClose), Math.abs(c.low - this.prevClose));
    if (commit) {
      this.prevClose = c.close;
    }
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
    if (commit && !Number.isNaN(x)) {
      this.prev = x;
    }
    if (Number.isNaN(g)) {
      return NaN;
    }
    if (l === 0) {
      return g === 0 ? 50 : 100;
    }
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
    if (Number.isNaN(h) || Number.isNaN(l)) {
      return NaN;
    }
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

  private readonly mult: number;

  constructor(
    period: number,
    mult: number,
  ) {
    this.mult = mult;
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
      if (trend === -1 && c.close > upper) {
        trend = 1;
      } else if (trend === 1 && c.close < lower) {
        trend = -1;
      }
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

// Wilder's Parabolic SAR, in TA-Lib's form: the SAR for a bar is clamped against the two prior bars'
// range before that bar is tested for a reversal, the opening direction follows the first bar's
// dominant directional move, and the first step clamps against that bar alone.
export class Psar {
  private bars = 0;
  private long = true;
  private sar = NaN;
  private ep = NaN;
  private af = 0;
  private h1 = NaN;
  private l1 = NaN;
  isBelow = true;

  private readonly start: number;
  private readonly inc: number;
  private readonly max: number;

  constructor(
    start: number,
    inc: number,
    max: number,
  ) {
    this.start = start;
    this.inc = inc;
    this.max = max;
  }

  step(c: Bar, commit: boolean) {
    let { long, sar, ep, af } = this;
    let v = NaN;
    if (this.bars === 1) {
      const up = c.high - this.h1;
      const down = this.l1 - c.low;
      long = !(down > 0 && down > up);
      ep = long ? c.high : c.low;
      sar = long ? this.l1 : this.h1;
      af = this.start;
    }
    if (this.bars >= 1) {
      const [h1, l1] = this.bars === 1 ? [c.high, c.low] : [this.h1, this.l1];
      if (long && c.low <= sar) {
        long = false;
        v = Math.max(ep, h1, c.high);
        [ep, af] = [c.low, this.start];
        sar = Math.max(v + af * (ep - v), h1, c.high);
      } else if (!long && c.high >= sar) {
        long = true;
        v = Math.min(ep, l1, c.low);
        [ep, af] = [c.high, this.start];
        sar = Math.min(v + af * (ep - v), l1, c.low);
      } else {
        v = sar;
        if (long && c.high > ep) {
          [ep, af] = [c.high, Math.min(af + this.inc, this.max)];
        }
        if (!long && c.low < ep) {
          [ep, af] = [c.low, Math.min(af + this.inc, this.max)];
        }
        sar = v + af * (ep - v);
        sar = long ? Math.min(sar, l1, c.low) : Math.max(sar, h1, c.high);
      }
    }
    if (commit) {
      Object.assign(this, { long, sar, ep, af, h1: c.high, l1: c.low });
      this.bars++;
    }
    this.isBelow = long;
    return v;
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

// TradingView's pivot point formulas (tradingview.com/support/solutions/43000521824). `type` is the place in its
// list: Traditional, Fibonacci, Woodie, Classic, DM, Camarilla. Writes P, R1, S1, R2, S2 … R5, S5 from the previous
// period's open, high, low and close and the current period's open; NaN where a type has no such level.
function pivotLevels(type: number, o: number, h: number, l: number, c: number, open: number, out: number[]) {
  out.fill(NaN);
  const r = h - l;
  let p = (h + l + c) / 3;
  const put = (...levels: number[]) => {
    out[0] = p;
    levels.forEach((v, k) => {
      out[k + 1] = v;
    });
  };
  switch (type) {
    case 1:
      put(p + 0.382 * r, p - 0.382 * r, p + 0.618 * r, p - 0.618 * r, p + r, p - r);
      break;
    case 2: {
      p = (h + l + 2 * open) / 4;
      const r3 = h + 2 * (p - l);
      const s3 = l - 2 * (h - p);
      put(2 * p - l, 2 * p - h, p + r, p - r, r3, s3, r3 + r, s3 - r);
      break;
    }
    case 3:
      put(2 * p - l, 2 * p - h, p + r, p - r, p + 2 * r, p - 2 * r, p + 3 * r, p - 3 * r);
      break;
    case 4: {
      const x = o === c ? h + l + 2 * c : c > o ? 2 * h + l + c : 2 * l + h + c;
      p = x / 4;
      put(x / 2 - l, x / 2 - h);
      break;
    }
    case 5: {
      const r5 = (h / l) * c;
      put(c + (1.1 * r) / 12, c - (1.1 * r) / 12, c + (1.1 * r) / 6, c - (1.1 * r) / 6, c + (1.1 * r) / 4, c - (1.1 * r) / 4,
        c + (1.1 * r) / 2, c - (1.1 * r) / 2, r5, c - (r5 - c));
      break;
    }
    default:
      put(2 * p - l, 2 * p - h, p + r, p - r, 2 * p + (h - 2 * l), 2 * p - (2 * h - l), 3 * p + (h - 3 * l),
        3 * p - (3 * h - l), 4 * p + (h - 4 * l), 4 * p - (4 * h - l));
  }
}

// Pivot levels for each period from the one before it. The first loaded period is usually cut off, so it can't seed
// levels.
export class PeriodPivots {
  private key = NaN;
  private partial = true;
  private open = NaN;
  private high = -Infinity;
  private low = Infinity;
  private close = NaN;
  private prev = [NaN, NaN, NaN, NaN];
  readonly levels = new Array<number>(11).fill(NaN);
  opened = false;

  private readonly periodOf: (time: number) => number;
  private readonly type: number;

  constructor(periodOf: (time: number) => number, type = 0) {
    this.periodOf = periodOf;
    this.type = type;
  }

  step(c: Bar & { time: number; open: number }, commit: boolean) {
    const k = this.periodOf(c.time);
    let { key, partial, open, high, low, prev } = this;
    this.opened = k !== key;
    if (Number.isNaN(key)) {
      key = k;
      open = c.open;
    } else if (k !== key) {
      prev = partial ? [NaN, NaN, NaN, NaN] : [open, high, low, this.close];
      partial = false;
      key = k;
      open = c.open;
      high = -Infinity;
      low = Infinity;
    }
    if (commit) {
      [this.key, this.partial, this.open, this.prev] = [key, partial, open, prev];
      this.high = Math.max(high, c.high);
      this.low = Math.min(low, c.low);
      this.close = c.close;
    }
    if (Number.isNaN(prev[3])) {
      return false;
    }
    pivotLevels(this.type, prev[0], prev[1], prev[2], prev[3], open, this.levels);
    return true;
  }
}

export class Kama implements Kernel {
  private readonly prevClose = new Prev();
  private readonly noise: Sum;
  private readonly lag: Lag;
  private prev = NaN;
  private readonly fast: number;
  private readonly slow: number;

  constructor(period: number, fast: number, slow: number) {
    this.noise = new Sum(period);
    this.lag = new Lag(period);
    this.fast = 2 / (fast + 1);
    this.slow = 2 / (slow + 1);
  }

  step(x: number, commit: boolean) {
    const before = this.prevClose.step(x, commit);
    const noise = this.noise.step(Math.abs(x - before), commit);
    const then = this.lag.step(x, commit);
    let v = NaN;
    if (!Number.isNaN(noise)) {
      const er = noise === 0 ? 0 : Math.abs(x - then) / noise;
      const sc = (er * (this.fast - this.slow) + this.slow) ** 2;
      const base = Number.isNaN(this.prev) ? x : this.prev;
      v = base + sc * (x - base);
    }
    if (commit) {
      this.prev = v;
    }
    return v;
  }
}

export class McGinley implements Kernel {
  private readonly ema: Ema;
  private prev = NaN;

  private readonly period: number;

  constructor(period: number) {
    this.period = period;
    this.ema = new Ema(period);
  }

  step(x: number, commit: boolean) {
    const seed = this.ema.step(x, commit);
    const v = Number.isNaN(this.prev) ? seed : this.prev + (x - this.prev) / (this.period * (x / this.prev) ** 4);
    if (commit) {
      this.prev = v;
    }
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
