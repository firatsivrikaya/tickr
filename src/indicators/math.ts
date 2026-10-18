import {
  Atr,
  Cross,
  Dmi,
  Ema,
  FloorPivots,
  Highest,
  Lowest,
  Pivot,
  Rma,
  Rsi,
  Sma,
  Stdev,
  Stoch,
  SuperTrend,
  TrailingSuperTrend,
  TrueRange,
  type Bar,
  type Kernel,
  type PivotLevels,
} from './kernels';

const run = (k: Kernel, values: number[]) => values.map((v) => k.step(v, true));

const bars = (high: number[], low: number[], close: number[]): Bar[] =>
  close.map((c, i) => ({ high: high[i], low: low[i], close: c }));

export const sma = (values: number[], period: number) => run(new Sma(period), values);
export const ema = (values: number[], period: number) => run(new Ema(period), values);
export const rma = (values: number[], period: number) => run(new Rma(period), values);
export const stdev = (values: number[], period: number) => run(new Stdev(period), values);
export const highest = (values: number[], period: number) => run(new Highest(period), values);
export const lowest = (values: number[], period: number) => run(new Lowest(period), values);
export const rsi = (values: number[], period: number) => run(new Rsi(period), values);

export function trueRange(high: number[], low: number[], close: number[]) {
  const k = new TrueRange();
  return bars(high, low, close).map((b) => k.step(b, true));
}

export function atr(high: number[], low: number[], close: number[], period: number) {
  const k = new Atr(period);
  return bars(high, low, close).map((b) => k.step(b, true));
}

export const pivotHigh = (values: number[], left: number, right: number) =>
  pivots(values, new Pivot(left, right, 'high'), right);
export const pivotLow = (values: number[], left: number, right: number) =>
  pivots(values, new Pivot(left, right, 'low'), right);

function pivots(values: number[], k: Pivot, right: number) {
  const out = new Array<number>(values.length).fill(NaN);
  values.forEach((v, i) => {
    const p = k.step(v, true);
    if (!Number.isNaN(p)) out[i - right] = p;
  });
  return out;
}

function crosses(a: number[], b: number[], dir: 1 | -1) {
  const k = new Cross();
  return a.map((v, i) => k.step(v, b[i], true) === dir);
}

export const crossover = (a: number[], b: number[]) => crosses(a, b, 1);
export const crossunder = (a: number[], b: number[]) => crosses(a, b, -1);

export function bollinger(values: number[], period: number, mult: number) {
  const mid = sma(values, period);
  const sd = stdev(values, period);
  return { mid, upper: mid.map((m, i) => m + mult * sd[i]), lower: mid.map((m, i) => m - mult * sd[i]) };
}

export function macd(values: number[], fast: number, slow: number, signalPeriod: number) {
  const f = ema(values, fast);
  const s = ema(values, slow);
  const line = f.map((v, i) => v - s[i]);
  const signal = ema(line, signalPeriod);
  return { line, signal, hist: line.map((v, i) => v - signal[i]) };
}

export function vwap(high: number[], low: number[], close: number[], volume: number[]) {
  let pv = 0;
  let vol = 0;
  return close.map((c, i) => {
    pv += ((high[i] + low[i] + c) / 3) * volume[i];
    vol += volume[i];
    return vol > 0 ? pv / vol : NaN;
  });
}

export function supertrend(high: number[], low: number[], close: number[], period: number, mult: number) {
  const k = new SuperTrend(period, mult);
  const out = bars(high, low, close).map((b) => k.step(b, true));
  return { line: out.map((o) => o.line), dir: out.map((o) => o.dir) };
}

export function trailingSupertrend(high: number[], low: number[], close: number[], period: number, mult: number, simpleAtr = false) {
  const k = new TrailingSuperTrend(period, mult, simpleAtr);
  const out = bars(high, low, close).map((b) => k.step(b, true));
  return { up: out.map((o) => o.up), dn: out.map((o) => o.dn), trend: out.map((o) => o.trend) };
}

export function keltner(high: number[], low: number[], close: number[], period: number, atrPeriod: number, mult: number) {
  const mid = ema(close, period);
  const a = atr(high, low, close, atrPeriod);
  return { mid, upper: mid.map((m, i) => m + mult * a[i]), lower: mid.map((m, i) => m - mult * a[i]) };
}

export function donchian(high: number[], low: number[], period: number) {
  const upper = highest(high, period);
  const lower = lowest(low, period);
  return { upper, lower, mid: upper.map((u, i) => (u + lower[i]) / 2) };
}

export function stochastic(high: number[], low: number[], close: number[], period: number, smoothK: number, smoothD: number) {
  const st = new Stoch(period);
  const k = sma(
    close.map((c, i) => st.stepBar(c, high[i], low[i], true)),
    smoothK,
  );
  return { k, d: sma(k, smoothD) };
}

export function dmi(high: number[], low: number[], close: number[], period: number) {
  const k = new Dmi(period);
  const out = bars(high, low, close).map((b) => k.step(b, true));
  return { plus: out.map((o) => o.plus), minus: out.map((o) => o.minus), adx: out.map((o) => o.adx) };
}

export function floorPivots(
  time: number[],
  high: number[],
  low: number[],
  close: number[],
  sessionOf: (t: number) => number,
) {
  const k = new FloorPivots(sessionOf);
  const out = close.map((c, i) =>
    k.step({ time: time[i], high: high[i], low: low[i], close: c }, true) ? { ...k.levels } : null,
  );
  const pick = (key: keyof PivotLevels) => out.map((o) => (o ? o[key] : NaN));
  return { p: pick('p'), r1: pick('r1'), s1: pick('s1'), r2: pick('r2'), s2: pick('s2'), r3: pick('r3'), s3: pick('s3') };
}
