import { describe, expect, it } from 'vitest';
import {
  BarsSinceExtreme,
  Highest,
  Kama,
  Lag,
  Linreg,
  Lowest,
  MeanDev,
  Psar,
  Stdev,
  Sum,
  Wma,
  type Bar,
  type Kernel,
} from './kernels';

function walk(n: number, start: number, step: number, seed = 3) {
  let s = seed;
  const rand = () => (s = (s * 16807) % 2147483647) / 2147483647;
  let v = start;
  return Array.from({ length: n }, () => (v += (rand() - 0.5) * step));
}

const tail = (h: number[], n: number) => h.slice(h.length - n);
const mean = (w: number[]) => w.reduce((a, b) => a + b, 0) / w.length;

function expectNear(actual: number, expected: number, rel: number) {
  if (Number.isNaN(expected)) return expect(actual).toBeNaN();
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(rel * Math.max(1, Math.abs(expected)));
}

function check(make: () => Kernel, naive: (history: number[]) => number, data: number[], rel = 0) {
  const k = make();
  const history: number[] = [];
  data.forEach((x, i) => {
    const probe = x + (i % 3 === 0 ? 37.5 : -12.25);
    expectNear(k.step(probe, false), naive([...history, probe]), rel);
    history.push(x);
    expectNear(k.step(x, true), naive(history), rel);
  });
}

const window = (p: number, f: (w: number[]) => number) => (h: number[]) => (h.length < p ? NaN : f(tail(h, p)));

describe('streaming kernels match naive window scans, with interleaved previews', () => {
  const prices = walk(1300, 80_000, 60);

  it('Highest / Lowest', () => {
    check(() => new Highest(14), window(14, (w) => Math.max(...w)), prices);
    check(() => new Lowest(52), window(52, (w) => Math.min(...w)), prices);
  });

  it('BarsSinceExtreme prefers the latest of tied extremes', () => {
    const since = (dir: 1 | -1) =>
      window(15, (w) => {
        let at = 0;
        w.forEach((v, j) => {
          if (dir * v >= dir * w[at]) at = j;
        });
        return w.length - 1 - at;
      });
    const ties = prices.map((v) => Math.round(v / 50) * 50);
    check(() => new BarsSinceExtreme(15, 1), since(1), ties);
    check(() => new BarsSinceExtreme(15, -1), since(-1), ties);
  });

  it('Wma, Stdev and Linreg stay precise on large prices across resyncs', () => {
    check(
      () => new Wma(20),
      window(20, (w) => w.reduce((a, v, j) => a + v * (j + 1), 0) / 210),
      prices,
      1e-11,
    );
    check(
      () => new Stdev(20),
      window(20, (w) => Math.sqrt(mean(w.map((v) => (v - mean(w)) ** 2)))),
      prices,
      1e-10,
    );
    check(
      () => new Linreg(25),
      window(25, (w) => {
        const xm = (w.length - 1) / 2;
        const ym = mean(w);
        const slope = w.reduce((a, v, j) => a + (j - xm) * (v - ym), 0) / w.reduce((a, _, j) => a + (j - xm) ** 2, 0);
        return ym + slope * (w.length - 1 - xm);
      }),
      prices,
      1e-10,
    );
  });

  it('Stdev of a flat series is exactly zero', () => {
    const k = new Stdev(10);
    let v = NaN;
    for (let i = 0; i < 30; i++) v = k.step(81_234.5, true);
    expect(v).toBe(0);
  });

  it('Sum, Lag and MeanDev', () => {
    check(() => new Sum(30), window(30, (w) => w.reduce((a, b) => a + b, 0)), prices, 1e-12);
    check(() => new Lag(9), (h) => (h.length > 9 ? h[h.length - 10] : NaN), prices);
    check(() => new Lag(0), (h) => h[h.length - 1], prices);
    check(() => new MeanDev(20), window(20, (w) => mean(w.map((v) => Math.abs(v - mean(w))))), prices, 1e-9);
  });

  it('Kama follows the efficiency-ratio recursion', () => {
    const naive = (h: number[]) => {
      const fast = 2 / 3;
      const slow = 2 / 31;
      let prev = NaN;
      for (let i = 10; i < h.length; i++) {
        let noise = 0;
        for (let j = i - 9; j <= i; j++) noise += Math.abs(h[j] - h[j - 1]);
        const er = noise === 0 ? 0 : Math.abs(h[i] - h[i - 10]) / noise;
        const sc = (er * (fast - slow) + slow) ** 2;
        const base = Number.isNaN(prev) ? h[i - 1] : prev;
        prev = base + sc * (h[i] - base);
      }
      return prev;
    };
    check(() => new Kama(10, 2, 30), naive, prices.slice(0, 400), 1e-9);
  });
});

describe('Psar', () => {
  function reference(bars: Bar[], start: number, inc: number, max: number) {
    const out: number[] = [];
    let [below, sar, ep, af] = [true, NaN, NaN, 0];
    bars.forEach((c, n) => {
      if (n === 0) return out.push(NaN);
      const [p1, p2] = [bars[n - 1], bars[n - 2]];
      let flipped = false;
      if (n === 1) {
        below = c.close > p1.close;
        ep = below ? c.high : c.low;
        sar = below ? p1.low : p1.high;
        af = start;
        flipped = true;
      }
      sar += af * (ep - sar);
      if (below && sar > c.low) [flipped, below, sar, ep, af] = [true, false, Math.max(c.high, ep), c.low, start];
      else if (!below && sar < c.high) [flipped, below, sar, ep, af] = [true, true, Math.min(c.low, ep), c.high, start];
      if (!flipped && below && c.high > ep) [ep, af] = [c.high, Math.min(af + inc, max)];
      if (!flipped && !below && c.low < ep) [ep, af] = [c.low, Math.min(af + inc, max)];
      sar = below ? Math.min(sar, p1.low, (p2 ?? p1).low) : Math.max(sar, p1.high, (p2 ?? p1).high);
      out.push(sar);
    });
    return out;
  }

  it('matches the reference Wilder algorithm, including through previews', () => {
    const closes = walk(600, 100, 4);
    const bars = closes.map((close, i) => ({ close, high: close + 1 + (i % 5), low: close - 1 - (i % 3) }));
    const expected = reference(bars, 0.02, 0.02, 0.2);
    const k = new Psar(0.02, 0.02, 0.2);
    bars.forEach((b, i) => {
      k.step({ ...b, close: b.close + 3 }, false);
      expectNear(k.step(b, true), expected[i], 0);
    });
  });
});
