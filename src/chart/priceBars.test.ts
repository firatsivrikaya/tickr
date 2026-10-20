import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { Renko } from './renko';
import { Kagi, LineBreak, PointFigure, RangeBars, type BarBuilder } from './priceBars';

const H = 3_600_000;
const candle = (i: number, open: number, close: number, high = Math.max(open, close), low = Math.min(open, close)): Candle => ({
  time: i * H,
  open,
  high,
  low,
  close,
  volume: 1,
});
const fromCloses = (closes: number[]) => closes.map((c, i) => candle(i, i ? closes[i - 1] : c, c));
const build = (b: BarBuilder, candles: Candle[]) => {
  const out: Candle[] = [];
  for (const c of candles) {
    b.step(c, true, out);
  }
  return out;
};
const oc = (bars: Candle[]) => bars.map((b) => [b.open, b.close]);

describe('line break', () => {
  it('extends on new closes past the last line and reverses past the last three', () => {
    const lines = build(new LineBreak(3), [candle(0, 10, 11), ...fromCloses([11, 12, 13, 12.5, 11.5, 10.5, 9]).slice(1).map((c, i) => ({ ...c, time: (i + 1) * H }))]);
    expect(oc(lines)).toEqual([
      [10, 11],
      [11, 12],
      [12, 13],
      [12, 9],
    ]);
  });
});

describe('range bars', () => {
  it('cuts each bar at exactly the box and starts the next where it closed', () => {
    const out: Candle[] = [];
    const b = new RangeBars(2);
    b.step(candle(0, 100, 104, 105, 99), false, out);
    expect(out.map((x) => [x.open, x.high, x.low, x.close])).toEqual([
      [100, 101, 99, 101],
      [101, 103, 101, 103],
      [103, 105, 103, 104],
    ]);
    expect(out.map((x) => x.time)).toEqual([0, 1, 2]);
  });
});

describe('Kagi', () => {
  it('runs on in one direction and turns after a reversal of the box', () => {
    const out = build(new Kagi(2), fromCloses([10, 11, 13, 12, 10, 9, 11.5]));
    expect(oc(out)).toEqual([
      [10, 13],
      [13, 9],
    ]);
    const preview: Candle[] = [];
    const k = new Kagi(2);
    for (const c of fromCloses([10, 11, 13, 12, 10, 9, 11.5])) {
      k.step(c, true, []);
    }
    k.step(candle(7, 11.5, 12), false, preview);
    expect(oc(preview)).toEqual([[9, 12]]);
  });
});

describe('Point & Figure', () => {
  it('stacks X and O columns and turns after three boxes the other way', () => {
    const pf = new PointFigure(1, 3);
    const out = build(pf, fromCloses([100, 101.2, 103.5, 102, 101, 99.4, 98.7, 102.1]));
    expect(oc(out)).toEqual([[100, 103]]);
    const forming: Candle[] = [];
    pf.step(candle(8, 102.1, 102.5), false, forming);
    expect(oc(forming)).toEqual([[102, 99]]);
    const turned: Candle[] = [];
    pf.step(candle(8, 102.1, 103.4), false, turned);
    expect(oc(turned)).toEqual([
      [102, 99],
      [100, 103],
    ]);
  });
});

describe('every builder', () => {
  let s = 3;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  let price = 100;
  const candles = Array.from({ length: 400 }, (_, i) => {
    const open = price;
    price = Math.max(5, price + (rand() - 0.5) * 6);
    return candle(i, open, price, Math.max(open, price) + rand() * 2, Math.min(open, price) - rand() * 2);
  });
  const makers: [string, () => BarBuilder][] = [
    ['renko', () => new Renko(2)],
    ['line break', () => new LineBreak(3)],
    ['range', () => new RangeBars(3)],
    ['kagi', () => new Kagi(3)],
    ['pnf', () => new PointFigure(1.5)],
  ];
  it.each(makers)('%s: previews never change what later closes build, and bars stay in time order', (_, make) => {
    const plain = build(make(), candles);
    const b = make();
    const out: Candle[] = [];
    for (const c of candles) {
      b.step({ ...c, close: c.open }, false, []);
      b.step(c, false, []);
      b.step(c, true, out);
    }
    expect(out).toEqual(plain);
    for (let i = 1; i < out.length; i++) {
      expect(out[i].time).toBeGreaterThan(out[i - 1].time);
    }
  });
});
