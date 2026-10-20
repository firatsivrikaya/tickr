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
  if (Number.isNaN(expected)) {
    return expect(actual).toBeNaN();
  }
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
          if (dir * v >= dir * w[at]) {
            at = j;
          }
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
    for (let i = 0; i < 30; i++) {
      v = k.step(81_234.5, true);
    }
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
        for (let j = i - 9; j <= i; j++) {
          noise += Math.abs(h[j] - h[j - 1]);
        }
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
    const out: number[] = [NaN];
    const down = bars[0].low - bars[1].low;
    let long = !(down > 0 && down > bars[1].high - bars[0].high);
    let ep = long ? bars[1].high : bars[1].low;
    let sar = long ? bars[0].low : bars[0].high;
    let af = start;
    for (let n = 1; n < bars.length; n++) {
      const [c, p] = [bars[n], n === 1 ? bars[n] : bars[n - 1]];
      const reverses = long ? c.low <= sar : c.high >= sar;
      if (reverses) {
        sar = long ? Math.max(ep, p.high, c.high) : Math.min(ep, p.low, c.low);
        long = !long;
        out.push(sar);
        ep = long ? c.high : c.low;
        af = start;
      } else {
        out.push(sar);
        if (long ? c.high > ep : c.low < ep) {
          ep = long ? c.high : c.low;
          af = Math.min(af + inc, max);
        }
      }
      sar += af * (ep - sar);
      sar = long ? Math.min(sar, p.low, c.low) : Math.max(sar, p.high, c.high);
    }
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
