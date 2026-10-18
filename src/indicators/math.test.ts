import { describe, expect, it } from 'vitest';
import {
  atr,
  bollinger,
  crossover,
  crossunder,
  dmi,
  donchian,
  ema,
  floorPivots,
  highest,
  lowest,
  macd,
  pivotHigh,
  pivotLow,
  rma,
  rsi,
  sma,
  stochastic,
  supertrend,
  trailingSupertrend,
  trueRange,
  vwap,
} from './math';

const close = (a: number[], b: number[]) => a.forEach((v, i) => (Number.isNaN(b[i]) ? expect(v).toBeNaN() : expect(v).toBeCloseTo(b[i], 6)));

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

  it('matches a naive window scan on random data', () => {
    const v = Array.from({ length: 500 }, () => Math.round(Math.random() * 20));
    const hi = highest(v, 7);
    const lo = lowest(v, 7);
    for (let i = 6; i < v.length; i++) {
      expect(hi[i]).toBe(Math.max(...v.slice(i - 6, i + 1)));
      expect(lo[i]).toBe(Math.min(...v.slice(i - 6, i + 1)));
    }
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

describe('trailingSupertrend', () => {
  const high = [11, 12, 13, 10, 8];
  const low = [9, 10, 11, 6, 6];
  const closes = [10, 11, 12, 7, 7];

  it('ratchets its bands and flips on the previous band, with Wilder ATR', () => {
    // TR 2, 2, 2, 6, 2 (the first bar's range counts); RMA(2): -, 2, 2, 4, 3. Bar 3: hl2 8 − 4 = 4, but the
    // previous close 12 was above the previous lower band 10, so it holds at 10; the close 7 is below it: down.
    const st = trailingSupertrend(high, low, closes, 2, 1);
    close(st.up, [NaN, 9, 10, 10, 4]);
    close(st.dn, [NaN, 13, 13, 12, 10]);
    expect(st.trend).toEqual([1, 1, 1, -1, -1]);
  });

  it('can average true range simply, waiting for a previous close like sma(tr)', () => {
    // TR -, 2, 2, 6, 2; SMA(2): -, -, 2, 4, 4.
    const st = trailingSupertrend(high, low, closes, 2, 1, true);
    close(st.up, [NaN, NaN, 10, 10, 3]);
    close(st.dn, [NaN, NaN, 14, 12, 11]);
    expect(st.trend).toEqual([1, 1, 1, -1, -1]);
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
    for (let i = 11; i < 40; i++) if (st.dir[i] === 1 && st.dir[i - 1] === 1) expect(st.line[i]).toBeGreaterThanOrEqual(st.line[i - 1]);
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

describe('floorPivots', () => {
  it('uses the previous complete session and skips the partial first one', () => {
    const H = 3_600_000;
    const day = 86_400_000;
    const time = [day - 12 * H, day, day + 12 * H, 2 * day, 2 * day + 12 * H];
    const high = [50, 110, 120, 105, 101];
    const low = [40, 90, 95, 99, 98];
    const cls = [45, 100, 115, 100, 100];
    const p = floorPivots(time, high, low, cls, (t) => Math.floor(t / day));
    expect(p.p[1]).toBeNaN();
    // Day 2 uses day 1: H 120, L 90, C 115 → P = 108.333
    expect(p.p[3]).toBeCloseTo(325 / 3);
    expect(p.r1[3]).toBeCloseTo((2 * 325) / 3 - 90);
    expect(p.s1[4]).toBeCloseTo((2 * 325) / 3 - 120);
    expect(p.r2[3]).toBeCloseTo(325 / 3 + 30);
  });
});
