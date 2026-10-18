const firstDefined = (values: number[]) => values.findIndex((v) => !Number.isNaN(v));

export function sma(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  const start = firstDefined(values);
  if (start < 0) return out;
  let sum = 0;
  for (let i = start; i < values.length; i++) {
    sum += values[i];
    if (i - start >= period) sum -= values[i - period];
    if (i - start >= period - 1) out[i] = sum / period;
  }
  return out;
}

function smooth(values: number[], period: number, alpha: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  const start = firstDefined(values);
  if (start < 0 || values.length - start < period) return out;

  let prev = 0;
  for (let i = start; i < start + period; i++) prev += values[i];
  prev /= period;
  out[start + period - 1] = prev;

  for (let i = start + period; i < values.length; i++) {
    prev = values[i] * alpha + prev * (1 - alpha);
    out[i] = prev;
  }
  return out;
}

export const ema = (values: number[], period: number) => smooth(values, period, 2 / (period + 1));

export const rma = (values: number[], period: number) => smooth(values, period, 1 / period);

export function stdev(values: number[], period: number): number[] {
  const mean = sma(values, period);
  const out = new Array<number>(values.length).fill(NaN);
  for (let i = 0; i < values.length; i++) {
    if (Number.isNaN(mean[i])) continue;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) sq += (values[j] - mean[i]) ** 2;
    out[i] = Math.sqrt(sq / period);
  }
  return out;
}

export function trueRange(high: number[], low: number[], close: number[]): number[] {
  return high.map((h, i) =>
    i === 0 ? h - low[i] : Math.max(h - low[i], Math.abs(h - close[i - 1]), Math.abs(low[i] - close[i - 1])),
  );
}

export const highest = (values: number[], period: number) => rollingExtreme(values, period, (a, b) => a >= b);
export const lowest = (values: number[], period: number) => rollingExtreme(values, period, (a, b) => a <= b);

function rollingExtreme(values: number[], period: number, dominates: (a: number, b: number) => boolean) {
  const out = new Array<number>(values.length).fill(NaN);
  const window = new Int32Array(values.length);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < values.length; i++) {
    while (tail > head && dominates(values[i], values[window[tail - 1]])) tail--;
    window[tail++] = i;
    if (window[head] <= i - period) head++;
    if (i >= period - 1) out[i] = values[window[head]];
  }
  return out;
}

// Values sit on the pivot bar itself, although a pivot is only confirmed `right` bars later.
export function pivotHigh(values: number[], left: number, right: number): number[] {
  return pivots(values, left, right, (a, b) => a > b);
}

export function pivotLow(values: number[], left: number, right: number): number[] {
  return pivots(values, left, right, (a, b) => a < b);
}

function pivots(values: number[], left: number, right: number, beats: (a: number, b: number) => boolean) {
  const out = new Array<number>(values.length).fill(NaN);
  for (let i = left; i < values.length - right; i++) {
    let ok = true;
    for (let j = i - left; j <= i + right && ok; j++) if (j !== i && !beats(values[i], values[j])) ok = false;
    if (ok) out[i] = values[i];
  }
  return out;
}

export function crossover(a: number[], b: number[]): boolean[] {
  return a.map((v, i) => i > 0 && a[i - 1] <= b[i - 1] && v > b[i]);
}

export const crossunder = (a: number[], b: number[]) => crossover(b, a);

export function bollinger(values: number[], period: number, mult: number) {
  const mid = sma(values, period);
  const sd = stdev(values, period);
  return {
    mid,
    upper: mid.map((m, i) => m + mult * sd[i]),
    lower: mid.map((m, i) => m - mult * sd[i]),
  };
}

export function rsi(values: number[], period: number): number[] {
  const change = values.map((v, i) => (i === 0 ? NaN : v - values[i - 1]));
  const gain = rma(
    change.map((d) => (Number.isNaN(d) ? NaN : Math.max(d, 0))),
    period,
  );
  const loss = rma(
    change.map((d) => (Number.isNaN(d) ? NaN : Math.max(-d, 0))),
    period,
  );
  return gain.map((g, i) => {
    const l = loss[i];
    if (Number.isNaN(g)) return NaN;
    if (l === 0) return g === 0 ? 50 : 100;
    return 100 - 100 / (1 + g / l);
  });
}

export function macd(values: number[], fast: number, slow: number, signalPeriod: number) {
  const f = ema(values, fast);
  const s = ema(values, slow);
  const line = f.map((v, i) => v - s[i]);
  const signal = ema(line, signalPeriod);
  const hist = line.map((v, i) => v - signal[i]);
  return { line, signal, hist };
}

export function vwap(high: number[], low: number[], close: number[], volume: number[]): number[] {
  const out = new Array<number>(close.length).fill(NaN);
  let pv = 0;
  let vol = 0;
  for (let i = 0; i < close.length; i++) {
    pv += ((high[i] + low[i] + close[i]) / 3) * volume[i];
    vol += volume[i];
    out[i] = vol > 0 ? pv / vol : NaN;
  }
  return out;
}

export const atr = (high: number[], low: number[], close: number[], period: number) =>
  rma(trueRange(high, low, close), period);

export function supertrend(high: number[], low: number[], close: number[], period: number, mult: number) {
  const a = atr(high, low, close, period);
  const n = close.length;
  const line = new Array<number>(n).fill(NaN);
  const dir = new Array<number>(n).fill(0);
  let upper = NaN;
  let lower = NaN;
  let trend = 1;
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(a[i])) continue;
    const mid = (high[i] + low[i]) / 2;
    const basicUpper = mid + mult * a[i];
    const basicLower = mid - mult * a[i];
    if (Number.isNaN(upper)) {
      upper = basicUpper;
      lower = basicLower;
    } else {
      upper = basicUpper < upper || close[i - 1] > upper ? basicUpper : upper;
      lower = basicLower > lower || close[i - 1] < lower ? basicLower : lower;
    }
    if (trend === -1 && close[i] > upper) trend = 1;
    else if (trend === 1 && close[i] < lower) trend = -1;
    dir[i] = trend;
    line[i] = trend === 1 ? lower : upper;
  }
  return { line, dir };
}

export function keltner(high: number[], low: number[], close: number[], period: number, atrPeriod: number, mult: number) {
  const mid = ema(close, period);
  const a = atr(high, low, close, atrPeriod);
  return {
    mid,
    upper: mid.map((m, i) => m + mult * a[i]),
    lower: mid.map((m, i) => m - mult * a[i]),
  };
}

export function donchian(high: number[], low: number[], period: number) {
  const upper = highest(high, period);
  const lower = lowest(low, period);
  return { upper, lower, mid: upper.map((u, i) => (u + lower[i]) / 2) };
}

export function stochastic(high: number[], low: number[], close: number[], period: number, smoothK: number, smoothD: number) {
  const hh = highest(high, period);
  const ll = lowest(low, period);
  const raw = close.map((c, i) => {
    if (Number.isNaN(hh[i])) return NaN;
    const range = hh[i] - ll[i];
    return range === 0 ? 50 : (100 * (c - ll[i])) / range;
  });
  const k = sma(raw, smoothK);
  return { k, d: sma(k, smoothD) };
}

export function dmi(high: number[], low: number[], close: number[], period: number) {
  const n = close.length;
  const plusDM = new Array<number>(n).fill(NaN);
  const minusDM = new Array<number>(n).fill(NaN);
  for (let i = 1; i < n; i++) {
    const up = high[i] - high[i - 1];
    const down = low[i - 1] - low[i];
    plusDM[i] = up > down && up > 0 ? up : 0;
    minusDM[i] = down > up && down > 0 ? down : 0;
  }
  const tr = trueRange(high, low, close);
  tr[0] = NaN; // align with the DM series, which start on bar 1
  const smoothTr = rma(tr, period);
  const sPlus = rma(plusDM, period);
  const sMinus = rma(minusDM, period);
  const plus = sPlus.map((v, i) => (smoothTr[i] > 0 ? (100 * v) / smoothTr[i] : NaN));
  const minus = sMinus.map((v, i) => (smoothTr[i] > 0 ? (100 * v) / smoothTr[i] : NaN));
  const dx = plus.map((p, i) => {
    const sum = p + minus[i];
    return Number.isNaN(sum) ? NaN : (100 * Math.abs(p - minus[i])) / (sum === 0 ? 1 : sum);
  });
  return { plus, minus, adx: rma(dx, period) };
}

export function floorPivots(
  time: number[],
  high: number[],
  low: number[],
  close: number[],
  periodKey: (t: number) => number,
) {
  const n = close.length;
  const blank = () => new Array<number>(n).fill(NaN);
  const out = { p: blank(), r1: blank(), s1: blank(), r2: blank(), s2: blank(), r3: blank(), s3: blank() };

  let key = periodKey(time[0]);
  let partial = true; // the first loaded period is usually cut off, so it can't seed levels
  let cur = { h: -Infinity, l: Infinity, c: NaN };
  let prev: typeof cur | null = null;
  for (let i = 0; i < n; i++) {
    const k = periodKey(time[i]);
    if (k !== key) {
      prev = partial ? null : cur;
      partial = false;
      key = k;
      cur = { h: -Infinity, l: Infinity, c: NaN };
    }
    cur.h = Math.max(cur.h, high[i]);
    cur.l = Math.min(cur.l, low[i]);
    cur.c = close[i];
    if (!prev) continue;

    const p = (prev.h + prev.l + prev.c) / 3;
    out.p[i] = p;
    out.r1[i] = 2 * p - prev.l;
    out.s1[i] = 2 * p - prev.h;
    out.r2[i] = p + (prev.h - prev.l);
    out.s2[i] = p - (prev.h - prev.l);
    out.r3[i] = prev.h + 2 * (p - prev.l);
    out.s3[i] = prev.l - 2 * (prev.h - p);
  }
  return out;
}
