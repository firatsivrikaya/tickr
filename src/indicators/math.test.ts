import { describe, expect, it } from 'vitest';
import {
  beta,
  correlation,
  atr,
  bollinger,
  crossover,
  crossunder,
  dmi,
  donchian,
  ema,
  periodPivots,
  highest,
  lowest,
  macd,
  fractals,
  pivotHigh,
  pivotLow,
  rma,
  rsi,
  sma,
  stochastic,
  supertrend,
  trueRange,
  vwap,
} from './math';

const close = (a: number[], b: number[]) => a.forEach((v, i) => (Number.isNaN(b[i]) ? expect(v).toBeNaN() : expect(v).toBeCloseTo(b[i], 6)));

describe('correlation / beta', () => {
  // Windows of 3: [1,2,3] with [2,4,6] move together exactly; [2,3,4] with [4,6,9] have covariance 5, variances 2 and
  // 38/3.
  const a = [1, 2, 3, 4];
  const b = [2, 4, 6, 9];
  it('correlates over the window and is undefined while it fills', () => {
    const out = correlation(a, b, 3);
    expect(out.slice(0, 2)).toEqual([NaN, NaN]);
    expect(out[2]).toBeCloseTo(1, 12);
    expect(out[3]).toBeCloseTo(5 / Math.sqrt((2 * 38) / 3), 12);
  });
  it('measures beta as covariance over the second series variance', () => {
    const out = beta(a, b, 3);
    expect(out[2]).toBeCloseTo(0.5, 12);
    expect(out[3]).toBeCloseTo(15 / 38, 12);
  });
  it('is undefined against a series that does not move', () => {
    expect(correlation(a, [5, 5, 5, 5], 3)[3]).toBeNaN();
    expect(beta(a, [5, 5, 5, 5], 3)[3]).toBeNaN();
  });
});

describe('sma', () => {
  it('averages a rolling window', () => {
    close(sma([1, 2, 3, 4, 5], 3), [NaN, NaN, 2, 3, 4]);
  });

  it('skips a leading NaN run so it can be chained', () => {
    close(sma([NaN, 2, 4, 6], 2), [NaN, NaN, 3, 5]);
  });
});

describe('rma', () => {
  it("is Wilder's smoothing: (prev × (n−1) + value) / n", () => {
    // seed = (1+2+3)/3 = 2; next = (2*2 + 6)/3 = 10/3
    close(rma([1, 2, 3, 6], 3), [NaN, NaN, 2, 10 / 3]);
  });
});

describe('trueRange / atr', () => {
  it('includes gaps from the previous close', () => {
    close(trueRange([10, 12], [9, 11], [10, 11.5]), [1, 2]);
  });

  it('averages true range with Wilder smoothing', () => {
    const h = [10, 11, 12, 13];
    const l = [9, 10, 11, 12];
    const c = [9.5, 10.5, 11.5, 12.5];
    // TR = 1, 1.5, 1.5, 1.5; seed = (1 + 1.5) / 2 = 1.25; then (1.25 + 1.5) / 2 = 1.375
    close(atr(h, l, c, 2), [NaN, 1.25, 1.375, 1.4375]);
  });
});

describe('highest / lowest / donchian', () => {
  it('tracks rolling extremes', () => {
    close(highest([1, 3, 2, 5, 4], 3), [NaN, NaN, 3, 5, 5]);
    close(lowest([1, 3, 2, 5, 4], 3), [NaN, NaN, 1, 2, 2]);
    const d = donchian([1, 3, 2, 5, 4], [0, 1, 1, 2, 3], 3);
    expect(d.mid[4]).toBeCloseTo((5 + 1) / 2);
  });
});

describe('pivots', () => {
  it('marks strict local extremes on the pivot bar', () => {
    const v = [1, 2, 5, 2, 1, 2, 2, 1];
    expect(pivotHigh(v, 2, 2).map((x) => (Number.isNaN(x) ? 0 : x))).toEqual([0, 0, 5, 0, 0, 0, 0, 0]);
    expect(pivotLow(v, 2, 2)[4]).toBe(1);
    expect(pivotHigh(v, 1, 1)[5]).toBeNaN();
  });
});

describe('fractals', () => {
  it('lets up to four bars just before the fractal equal it, but none after it', () => {
    expect(fractals([1, 2, 5, 3, 1], 2, 'high')[2]).toBe(5);
    const tied = fractals([1, 2, 5, 5, 1, 0], 2, 'high');
    expect(tied[2]).toBeNaN();
    expect(tied[3]).toBe(5);
    expect(fractals([1, 2, 5, 5, 5, 5, 5, 3, 1], 2, 'high')[6]).toBe(5);
    expect(fractals([1, 2, 5, 5, 5, 5, 5, 5, 3, 1], 2, 'high')[7]).toBeNaN();
    expect(fractals([5, 4, 1, 3, 4], 2, 'low')[2]).toBe(1);
  });
});

describe('crossover / crossunder', () => {
  it('fires only on the crossing bar', () => {
    const a = [1, 2, 3, 2, 1];
    const b = [2, 2, 2, 2, 2];
    expect(crossover(a, b)).toEqual([false, false, true, false, false]);
    expect(crossunder(a, b)).toEqual([false, false, false, false, true]);
  });
});

describe('ema', () => {
  it('seeds with the SMA, then smooths', () => {
    // k = 0.5; seed = (1+2+3)/3 = 2; next = 4*0.5 + 2*0.5 = 3; then 5*0.5 + 3*0.5 = 4
    close(ema([1, 2, 3, 4, 5], 3), [NaN, NaN, 2, 3, 4]);
  });

  it('skips a leading NaN run', () => {
    close(ema([NaN, NaN, 2, 4, 6], 2), [NaN, NaN, NaN, 3, 5]);
  });

  it('returns all NaN when there is too little data', () => {
    expect(ema([1, 2], 5).every(Number.isNaN)).toBe(true);
  });
});

describe('bollinger', () => {
  it('uses population standard deviation', () => {
    const b = bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 2);
    expect(b.mid[7]).toBeCloseTo(5);
    expect(b.upper[7]).toBeCloseTo(9);
    expect(b.lower[7]).toBeCloseTo(1);
  });
});

describe('rsi', () => {
  it('is 100 for a strictly rising series and 0 for a falling one', () => {
    const up = Array.from({ length: 30 }, (_, i) => i);
    expect(rsi(up, 14)[29]).toBe(100);
    expect(rsi(up.map((v) => -v), 14)[29]).toBe(0);
  });

  it('matches a hand-computed Wilder value', () => {
    // Gains/losses over 2 periods: +2, -1 → avgGain 1, avgLoss 0.5 → RS 2 → RSI 66.67
    const r = rsi([10, 12, 11], 2);
    expect(r[2]).toBeCloseTo(66.6667, 3);
    // Next change +1: avgGain = (1*1 + 1)/2 = 1, avgLoss = (0.5*1 + 0)/2 = 0.25 → RS 4 → 80
    expect(rsi([10, 12, 11, 12], 2)[3]).toBeCloseTo(80, 6);
  });
});

describe('macd', () => {
  it('is zero for a flat series', () => {
    const m = macd(new Array(60).fill(100), 12, 26, 9);
    expect(m.line[59]).toBeCloseTo(0);
    expect(m.signal[59]).toBeCloseTo(0);
    expect(m.hist[59]).toBeCloseTo(0);
    expect(m.signal[25 + 7]).toBeNaN();
    expect(m.signal[25 + 8]).toBeCloseTo(0);
  });
});

describe('vwap', () => {
  it('weights typical price by volume', () => {
    const v = vwap([3, 6], [1, 2], [2, 4], [1, 3]);
    expect(v[1]).toBeCloseTo(3.5);
  });
});

describe('supertrend', () => {
  it('stays up in a rally and flips down on a crash', () => {
    const up = Array.from({ length: 30 }, (_, i) => 100 + i);
    const down = Array.from({ length: 10 }, (_, i) => 120 - i * 8);
    const closes = [...up, ...down];
    const st = supertrend(
      closes.map((c) => c + 1),
      closes.map((c) => c - 1),
      closes,
      10,
      3,
    );
    expect(st.dir[29]).toBe(1);
    expect(st.line[29]).toBeLessThan(closes[29]);
    expect(st.dir[39]).toBe(-1);
    expect(st.line[39]).toBeGreaterThan(closes[39]);
  });

  it('only ratchets the trailing stop upward during an uptrend', () => {
    const closes = Array.from({ length: 40 }, (_, i) => 100 + i + (i % 3 === 0 ? -1.5 : 0));
    const st = supertrend(
      closes.map((c) => c + 1),
      closes.map((c) => c - 1),
      closes,
      10,
      3,
    );
    for (let i = 11; i < 40; i++) {
      if (st.dir[i] === 1 && st.dir[i - 1] === 1) {
        expect(st.line[i]).toBeGreaterThanOrEqual(st.line[i - 1]);
      }
    }
  });
});

describe('stochastic', () => {
  it('is 100 at the top of the range and smooths %K into %D', () => {
    const c = Array.from({ length: 20 }, (_, i) => i);
    const s = stochastic(c, c, c, 14, 3, 3);
    expect(s.k[19]).toBeCloseTo(100);
    expect(s.d[19]).toBeCloseTo(100);
    expect(s.k[14]).toBeNaN();
    expect(s.k[15]).toBeCloseTo(100);
  });
});

describe('dmi', () => {
  it('shows a strong uptrend as +DI > −DI with high ADX', () => {
    const c = Array.from({ length: 80 }, (_, i) => 100 + i * 2);
    const d = dmi(
      c.map((x) => x + 1),
      c.map((x) => x - 1),
      c,
      14,
    );
    expect(d.plus[79]).toBeGreaterThan(d.minus[79]);
    expect(d.adx[79]).toBeGreaterThan(50);
    expect(d.adx[26]).toBeNaN();
    expect(d.adx[27]).not.toBeNaN();
  });
});

describe('periodPivots', () => {
  const H = 3_600_000;
  const day = 86_400_000;
  // Day 1 opens at 100, ranges 90–120 and closes at 115; day 2 opens at 104.
  const time = [day - 12 * H, day, day + 12 * H, 2 * day, 2 * day + 12 * H];
  const open = [45, 100, 110, 104, 101];
  const high = [50, 110, 120, 105, 101];
  const low = [40, 90, 95, 99, 98];
  const cls = [45, 100, 115, 100, 100];
  const levels = (type: number) => periodPivots(time, open, high, low, cls, (t: number) => Math.floor(t / day), type);
  const p = 325 / 3;

  it('uses the previous complete period and skips the partial first one', () => {
    const traditional = levels(0);
    expect(traditional[1]).toBeNull();
    expect(traditional[3]).toEqual(traditional[4]);
  });

  it.each([
    ['Traditional', 0, [p, 2 * p - 90, 2 * p - 120, p + 30, p - 30, 2 * p - 60, 2 * p - 150, 3 * p - 150, 3 * p - 270, 4 * p - 240, 4 * p - 390]],
    ['Fibonacci', 1, [p, p + 11.46, p - 11.46, p + 18.54, p - 18.54, p + 30, p - 30]],
    ['Woodie', 2, [104.5, 119, 89, 134.5, 74.5, 149, 59, 179, 29]],
    ['Classic', 3, [p, 2 * p - 90, 2 * p - 120, p + 30, p - 30, p + 60, p - 60, p + 90, p - 90]],
    ['DM', 4, [111.25, 132.5, 102.5]],
    ['Camarilla', 5, [p, 117.75, 112.25, 120.5, 109.5, 123.25, 106.75, 131.5, 98.5, (120 / 90) * 115, 115 - ((120 / 90) * 115 - 115)]],
  ] as const)('%s', (_, type, expected) => {
    const got = levels(type)[3]!;
    expected.forEach((v, k) => expect(got[k]).toBeCloseTo(v, 9));
    got.slice(expected.length).forEach((v) => expect(v).toBeNaN());
  });
});
