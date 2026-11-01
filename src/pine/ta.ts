import {
  Alma,
  Atr,
  BarsSinceExtreme,
  Cross,
  Ema,
  Highest,
  Hma,
  Lag,
  Linreg,
  Lowest,
  MeanDev,
  Pivot,
  Psar,
  Rma,
  Rsi,
  Sma,
  Stdev,
  Stoch,
  Sum,
  SuperTrend,
  TrueRange,
  Window,
  Wma,
  type Kernel,
} from '../indicators/kernels.ts';
import { site, type Builtin, type BuiltinValue } from './builtins.ts';
import type { Candle } from '../data/types.ts';
import type { Runtime } from './runtime.ts';
import { NA, num, truthy } from './values.ts';

const length = (v: unknown) => {
  const n = Math.round(num(v));
  return n >= 1 ? n : NaN;
};

interface Keyed<K> {
  key?: string;
  k?: K;
}

// Kernels are built on first use and rebuilt if a length argument changes, since Pine allows series lengths.
function keyed<K>(s: Keyed<K>, key: string, make: () => K): K {
  if (s.key !== key) {
    s.key = key;
    s.k = make();
  }
  return s.k!;
}

interface Rolling extends Keyed<Kernel> {
  past?: number[];
  bar?: number;
  n?: number;
  x?: number;
  v?: number;
}

function replayed(past: number[], end: number, n: number, make: (n: number) => Kernel) {
  const k = make(n);
  for (let i = Math.max(0, end - 2 * n); i < end; i++) {
    k.step(past[i], true);
  }
  return k;
}

// A series length can change on any bar, and the answer is still about the last n bars, so a kernel for a new length
// is brought up to date from what the source has been, and only a closed bar keeps it, since a preview changes nothing.
// A loop calling this more than once a bar stays on one bar.
export function rolling(s: Rolling, n: number, x: number, rt: Runtime, make: (n: number) => Kernel) {
  const past = (s.past ??= []);
  const again = s.bar === rt.barIndex;
  const end = again ? past.length - 1 : past.length;
  if (again && rt.commit && s.n === n && Object.is(s.x, x)) {
    return s.v!;
  }
  if (!rt.commit) {
    return (s.key === String(n) ? s.k! : replayed(past, end, n, make)).step(x, false);
  }
  if (s.key !== String(n) || again) {
    s.key = String(n);
    s.k = replayed(past, end, n, make);
  }
  const v = s.k!.step(x, true);
  past[again ? past.length - 1 : past.length] = x;
  s.bar = rt.barIndex;
  s.n = n;
  s.x = x;
  s.v = v;
  return v;
}

const lengthKernel = (make: (n: number) => Kernel): Builtin =>
  site(['source', 'length'], (): Rolling => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    return rolling(s, n, num(a[0]), rt, make);
  });

const extreme = (Make: new (n: number) => Kernel, field: 'high' | 'low'): Builtin =>
  site(
    ['source', 'length'],
    (): Rolling => ({}),
    (a, rt, s) => {
      const [src, n] = a[1] === undefined ? [rt.bar[field], length(a[0])] : [a[0] === undefined ? rt.bar[field] : num(a[0]), length(a[1])];
      if (Number.isNaN(n)) {
        return NA;
      }
      return rolling(s, n, src, rt, (k) => new Make(k));
    },
    { required: 1 },
  );

const extremeBars = (dir: 1 | -1, field: 'high' | 'low'): Builtin =>
  site(
    ['source', 'length'],
    (): Rolling => ({}),
    (a, rt, s) => {
      const [src, n] = a[1] === undefined ? [rt.bar[field], length(a[0])] : [a[0] === undefined ? rt.bar[field] : num(a[0]), length(a[1])];
      if (Number.isNaN(n)) {
        return NA;
      }
      return 0 - rolling(s, n, src, rt, (k) => new BarsSinceExtreme(k, dir));
    },
    { required: 1 },
  );

const cross = (dir: 1 | -1 | 0): Builtin =>
  site(['source1', 'source2'], () => new Cross(), (a, rt, s) => {
    const r = s.step(num(a[0]), num(a[1]), rt.commit);
    return dir === 0 ? r !== 0 : r === dir;
  });

interface LagState {
  lag?: Lag;
  key?: number;
}

const lagged = (a: unknown, n: number, rt: Runtime, s: LagState) => {
  if (s.key !== n) {
    s.key = n;
    s.lag = new Lag(n);
  }
  return s.lag!.step(num(a), rt.commit);
};

class Commit<T> {
  committed: T;
  constructor(initial: T) {
    this.committed = initial;
  }
  settle(rt: Runtime, next: T) {
    if (rt.commit) {
      this.committed = next;
    }
    return next;
  }
}

class Median {
  private readonly win: Window;
  private readonly sorted: Float64Array;
  constructor(n: number) {
    this.win = new Window(n);
    this.sorted = new Float64Array(n);
  }
  step(x: number, commit: boolean) {
    const w = this.win.view(x);
    let v = NaN;
    if (w) {
      this.sorted.set(w);
      this.sorted.sort();
      const n = this.sorted.length;
      v = n % 2 ? this.sorted[(n - 1) / 2] : (this.sorted[n / 2 - 1] + this.sorted[n / 2]) / 2;
    }
    if (commit) {
      this.win.push(x);
    }
    return v;
  }
}

// The nearest rank to a percentage of the sorted window: rank ⌈p/100 × n⌉, the lowest for 0.
const nearestRank = (s: Float64Array, p: number) => s[Math.max(1, Math.ceil((p / 100) * s.length)) - 1];

// Between the two ranks nearest p/100 × n − ½, as array.percentile_linear_interpolation.
const linearRank = (s: Float64Array, p: number) => {
  const k = (p / 100) * s.length - 0.5;
  if (k <= 0) {
    return s[0];
  }
  if (k >= s.length - 1) {
    return s[s.length - 1];
  }
  const i = Math.floor(k);
  return s[i] + (s[i + 1] - s[i]) * (k - i);
};

class Percentile {
  private readonly win: Window;
  private readonly sorted: Float64Array;
  private readonly pick: (sorted: Float64Array, percentage: number) => number;
  constructor(n: number, pick: (sorted: Float64Array, percentage: number) => number) {
    this.pick = pick;
    this.win = new Window(n);
    this.sorted = new Float64Array(n);
  }
  step(x: number, percentage: number, commit: boolean) {
    const w = this.win.view(x);
    let v = NaN;
    if (w && !Number.isNaN(percentage)) {
      this.sorted.set(w);
      this.sorted.sort();
      v = this.pick(this.sorted, Math.min(100, Math.max(0, percentage)));
    }
    if (commit) {
      this.win.push(x);
    }
    return v;
  }
}

class PercentRank {
  private readonly win: Window;
  private readonly n: number;
  constructor(n: number) {
    this.n = n;
    this.win = new Window(n + 1);
  }
  step(x: number, commit: boolean) {
    const w = this.win.view(x);
    let v = NaN;
    if (w && !Number.isNaN(x)) {
      let count = 0;
      for (let k = 0; k < this.n; k++) {
        if (w[k] <= x) {
          count++;
        }
      }
      v = (100 * count) / this.n;
    }
    if (commit) {
      this.win.push(x);
    }
    return v;
  }
}

class Correlation {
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
      v = va === 0 || vb === 0 ? NaN : cov / Math.sqrt(va * vb);
    }
    if (commit) {
      this.a.push(x);
      this.b.push(y);
    }
    return v;
  }
}

class LinregOffset {
  private readonly win: Window;
  private readonly n: number;
  private readonly offset: number;
  constructor(n: number, offset: number) {
    this.n = n;
    this.offset = offset;
    this.win = new Window(n);
  }
  step(x: number, commit: boolean) {
    const w = this.win.view(x);
    let v = NaN;
    if (w) {
      const n = this.n;
      let sx = 0;
      let sy = 0;
      let sxy = 0;
      let sxx = 0;
      for (let k = 0; k < n; k++) {
        sx += k;
        sy += w[k];
        sxy += k * w[k];
        sxx += k * k;
      }
      const slope = n === 1 ? 0 : (n * sxy - sx * sy) / (n * sxx - sx * sx);
      const intercept = (sy - slope * sx) / n;
      v = intercept + slope * (n - 1 - this.offset);
    }
    if (commit) {
      this.win.push(x);
    }
    return v;
  }
}

const SWMA = [1 / 6, 2 / 6, 2 / 6, 1 / 6];

interface Running {
  total: Commit<number>;
  close: Commit<number>;
}

function cumulative(value: (rt: Runtime, prevClose: number) => number): BuiltinValue {
  return {
    create: (): Running => ({ total: new Commit(0), close: new Commit(NaN) }),
    call: ((rt: Runtime, s: Running) => {
      const x = value(rt, s.close.committed);
      s.close.settle(rt, rt.bar.close);
      return s.total.settle(rt, s.total.committed + (Number.isNaN(x) ? 0 : x));
    }) as BuiltinValue['call'],
  };
}

export const TA_VALUES: Record<string, BuiltinValue> = {
  tr: {
    create: () => new TrueRange('nan'),
    call: ((rt: Runtime, s: TrueRange) => s.step(rt.bar, rt.commit)) as BuiltinValue['call'],
  },
  obv: cumulative((rt, before) => (Number.isNaN(before) ? NaN : Math.sign(rt.bar.close - before) * rt.bar.volume)),
  accdist: cumulative((rt) => {
    const { high, low, close, volume } = rt.bar;
    return high === low ? 0 : ((2 * close - low - high) / (high - low)) * volume;
  }),
  pvt: cumulative((rt, before) => (Number.isNaN(before) ? NaN : ((rt.bar.close - before) / before) * rt.bar.volume)),
  vwap: {
    create: () => new SessionVwap(),
    call: ((rt: Runtime, s: SessionVwap) => s.step(rt, (rt.bar.high + rt.bar.low + rt.bar.close) / 3, undefined)[0]) as BuiltinValue['call'],
  },
};

class SessionVwap {
  private key = NaN;
  private pv = 0;
  private v = 0;
  private pv2 = 0;

  // Without an anchor each session starts anew. An anchor replaces that: it may run for weeks, or from one bar on.
  step(rt: Runtime, src: number, anchor: boolean | undefined): [number, number] {
    const k = anchor === undefined ? rt.ctx.sessionOf(rt.bar.time) : 0;
    const reset = anchor === true || k !== this.key;
    const vol = rt.bar.volume;
    const pv = (reset ? 0 : this.pv) + src * vol;
    const v = (reset ? 0 : this.v) + vol;
    const pv2 = (reset ? 0 : this.pv2) + src * src * vol;
    if (rt.commit) {
      this.key = k;
      this.pv = pv;
      this.v = v;
      this.pv2 = pv2;
    }
    const mean = v === 0 ? NaN : pv / v;
    return [mean, Math.sqrt(Math.max(0, pv2 / v - mean * mean))];
  }
}

interface DmiState {
  key?: string;
  tr?: TrueRange;
  trS?: Rma;
  plusS?: Rma;
  minusS?: Rma;
  adxS?: Rma;
  prev: Commit<[number, number]>;
}

const percentile = (pick: (sorted: Float64Array, percentage: number) => number) =>
  site(['source', 'length', 'percentage'], (): Keyed<Percentile> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    return keyed(s, String(n), () => new Percentile(n, pick)).step(num(a[0]), num(a[2]), rt.commit);
  });

interface Resizing {
  inner: object;
  past: unknown[];
  n?: number;
  bar?: number;
}

// `rolling` for what has more inputs than one source: the same answer, from what was asked on the last bars.
function catchesUp(b: Builtin): Builtin {
  const at = b.params.indexOf('length');
  const width = b.params.length + 1;
  const make = b.create!;
  const call = b.call as unknown as (a: unknown[], rt: Runtime, s: object) => unknown;
  const caughtUp = (past: unknown[], end: number, n: number, rt: Runtime) => {
    const inner = make();
    const replay = Object.create(rt) as Runtime;
    replay.commit = true;
    const bars = end / width;
    for (let i = Math.max(0, bars - 2 * n); i < bars; i++) {
      const asked = past.slice(i * width, (i + 1) * width);
      replay.bar = asked.pop() as Candle;
      asked[at] = n;
      call(asked, replay, inner);
    }
    return inner;
  };
  return {
    ...b,
    create: (): Resizing => ({ inner: make(), past: [] }),
    call: ((a: unknown[], rt: Runtime, s: Resizing) => {
      const n = length(a[at]);
      const again = rt.commit && s.bar === rt.barIndex;
      const end = again ? s.past.length - width : s.past.length;
      const resized = again || (s.n !== undefined && !Number.isNaN(n) && n !== s.n);
      const inner = resized ? caughtUp(s.past, end, n, rt) : s.inner;
      const v = call(a, rt, inner);
      if (rt.commit) {
        s.past.length = end;
        s.bar = rt.barIndex;
        for (let i = 0; i < width - 1; i++) {
          s.past.push(a[i]);
        }
        s.past.push(rt.bar);
        s.inner = inner;
        s.n = Number.isNaN(n) ? s.n : n;
      }
      return v;
    }) as unknown as Builtin['call'],
  };
}

export const TA: Record<string, Builtin> = {
  sma: lengthKernel((n) => new Sma(n)),
  ema: lengthKernel((n) => new Ema(n)),
  rma: lengthKernel((n) => new Rma(n)),
  wma: lengthKernel((n) => new Wma(n)),
  hma: lengthKernel((n) => new Hma(n)),
  dev: lengthKernel((n) => new MeanDev(n)),
  rsi: lengthKernel((n) => new Rsi(n)),
  median: lengthKernel((n) => new Median(n)),
  percentile_linear_interpolation: percentile(linearRank),
  percentile_nearest_rank: percentile(nearestRank),
  percentrank: lengthKernel((n) => new PercentRank(n)),
  vwma: site(['source', 'length'], (): Keyed<[Sum, Sum]> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    const [pv, v] = keyed(s, String(n), () => [new Sum(n), new Sum(n)] as [Sum, Sum]);
    const x = num(a[0]);
    return pv.step(x * rt.bar.volume, rt.commit) / v.step(Number.isNaN(x) ? NaN : rt.bar.volume, rt.commit);
  }),
  alma: site(['series', 'length', 'offset', 'sigma', 'floor'], (): Keyed<Alma> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    const offset = num(a[2]);
    const sigma = num(a[3]);
    if (Number.isNaN(n) || Number.isNaN(offset) || Number.isNaN(sigma)) {
      return NA;
    }
    return keyed(s, `${n}|${offset}|${sigma}`, () => new Alma(n, offset, sigma)).step(num(a[0]), rt.commit);
  }, { required: 4 }),
  swma: site(['source'], () => new Window(4), (a, rt, w) => {
    const view = w.view(num(a[0]));
    const v = view ? view[0] * SWMA[0] + view[1] * SWMA[1] + view[2] * SWMA[2] + view[3] * SWMA[3] : NA;
    if (rt.commit) {
      w.push(num(a[0]));
    }
    return v;
  }),
  linreg: site(['source', 'length', 'offset'], (): Keyed<Kernel> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    const offset = Math.round(num(a[2]));
    if (Number.isNaN(n)) {
      return NA;
    }
    return keyed(s, `${n}|${offset}`, () => (offset === 0 ? new Linreg(n) : new LinregOffset(n, offset))).step(num(a[0]), rt.commit);
  }, { defaults: [undefined, undefined, 0] }),
  stdev: site(['source', 'length', 'biased'], (): Rolling => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    const v = rolling(s, n, num(a[0]), rt, (k) => new Stdev(k));
    return a[2] === false && n > 1 ? v * Math.sqrt(n / (n - 1)) : v;
  }, { defaults: [undefined, undefined, true] }),
  variance: site(['source', 'length', 'biased'], (): Rolling => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    const v = rolling(s, n, num(a[0]), rt, (k) => new Stdev(k)) ** 2;
    return a[2] === false && n > 1 ? (v * n) / (n - 1) : v;
  }, { defaults: [undefined, undefined, true] }),
  highest: extreme(Highest, 'high'),
  lowest: extreme(Lowest, 'low'),
  highestbars: extremeBars(1, 'high'),
  lowestbars: extremeBars(-1, 'low'),
  change: site(['source', 'length'], (): LagState => ({}), (a, rt, s) => {
    const n = Math.max(0, Math.round(num(a[1])));
    if (typeof a[0] === 'boolean') {
      const before = lagged(a[0] ? 1 : 0, n, rt, s);
      return Number.isNaN(before) ? NA : (a[0] ? 1 : 0) !== before;
    }
    return num(a[0]) - lagged(a[0], n, rt, s);
  }, { defaults: [undefined, 1], required: 1 }),
  mom: site(['source', 'length'], (): LagState => ({}), (a, rt, s) => num(a[0]) - lagged(a[0], Math.round(num(a[1])), rt, s)),
  roc: site(['source', 'length'], (): LagState => ({}), (a, rt, s) => {
    const before = lagged(a[0], Math.round(num(a[1])), rt, s);
    return (100 * (num(a[0]) - before)) / before;
  }),
  tsi: site(['source', 'short_length', 'long_length'], (): Keyed<{ lag: Lag; e: Ema[] }> => ({}), (a, rt, s) => {
    const short = length(a[1]);
    const long = length(a[2]);
    if (Number.isNaN(short) || Number.isNaN(long)) {
      return NA;
    }
    const k = keyed(s, `${short}|${long}`, () => ({ lag: new Lag(1), e: [new Ema(long), new Ema(short), new Ema(long), new Ema(short)] }));
    const x = num(a[0]);
    const pc = x - k.lag.step(x, rt.commit);
    const num_ = k.e[1].step(k.e[0].step(pc, rt.commit), rt.commit);
    const den = k.e[3].step(k.e[2].step(Math.abs(pc), rt.commit), rt.commit);
    return den === 0 ? NA : num_ / den;
  }),
  cci: site(['source', 'length'], (): Keyed<[Sma, MeanDev]> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    const [m, d] = keyed(s, String(n), () => [new Sma(n), new MeanDev(n)] as [Sma, MeanDev]);
    const x = num(a[0]);
    const mean = m.step(x, rt.commit);
    const dev = d.step(x, rt.commit);
    return dev === 0 ? 0 : (x - mean) / (0.015 * dev);
  }),
  cmo: site(['series', 'length'], (): Keyed<{ lag: Lag; up: Sum; down: Sum }> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    const k = keyed(s, String(n), () => ({ lag: new Lag(1), up: new Sum(n), down: new Sum(n) }));
    const x = num(a[0]);
    const m = x - k.lag.step(x, rt.commit);
    const up = k.up.step(Number.isNaN(m) ? NaN : m >= 0 ? m : 0, rt.commit);
    const down = k.down.step(Number.isNaN(m) ? NaN : m >= 0 ? 0 : -m, rt.commit);
    return up + down === 0 ? 0 : (100 * (up - down)) / (up + down);
  }),
  mfi: site(['series', 'length'], (): Keyed<{ lag: Lag; up: Sum; down: Sum }> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    const k = keyed(s, String(n), () => ({ lag: new Lag(1), up: new Sum(n), down: new Sum(n) }));
    const x = num(a[0]);
    const ch = x - k.lag.step(x, rt.commit);
    const vol = rt.bar.volume;
    const up = k.up.step(Number.isNaN(ch) ? NaN : vol * (ch <= 0 ? 0 : x), rt.commit);
    const down = k.down.step(Number.isNaN(ch) ? NaN : vol * (ch >= 0 ? 0 : x), rt.commit);
    return down === 0 ? 100 : 100 - 100 / (1 + up / down);
  }),
  atr: site(['length'], (): Keyed<Atr> => ({}), (a, rt, s) => {
    const n = length(a[0]);
    if (Number.isNaN(n)) {
      return NA;
    }
    return keyed(s, String(n), () => new Atr(n)).step(rt.bar, rt.commit);
  }),
  tr: site(['handle_na'], (): Keyed<TrueRange> => ({}), (a, rt, s) =>
    keyed(s, String(a[0] === true), () => new TrueRange(a[0] === true ? 'range' : 'nan')).step(rt.bar, rt.commit),
  { defaults: [false] }),
  supertrend: site(['factor', 'atrPeriod'], (): Keyed<SuperTrend> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    const factor = num(a[0]);
    if (Number.isNaN(n) || Number.isNaN(factor)) {
      return [NA, NA];
    }
    const { line, dir } = keyed(s, `${factor}|${n}`, () => new SuperTrend(n, factor)).step(rt.bar, rt.commit);
    return [line, dir === 0 ? NA : -dir];
  }),
  sar: site(['start', 'inc', 'max'], (): Keyed<Psar> => ({}), (a, rt, s) =>
    keyed(s, `${a[0]}|${a[1]}|${a[2]}`, () => new Psar(num(a[0]), num(a[1]), num(a[2]))).step(rt.bar, rt.commit),
  ),
  dmi: site(['diLength', 'adxSmoothing'], (): DmiState => ({ prev: new Commit<[number, number]>([NaN, NaN]) }), (a, rt, s) => {
    const di = length(a[0]);
    const adxLen = length(a[1]);
    if (Number.isNaN(di) || Number.isNaN(adxLen)) {
      return [NA, NA, NA];
    }
    if (s.key !== `${di}|${adxLen}`) {
      s.key = `${di}|${adxLen}`;
      s.tr = new TrueRange('nan');
      s.trS = new Rma(di);
      s.plusS = new Rma(di);
      s.minusS = new Rma(di);
      s.adxS = new Rma(adxLen);
    }
    const c = rt.bar;
    const [ph, pl] = s.prev.committed;
    let plusDM = NaN;
    let minusDM = NaN;
    if (!Number.isNaN(ph)) {
      const up = c.high - ph;
      const down = pl - c.low;
      plusDM = up > down && up > 0 ? up : 0;
      minusDM = down > up && down > 0 ? down : 0;
    }
    const tr = s.trS!.step(s.tr!.step(c, rt.commit), rt.commit);
    const sp = s.plusS!.step(plusDM, rt.commit);
    const sm = s.minusS!.step(minusDM, rt.commit);
    const plus = tr > 0 ? (100 * sp) / tr : NaN;
    const minus = tr > 0 ? (100 * sm) / tr : NaN;
    const sum = plus + minus;
    const dx = Number.isNaN(sum) ? NaN : (100 * Math.abs(plus - minus)) / (sum === 0 ? 1 : sum);
    const adx = s.adxS!.step(dx, rt.commit);
    s.prev.settle(rt, [c.high, c.low]);
    return [plus, minus, adx];
  }),
  stoch: site(['source', 'high', 'low', 'length'], (): Keyed<Stoch> => ({}), (a, rt, s) => {
    const n = length(a[3]);
    if (Number.isNaN(n)) {
      return NA;
    }
    return keyed(s, String(n), () => new Stoch(n)).stepBar(num(a[0]), num(a[1]), num(a[2]), rt.commit);
  }),
  bb: site(['series', 'length', 'mult'], (): Keyed<[Sma, Stdev]> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return [NA, NA, NA];
    }
    const [m, d] = keyed(s, String(n), () => [new Sma(n), new Stdev(n)] as [Sma, Stdev]);
    const x = num(a[0]);
    const mid = m.step(x, rt.commit);
    const dev = num(a[2]) * d.step(x, rt.commit);
    return [mid, mid + dev, mid - dev];
  }),
  bbw: site(['series', 'length', 'mult'], (): Keyed<[Sma, Stdev]> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    const [m, d] = keyed(s, String(n), () => [new Sma(n), new Stdev(n)] as [Sma, Stdev]);
    const x = num(a[0]);
    const mid = m.step(x, rt.commit);
    const dev = num(a[2]) * d.step(x, rt.commit);
    return (2 * dev) / mid;
  }),
  kc: site(['series', 'length', 'mult', 'useTrueRange'], (): Keyed<{ mid: Ema; range: Ema; tr: TrueRange }> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return [NA, NA, NA];
    }
    const k = keyed(s, String(n), () => ({ mid: new Ema(n), range: new Ema(n), tr: new TrueRange('nan') }));
    const tr = k.tr.step(rt.bar, rt.commit);
    const r = a[3] === false ? rt.bar.high - rt.bar.low : tr;
    const mid = k.mid.step(num(a[0]), rt.commit);
    const band = num(a[2]) * k.range.step(r, rt.commit);
    return [mid, mid + band, mid - band];
  }, { defaults: [undefined, undefined, undefined, true] }),
  kcw: site(['series', 'length', 'mult', 'useTrueRange'], (): Keyed<{ mid: Ema; range: Ema; tr: TrueRange }> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    const k = keyed(s, String(n), () => ({ mid: new Ema(n), range: new Ema(n), tr: new TrueRange('nan') }));
    const tr = k.tr.step(rt.bar, rt.commit);
    const r = a[3] === false ? rt.bar.high - rt.bar.low : tr;
    const mid = k.mid.step(num(a[0]), rt.commit);
    return (2 * num(a[2]) * k.range.step(r, rt.commit)) / mid;
  }, { defaults: [undefined, undefined, undefined, true] }),
  macd: site(['source', 'fastlen', 'slowlen', 'siglen'], (): Keyed<[Ema, Ema, Ema]> => ({}), (a, rt, s) => {
    const f = length(a[1]);
    const sl = length(a[2]);
    const sg = length(a[3]);
    if (Number.isNaN(f) || Number.isNaN(sl) || Number.isNaN(sg)) {
      return [NA, NA, NA];
    }
    const [fast, slow, signal] = keyed(s, `${f}|${sl}|${sg}`, () => [new Ema(f), new Ema(sl), new Ema(sg)] as [Ema, Ema, Ema]);
    const x = num(a[0]);
    const line = fast.step(x, rt.commit) - slow.step(x, rt.commit);
    const sig = signal.step(line, rt.commit);
    return [line, sig, line - sig];
  }),
  crossover: cross(1),
  crossunder: cross(-1),
  cross: cross(0),
  rising: site(['source', 'length'], (): Keyed<{ lag: Lag; hi: Highest }> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    const k = keyed(s, String(n), () => ({ lag: new Lag(1), hi: new Highest(n) }));
    const x = num(a[0]);
    return x > k.hi.step(k.lag.step(x, rt.commit), rt.commit);
  }),
  falling: site(['source', 'length'], (): Keyed<{ lag: Lag; lo: Lowest }> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    const k = keyed(s, String(n), () => ({ lag: new Lag(1), lo: new Lowest(n) }));
    const x = num(a[0]);
    return x < k.lo.step(k.lag.step(x, rt.commit), rt.commit);
  }),
  cum: site(['source'], () => new Commit(0), (a, rt, s) => {
    const x = num(a[0]);
    return s.settle(rt, s.committed + (Number.isNaN(x) ? 0 : x));
  }),
  barssince: site(['condition'], () => new Commit(NaN), (a, rt, s) =>
    s.settle(rt, truthy(a[0]) ? 0 : Number.isNaN(s.committed) ? NaN : s.committed + 1)),
  valuewhen: site(['condition', 'source', 'occurrence'], () => ({ values: [] as unknown[] }), (a, rt, s) => {
    const n = Math.max(0, Math.round(num(a[2])));
    const hit = truthy(a[0]);
    const v = hit ? (n === 0 ? a[1] : (s.values[s.values.length - n] ?? NA)) : (s.values[s.values.length - 1 - n] ?? NA);
    if (rt.commit && hit) {
      s.values.push(a[1]);
      if (s.values.length > 512) {
        s.values.shift();
      }
    }
    return v;
  }, { defaults: [undefined, undefined, 0] }),
  pivothigh: pivot('high'),
  pivotlow: pivot('low'),
  vwap: site(['source', 'anchor', 'stdev_mult'], () => new SessionVwap(), (a, rt, s) => {
    const src = a[0] === undefined ? (rt.bar.high + rt.bar.low + rt.bar.close) / 3 : num(a[0]);
    const [mean, sd] = s.step(rt, src, a[1] === undefined ? undefined : a[1] === true);
    if (a[2] === undefined) {
      return mean;
    }
    const k = num(a[2]);
    return [mean, mean + k * sd, mean - k * sd];
  }, { required: 0 }),
  correlation: site(['source1', 'source2', 'length'], (): Keyed<Correlation> => ({}), (a, rt, s) => {
    const n = length(a[2]);
    if (Number.isNaN(n)) {
      return NA;
    }
    return keyed(s, String(n), () => new Correlation(n)).step(num(a[0]), num(a[1]), rt.commit);
  }),
  wpr: site(['length'], (): Keyed<[Highest, Lowest]> => ({}), (a, rt, s) => {
    const n = length(a[0]);
    if (Number.isNaN(n)) {
      return NA;
    }
    const [hi, lo] = keyed(s, String(n), () => [new Highest(n), new Lowest(n)] as [Highest, Lowest]);
    const h = hi.step(rt.bar.high, rt.commit);
    const l = lo.step(rt.bar.low, rt.commit);
    return h === l ? NA : (100 * (rt.bar.close - h)) / (h - l);
  }),
  range: site(['source', 'length'], (): Keyed<[Highest, Lowest]> => ({}), (a, rt, s) => {
    const n = length(a[1]);
    if (Number.isNaN(n)) {
      return NA;
    }
    const [hi, lo] = keyed(s, String(n), () => [new Highest(n), new Lowest(n)] as [Highest, Lowest]);
    const x = num(a[0]);
    return hi.step(x, rt.commit) - lo.step(x, rt.commit);
  }),
  max: site(['source'], () => new Commit(NaN), (a, rt, s) => {
    const x = num(a[0]);
    return s.settle(rt, Number.isNaN(s.committed) ? x : Number.isNaN(x) ? s.committed : Math.max(s.committed, x));
  }),
  min: site(['source'], () => new Commit(NaN), (a, rt, s) => {
    const x = num(a[0]);
    return s.settle(rt, Number.isNaN(s.committed) ? x : Number.isNaN(x) ? s.committed : Math.min(s.committed, x));
  }),
};

function pivot(field: 'high' | 'low'): Builtin {
  return site(['source', 'leftbars', 'rightbars'], (): Keyed<Pivot> => ({}), (a, rt, s) => {
    const [src, left, right] =
      a[2] === undefined ? [rt.bar[field], num(a[0]), num(a[1])] : [a[0] === undefined ? rt.bar[field] : num(a[0]), num(a[1]), num(a[2])];
    if (Number.isNaN(left) || Number.isNaN(right)) {
      return NA;
    }
    return keyed(s, `${left}|${right}`, () => new Pivot(Math.round(left), Math.round(right), field)).step(src, rt.commit);
  }, { required: 2 });
}

const RESIZABLE = [
  'percentile_linear_interpolation',
  'percentile_nearest_rank',
  'vwma',
  'alma',
  'linreg',
  'cci',
  'cmo',
  'mfi',
  'atr',
  'stoch',
  'bb',
  'bbw',
  'kc',
  'kcw',
  'rising',
  'falling',
  'correlation',
  'wpr',
  'range',
];
for (const name of RESIZABLE) {
  TA[name] = catchesUp(TA[name]);
}
