import type { Candle } from '../data/types.ts';
import { ZigZag, type SwingPoint } from './zigzag.ts';

// Chart patterns by the rules TradingView's help gives for its auto chart patterns: each is a run of swings between
// 5/5 pivots in the last 600 bars, broken by a close, then followed until it reaches its target or fails. Where the help
// names a tolerance but not its default, the values here are tickr's.
export const PATTERN_BARS = 600;
const PIVOT_LEGS = 10;
const ALIKE = 0.1;
const SHOULDERS_ALIKE = 0.25;
const CHANNEL_ALIKE = 0.2;
const NARROWS_TO = 0.7;
const MAX_ROLLBACK = 0.5;

export type PatternKind = 'headShoulders' | 'double' | 'triple' | 'triangle' | 'wedge' | 'flag' | 'pennant' | 'rectangle';
export type PatternStatus = 'Awaiting' | 'Reached' | 'Failed' | 'Indefinable';

interface Point {
  x: number;
  y: number;
}

type Line = (x: number) => number;

interface Geometry {
  upper: Line | null;
  lower: Line | null;
  // How far the price should go once it breaks out.
  reach: number;
  ways: 'up' | 'down' | 'both';
  // Prices that fail a breakout up and down.
  stopUp: number;
  stopDown: number;
  // Before the breakout, a price past these ends the pattern: above `ceiling` it never was one, below `floor` it failed.
  ceiling?: number;
  floor?: number;
  score: number;
}

// A falling pattern is its rising twin upside down, so prices here are multiplied by `flip`.
export interface FoundPattern extends Geometry {
  kind: PatternKind;
  flip: 1 | -1;
  points: Point[];
  status: PatternStatus;
  brokenAt: number | null;
  target: number;
  side: 1 | -1 | 0;
  endedAt: number | null;
  tentative: boolean;
}

const through = (a: Point, b: Point): Line => (x) => a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
const flat = (y: number): Line => () => y;

function doubleTop([start, first, low, second]: Point[]): Geometry | null {
  const height = Math.max(first.y, second.y) - low.y;
  const apart = Math.abs(first.y - second.y);
  if (start.y > low.y || apart > ALIKE * height) {
    return null;
  }
  return { upper: null, lower: flat(low.y), reach: height, ways: 'down', stopUp: NaN, stopDown: second.y, ceiling: second.y, score: -apart / height };
}

function tripleTop([start, first, low1, second, low2, third]: Point[]): Geometry | null {
  const neck = Math.min(low1.y, low2.y);
  const tops = [first.y, second.y, third.y];
  const height = Math.max(...tops) - neck;
  const apart = Math.max(...tops) - Math.min(...tops);
  if (start.y > neck || apart > ALIKE * height || Math.abs(low1.y - low2.y) > ALIKE * height) {
    return null;
  }
  return { upper: null, lower: flat(neck), reach: height, ways: 'down', stopUp: NaN, stopDown: third.y, ceiling: third.y, score: -apart / height };
}

function headShoulders([start, left, low1, head, low2, right]: Point[]): Geometry | null {
  const neck = through(low1, low2);
  const height = head.y - neck(head.x);
  const [l, r] = [left.y - neck(left.x), right.y - neck(right.x)];
  const taller = Math.max(l, r);
  if (start.y > neck(start.x) || Math.min(l, r) <= 0 || taller > (1 - ALIKE) * height || Math.max(left.y, right.y) >= head.y || Math.abs(l - r) > SHOULDERS_ALIKE * height) {
    return null;
  }
  return { upper: null, lower: neck, reach: height, ways: 'down', stopUp: NaN, stopDown: right.y, ceiling: right.y, score: -Math.abs(l - r) / height };
}

function rectangle([a, b, c, d]: Point[]): Geometry | null {
  const [top, bottom] = [Math.max(a.y, c.y), Math.min(b.y, d.y)];
  const height = top - bottom;
  if (top - Math.min(a.y, c.y) > ALIKE * height || Math.max(b.y, d.y) - bottom > ALIKE * height) {
    return null;
  }
  return { upper: flat(top), lower: flat(bottom), reach: height, ways: 'both', stopUp: d.y, stopDown: c.y, score: d.x - a.x };
}

function triangle([a, b, c, d, e]: Point[]): Geometry | null {
  const [upper, lower] = [through(a, e), through(b, d)];
  const width = (x: number) => upper(x) - lower(x);
  const base = width(a.x);
  const slack = ALIKE * base;
  if (
    !(width(e.x) > 0 && width(e.x) <= NARROWS_TO * base) ||
    Math.abs(c.y - upper(c.x)) > ALIKE * width(c.x) ||
    e.y - a.y > slack ||
    lower(e.x) - lower(a.x) < -slack
  ) {
    return null;
  }
  return { upper, lower, reach: base, ways: 'both', stopUp: d.y, stopDown: e.y, score: e.x - a.x };
}

function risingWedge(points: Point[], startsHigh: boolean): Geometry | null {
  const [highs, lows] = startsHigh ? [[0, 2], [1, 3]] : [[1, 3], [0, 2]];
  const [upper, lower] = [through(points[highs[0]], points[highs[1]]), through(points[lows[0]], points[lows[1]])];
  const [from, to] = [points[0].x, points[3].x];
  const base = upper(from) - lower(from);
  const end = upper(to) - lower(to);
  const slack = ALIKE * base;
  if (!(end > 0 && end <= NARROWS_TO * base) || upper(to) - upper(from) <= slack || lower(to) - lower(from) <= slack) {
    return null;
  }
  return { upper, lower, reach: base, ways: 'down', stopUp: NaN, stopDown: points[highs[1]].y, score: to - from };
}

function bullFlag([start, top, low1, high, low2]: Point[]): Geometry | null {
  const pole = top.y - start.y;
  const upper = through(top, high);
  const depths = [upper(low1.x) - low1.y, upper(low2.x) - low2.y];
  const depth = Math.max(...depths);
  const floor = top.y - MAX_ROLLBACK * pole;
  const off = Math.abs(depths[0] - depths[1]) / depth;
  if (high.y >= top.y || off > CHANNEL_ALIKE || Math.min(low1.y, low2.y) < floor) {
    return null;
  }
  return { upper, lower: (x) => upper(x) - depth, reach: pole, ways: 'up', stopUp: Math.min(low1.y, low2.y), stopDown: NaN, floor, score: -off };
}

function bullPennant([start, top, low1, high, low2]: Point[]): Geometry | null {
  const pole = top.y - start.y;
  if (high.y >= top.y || low2.y <= low1.y || top.y - low1.y > MAX_ROLLBACK * pole) {
    return null;
  }
  return { upper: through(top, high), lower: through(low1, low2), reach: pole, ways: 'up', stopUp: low2.y, stopDown: NaN, score: low2.x - start.x };
}

interface Rule {
  kind: PatternKind;
  size: number;
  // The swing whose close is the first that has to stay inside the lines.
  inside: number;
  // Whether the run starts at a high, before it is turned over; null for a pattern that can start either way.
  startsHigh: boolean | null;
  fit(points: Point[], startsHigh: boolean): Geometry | null;
}

const RULES: Rule[] = [
  { kind: 'headShoulders', size: 6, inside: 1, startsHigh: false, fit: headShoulders },
  { kind: 'double', size: 4, inside: 1, startsHigh: false, fit: doubleTop },
  { kind: 'triple', size: 6, inside: 1, startsHigh: false, fit: tripleTop },
  { kind: 'triangle', size: 5, inside: 0, startsHigh: true, fit: triangle },
  { kind: 'wedge', size: 4, inside: 0, startsHigh: null, fit: risingWedge },
  { kind: 'flag', size: 5, inside: 1, startsHigh: false, fit: bullFlag },
  { kind: 'pennant', size: 5, inside: 1, startsHigh: false, fit: bullPennant },
  { kind: 'rectangle', size: 4, inside: 0, startsHigh: true, fit: rectangle },
];

export class ChartPatterns {
  private readonly zigzag = new ZigZag(PIVOT_LEGS, 0);
  private readonly highs: number[] = [];
  private readonly lows: number[] = [];
  private readonly closes: number[] = [];
  private found: FoundPattern[] = [];
  private shown: FoundPattern[] = [];
  private readonly rules: Rule[];

  constructor(kinds: ReadonlySet<PatternKind>) {
    this.rules = RULES.filter((r) => kinds.has(r.kind));
  }

  get lastBar() {
    return this.highs.length - 1;
  }

  // The forming bar's prices are written over on every tick, and `found` only ever holds what closed bars made of it.
  step(c: Candle, commit: boolean, at: number) {
    this.highs[at] = c.high;
    this.lows[at] = c.low;
    this.closes[at] = c.close;
    const { pivots } = this.zigzag;
    const count = pivots.length;
    const newest = pivots[count - 1];
    this.zigzag.step(c, commit);
    this.shown = this.found.flatMap((p) => this.advance(p, at) ?? []);
    if (!commit) {
      return;
    }
    this.found = this.shown;
    // The newest swing is replaced while the price keeps going its way, and that can make a pattern as well.
    for (let n = count && pivots[count - 1] !== newest ? count : count + 1; n <= pivots.length; n++) {
      const fresh = this.match(pivots, n, at, false);
      if (fresh.length) {
        this.found = [...this.found.filter((p) => p.points[0].x >= at - PATTERN_BARS), ...fresh];
      }
    }
    this.shown = this.found;
  }

  patterns(emerging: boolean): FoundPattern[] {
    const at = this.lastBar;
    const { tip } = this.zigzag;
    const points = this.zigzag.points();
    const forming = emerging && tip ? this.match([...points.slice(-6), tip], Math.min(points.length, 6) + 1, at, true) : [];
    const all = [...this.shown, ...forming].filter(
      (p) => p.points[0].x >= at - PATTERN_BARS && (emerging || p.brokenAt !== null || p.ceiling === undefined),
    );
    return withoutOverlaps(all);
  }

  private match(points: readonly SwingPoint[], n: number, at: number, tentative: boolean) {
    const out: FoundPattern[] = [];
    for (const rule of this.rules) {
      if (n < rule.size) {
        continue;
      }
      const run = points.slice(n - rule.size, n);
      const flips: (1 | -1)[] = rule.startsHigh === null ? [1, -1] : [run[0].high === rule.startsHigh ? 1 : -1];
      for (const flip of flips) {
        const turned = run.map((p) => ({ x: p.index, y: p.price * flip }));
        const fit = rule.fit(turned, run[0].high === (flip === 1));
        if (!fit || !this.staysInside(fit, flip, turned[rule.inside].x, turned[rule.size - 1].x)) {
          continue;
        }
        let p: FoundPattern | null = {
          ...fit, kind: rule.kind, flip, points: turned, status: 'Awaiting', brokenAt: null, target: NaN, side: 0, endedAt: null, tentative,
        };
        for (let i = turned[rule.size - 1].x + 1; p && i <= at; i++) {
          p = this.advance(p, i);
        }
        if (p) {
          out.push(p);
        }
      }
    }
    return out;
  }

  private staysInside({ upper, lower, reach }: Geometry, flip: number, from: number, to: number) {
    // A close can sit on a swing a line goes through, where the two differ by rounding alone.
    const slack = reach * 1e-9;
    for (let i = from; i <= to; i++) {
      const close = this.closes[i] * flip;
      if ((upper && close > upper(i) + slack) || (lower && close < lower(i) - slack)) {
        return false;
      }
    }
    return true;
  }

  // What one more bar makes of a pattern: itself if nothing changed, or null if it never was one.
  private advance(p: FoundPattern, i: number): FoundPattern | null {
    if (p.endedAt !== null) {
      return p;
    }
    const high = p.flip === 1 ? this.highs[i] : -this.lows[i];
    const low = p.flip === 1 ? this.lows[i] : -this.highs[i];
    if (p.side) {
      const reached = p.side === 1 ? high >= p.target : low <= p.target;
      const failed = p.side === 1 ? low < p.stopUp : high > p.stopDown;
      return reached || failed ? { ...p, status: reached && failed ? 'Indefinable' : reached ? 'Reached' : 'Failed', endedAt: i } : p;
    }
    if (p.ceiling !== undefined && high > p.ceiling) {
      return null;
    }
    const close = this.closes[i] * p.flip;
    const up = !!p.upper && close > p.upper(i);
    const down = !!p.lower && close < p.lower(i);
    if (!up && !down) {
      return p.floor !== undefined && low < p.floor ? { ...p, status: 'Failed', endedAt: i } : p;
    }
    if ((up && p.ways === 'down') || (down && p.ways === 'up') || (up && down)) {
      return { ...p, status: 'Failed', endedAt: i };
    }
    const target = up ? p.upper!(i) + p.reach : p.lower!(i) - p.reach;
    const reached = up ? high >= target : low <= target;
    return { ...p, side: up ? 1 : -1, brokenAt: i, target, ...(reached ? { status: 'Reached', endedAt: i } : {}) };
  }
}

const first = (p: FoundPattern) => p.points[0].x;
const last = (p: FoundPattern) => p.points[p.points.length - 1].x;
const rank = (p: FoundPattern) => (p.status === 'Awaiting' ? 2 : p.status === 'Indefinable' ? 0 : 1);

// Of two patterns of a kind over the same bars, the one still awaited stays, or else the better shaped.
function withoutOverlaps(all: FoundPattern[]) {
  const kept: FoundPattern[] = [];
  for (const p of all.sort((a, b) => rank(b) - rank(a) || b.score - a.score || last(b) - last(a))) {
    if (!kept.some((k) => k.kind === p.kind && first(k) < last(p) && first(p) < last(k))) {
      kept.push(p);
    }
  }
  return kept.sort((a, b) => first(a) - first(b) || last(a) - last(b));
}
