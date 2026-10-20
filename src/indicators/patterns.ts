import type { Candle } from '../data/types.ts';

// Candlestick patterns as TA-Lib defines them (its CDL* functions, BSD licence): "short", "long" and "near" are
// measured against the average of the candles just before, so they adapt to the market's volatility.

export type PatternGroup = 'doji' | 'engulfing' | 'harami' | 'hammer' | 'inverted' | 'stars' | 'piercing';

export interface PatternHit {
  name: string;
  // 1 bullish, -1 bearish, 0 neither (a doji).
  side: 1 | -1 | 0;
}

const body = (c: Candle) => Math.abs(c.close - c.open);
const top = (c: Candle) => Math.max(c.open, c.close);
const bottom = (c: Candle) => Math.min(c.open, c.close);
const upper = (c: Candle) => c.high - top(c);
const lower = (c: Candle) => bottom(c) - c.low;
const span = (c: Candle) => c.high - c.low;
const color = (c: Candle) => (c.close >= c.open ? 1 : -1);

// The candles each pattern needs before its own bars, as TA-Lib's lookbacks count them.
const AVERAGED = 10;
const HISTORY = AVERAGED + 3;

export class CandlePatterns {
  private readonly bars: Candle[] = [];
  private count = 0;
  private readonly groups: ReadonlySet<PatternGroup>;

  constructor(groups: Iterable<PatternGroup>) {
    this.groups = new Set(groups);
  }

  step(c: Candle, commit: boolean): PatternHit[] {
    const i = this.count;
    const at = (k: number) => (k === 0 ? c : this.bars[this.bars.length - k]);
    // TA-Lib's candle averages: the `period` candles before candle k, times `factor`; a period of 0 means candle k itself.
    const avg = (range: (c: Candle) => number, period: number, factor: number, k: number) => {
      if (period === 0) {
        return factor * range(at(k));
      }
      let sum = 0;
      for (let j = k + 1; j <= k + period; j++) {
        sum += range(at(j));
      }
      return (factor * sum) / period;
    };
    const bodyShort = (k: number) => avg(body, 10, 1, k);
    const bodyLong = (k: number) => avg(body, 10, 1, k);
    const veryShortShadow = (k: number) => avg(span, 10, 0.1, k);
    const near = (k: number) => avg(span, 5, 0.2, k);
    const out: PatternHit[] = [];
    const has = (g: PatternGroup) => this.groups.has(g);
    const [c0, c1, c2] = [c, at(1), at(2)];

    if (has('doji') && i >= 10 && body(c0) <= avg(span, 10, 0.1, 0)) {
      out.push({ name: 'Doji', side: 0 });
    }
    if (has('engulfing') && i >= 2) {
      const bull =
        color(c0) === 1 && color(c1) === -1 &&
        ((c0.close >= c1.open && c0.open < c1.close) || (c0.close > c1.open && c0.open <= c1.close));
      const bear =
        color(c0) === -1 && color(c1) === 1 &&
        ((c0.open >= c1.close && c0.close < c1.open) || (c0.open > c1.close && c0.close <= c1.open));
      if (bull || bear) {
        out.push({ name: 'Engulfing', side: bull ? 1 : -1 });
      }
    }
    if (has('harami') && i >= 11 && body(c1) > bodyLong(1) && body(c0) <= bodyShort(0) && top(c0) <= top(c1) && bottom(c0) >= bottom(c1)) {
      out.push({ name: 'Harami', side: color(c1) === 1 ? -1 : 1 });
    }
    if (i >= 11) {
      const small = body(c0) < bodyShort(0);
      if (has('hammer') && small && lower(c0) > body(c0) && upper(c0) < veryShortShadow(0)) {
        if (bottom(c0) <= c1.low + near(1)) {
          out.push({ name: 'Hammer', side: 1 });
        }
        if (bottom(c0) >= c1.high - near(1)) {
          out.push({ name: 'Hanging man', side: -1 });
        }
      }
      if (has('inverted') && small && upper(c0) > body(c0) && lower(c0) < veryShortShadow(0)) {
        if (top(c0) < bottom(c1)) {
          out.push({ name: 'Inverted hammer', side: 1 });
        }
        if (bottom(c0) > top(c1)) {
          out.push({ name: 'Shooting star', side: -1 });
        }
      }
    }
    if (has('stars') && i >= 12 && body(c2) > bodyLong(2) && body(c1) <= bodyShort(1) && body(c0) > bodyShort(0)) {
      if (color(c2) === -1 && top(c1) < bottom(c2) && color(c0) === 1 && c0.close > c2.close + body(c2) * 0.3) {
        out.push({ name: 'Morning star', side: 1 });
      }
      if (color(c2) === 1 && bottom(c1) > top(c2) && color(c0) === -1 && c0.close < c2.close - body(c2) * 0.3) {
        out.push({ name: 'Evening star', side: -1 });
      }
    }
    if (has('piercing') && i >= 11 && body(c1) > bodyLong(1)) {
      if (color(c1) === -1 && color(c0) === 1 && body(c0) > bodyLong(0) && c0.open < c1.low && c0.close < c1.open && c0.close > c1.close + body(c1) * 0.5) {
        out.push({ name: 'Piercing', side: 1 });
      }
      if (color(c1) === 1 && color(c0) === -1 && c0.open > c1.high && c0.close > c1.open && c0.close < c1.close - body(c1) * 0.5) {
        out.push({ name: 'Dark cloud', side: -1 });
      }
    }

    if (commit) {
      this.bars.push(c);
      if (this.bars.length > HISTORY) {
        this.bars.shift();
      }
      this.count++;
    }
    return out;
  }
}
