import { beforeAll, describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { ChartPatterns, type PatternKind } from './chartPatterns';
import { defaultParams, indicatorById, loadDrawn } from './registry';
import { StudyRunner } from './runner';

const KINDS: PatternKind[] = ['headShoulders', 'double', 'triple', 'triangle', 'wedge', 'flag', 'pennant', 'rectangle'];

// Prices that go in straight lines through these points, `turned` upside down for the falling twin of a pattern.
function walk(points: [bar: number, price: number][], turned = false): Candle[] {
  const out: Candle[] = [];
  for (let k = 1; k < points.length; k++) {
    const [[a, p], [b, q]] = [points[k - 1], points[k]];
    for (let i = a; i < b || (i === b && k === points.length - 1); i++) {
      const price = p + ((q - p) * (i - a)) / (b - a);
      const at = turned ? 400 - price : price;
      out.push({ time: i * 3_600_000, open: at, high: at, low: at, close: at, volume: 1 });
    }
  }
  return out;
}

function find(points: [number, number][], turned = false, emerging = false, kinds = KINDS) {
  const patterns = new ChartPatterns(new Set(kinds));
  walk(points, turned).forEach((c, i) => patterns.step(c, true, i));
  return patterns.patterns(emerging).map((p) => ({ kind: p.kind, flip: p.flip, status: p.status, target: p.brokenAt === null ? null : p.target * p.flip }));
}
const of = (kind: PatternKind, points: [number, number][], turned = false, emerging = false) => find(points, turned, emerging, [kind])[0];

const LEAD: [number, number][] = [[0, 120], [10, 90]];
const DOUBLE: [number, number][] = [...LEAD, [30, 150], [45, 120], [60, 148]];
const SHAPES: { kind: PatternKind; points: [number, number][]; breaks: [number, number]; target: number; reached: number; fails: number }[] = [
  { kind: 'double', points: DOUBLE, breaks: [80, 110], target: 90, reached: 88, fails: 149 },
  { kind: 'triple', points: [...LEAD, [30, 150], [45, 120], [60, 149], [75, 121], [90, 148]], breaks: [110, 110], target: 90, reached: 88, fails: 149 },
  { kind: 'headShoulders', points: [...LEAD, [30, 140], [45, 120], [60, 160], [75, 120], [90, 140]], breaks: [110, 110], target: 80, reached: 78, fails: 141 },
  { kind: 'rectangle', points: [...LEAD, [30, 150], [45, 120], [60, 150], [75, 120]], breaks: [95, 160], target: 180, reached: 182, fails: 119 },
];

describe('chart patterns', () => {
  beforeAll(loadDrawn);

  for (const { kind, points, breaks, target, reached, fails } of SHAPES) {
    for (const turned of [false, true]) {
      const at = (price: number) => (turned ? 400 - price : price);
      const [x] = breaks;
      it(`follows a ${turned ? 'turned-over ' : ''}${kind} from its breakout to its target or its failure`, () => {
        expect(of(kind, [...points, breaks], turned)).toMatchObject({ kind, status: 'Awaiting' });
        expect(of(kind, [...points, breaks], turned).target).toBeCloseTo(at(target), 6);
        expect(of(kind, [...points, breaks, [x + 15, reached]], turned).status).toBe('Reached');
        expect(of(kind, [...points, breaks, [x + 15, fails]], turned).status).toBe('Failed');
      });
    }
  }

  it('finds a triangle between falling highs and rising lows, aiming its base’s height past the breakout', () => {
    const points: [number, number][] = [...LEAD, [20, 160], [40, 110], [60, 150], [80, 120], [100, 140]];
    expect(of('triangle', points.concat([[110, 133]]))).toEqual({ kind: 'triangle', flip: 1, status: 'Awaiting', target: null });
    const up = of('triangle', points.concat([[106, 132], [118, 160]]));
    expect(up.status).toBe('Awaiting');
    expect(up.target).toBeGreaterThan(184);
    expect(up.target).toBeLessThan(195);
    expect(of('triangle', points.concat([[106, 132], [130, 200]])).status).toBe('Reached');
    expect(of('triangle', points.concat([[106, 132], [118, 160], [130, 118]])).status).toBe('Failed');
  });

  it('tells a rising wedge from a falling one, and fails one that breaks the other way', () => {
    const points: [number, number][] = [[0, 130], [10, 100], [30, 140], [50, 120], [70, 148]];
    expect(of('wedge', points.concat([[90, 110]]))).toMatchObject({ flip: 1, status: 'Awaiting' });
    expect(of('wedge', points.concat([[90, 110]]), true)).toMatchObject({ flip: -1, status: 'Awaiting' });
    expect(of('wedge', points.concat([[90, 60]])).status).toBe('Reached');
    expect(of('wedge', points.concat([[80, 141], [100, 190]])).status).toBe('Failed');
  });

  it('finds a flag and a pennant after a pole, aiming the pole’s height past the breakout', () => {
    const pole: [number, number][] = [[0, 120], [10, 100], [30, 200]];
    const flag: [number, number][] = [...pole, [40, 180], [50, 192], [60, 172]];
    const pennant: [number, number][] = [...pole, [40, 170], [50, 192], [60, 178]];
    for (const [kind, points] of [['flag', flag], ['pennant', pennant]] as const) {
      for (const turned of [false, true]) {
        const broke = of(kind, [...points, [80, 220]], turned);
        expect(broke).toMatchObject({ kind, flip: turned ? -1 : 1, status: 'Awaiting' });
        expect(Math.abs(broke.target! - (turned ? 400 - 285 : 285))).toBeLessThan(7);
        expect(of(kind, [...points, [80, 320]], turned).status).toBe('Reached');
        expect(of(kind, [...points, [66, 182], [86, 140]], turned).status).toBe('Failed');
      }
    }
  });

  it('shows a top that hasn’t broken its neckline only when asked for patterns in progress', () => {
    expect(of('double', [...DOUBLE, [70, 130]])).toBeUndefined();
    expect(of('double', [...DOUBLE, [70, 130]], false, true)).toMatchObject({ status: 'Awaiting', target: null });
    expect(of('double', [...DOUBLE, [62, 147]], false, true)).toMatchObject({ status: 'Awaiting', target: null });
  });

  it('sees nothing in tops at different heights, or in a double top the price then rose above', () => {
    expect(of('double', [...LEAD, [30, 150], [45, 120], [60, 140], [80, 110]])).toBeUndefined();
    expect(of('double', [...DOUBLE, [75, 130], [90, 160]], false, true)).toBeUndefined();
  });

  it('keeps one pattern of a kind where two overlap, and none older than 600 bars', () => {
    const twice: [number, number][] = [...DOUBLE, [80, 110], [100, 110.5], [120, 60], [130, 100], [145, 130], [160, 110], [175, 130], [190, 100]];
    const starts = find(twice, false, false, ['double']);
    expect(starts).toHaveLength(2);
    expect(of('double', [...DOUBLE, [80, 88], [600, 88.5]])).toBeDefined();
    expect(of('double', [...DOUBLE, [80, 88], [620, 88.5]])).toBeUndefined();
  });

  it('previews a forming bar without keeping what it did', () => {
    const def = indicatorById('chartpatterns')!;
    const runner = new StudyRunner(def, defaultParams(def), { intervalMs: 3_600_000, sessionOf: () => 0 });
    const candles = walk([...DOUBLE, [80, 110]]);
    runner.reset(candles);
    const texts = () => runner.drawings!.labels.map((l) => l.shape.text);
    const before = structuredClone(texts());
    expect(before).toContain('Double top');
    expect(before.some((t) => t.includes('Awaiting'))).toBe(true);
    runner.tip({ ...candles.at(-1)!, low: 80 });
    expect(texts().some((t) => t.includes('Reached'))).toBe(true);
    runner.tip(candles.at(-1)!);
    expect(texts()).toEqual(before);
  });
});
