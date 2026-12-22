import type { Alert, AlertLine, AlertTerm } from './alerts';
import { fibExtPrice, fibName, fibOf, fibPrice, isPosition, lineEnds, type Drawing } from './chart/drawings';

export type LineShape = Pick<AlertLine, 't1' | 'p1' | 't2' | 'p2' | 'reach' | 'offset'>;

export interface AlertTarget {
  part?: string;
  label: string;
  shape: LineShape;
}

const DAY = 86_400_000;

const level = (from: number, price: number): LineShape => ({ t1: from, p1: price, t2: from + DAY, p2: price, reach: 'ray' });

const TWO_POINT_LINES: Partial<Record<Drawing['kind'], string>> = {
  trend: 'trend line',
  ray: 'ray',
  extended: 'extended line',
  arrow: 'arrow',
};

const fibLevels = (d: Drawing) => [...new Map(fibOf(d).shown.map((l) => [fibName(l.value), l.value])).values()];

export function alertTargets(d: Drawing): AlertTarget[] {
  if (d.kind === 'hline') {
    return [{ label: 'horizontal line', shape: { ...level(0, d.price), reach: 'extended' } }];
  }
  if (d.kind === 'hray') {
    return [{ label: 'horizontal ray', shape: level(d.time, d.price) }];
  }
  if (isPosition(d)) {
    return [
      { part: 'target', label: 'target', shape: level(d.start, d.target) },
      { part: 'stop', label: 'stop', shape: level(d.start, d.stop) },
      { part: 'entry', label: 'entry', shape: level(d.start, d.entry) },
    ];
  }
  if (d.kind === 'pitchfork') {
    const mid = { t: (d.t2 + d.t3) / 2, p: (d.p2 + d.p3) / 2 };
    if (mid.t === d.t1) {
      return [];
    }
    return [{ label: 'pitchfork median', shape: { t1: d.t1, p1: d.p1, t2: mid.t, p2: mid.p, reach: 'ray' } }];
  }
  if (d.kind === 'fibext') {
    return fibLevels(d).map((l) => ({ part: `fib:${fibName(l)}`, label: `fib extension ${fibName(l)}`, shape: level(d.t3, fibExtPrice(d, l)) }));
  }
  if ((d.kind === 'infoline' || d.kind === 'trendangle') && d.points[0] !== d.points[2]) {
    const [t1, p1, t2, p2] = d.points;
    return [{ label: d.kind === 'infoline' ? 'info line' : 'trend angle', shape: { t1, p1, t2, p2, reach: 'segment' } }];
  }
  if (d.kind === 'crossline') {
    return [{ label: 'cross line', shape: { ...level(0, d.points[1]), reach: 'extended' } }];
  }
  if (!('t1' in d) || 't3' in d) {
    return [];
  }
  const from = Math.min(d.t1, d.t2);
  if (d.kind === 'fib') {
    return fibLevels(d).map((l) => ({ part: `fib:${fibName(l)}`, label: `fib ${fibName(l)}`, shape: level(from, fibPrice(d, l)) }));
  }
  if (d.kind === 'rect' || d.kind === 'pricerange') {
    const [lo, hi] = d.p1 < d.p2 ? [d.p1, d.p2] : [d.p2, d.p1];
    return [{ label: d.kind === 'rect' ? 'rectangle' : 'price range', shape: { ...level(from, lo), offset: hi - lo } }];
  }
  if (d.kind === 'channel') {
    return [{ label: 'channel', shape: { t1: d.t1, p1: d.p1, t2: d.t2, p2: d.p2, reach: 'segment', offset: d.offset ?? 0 } }];
  }
  const label = TWO_POINT_LINES[d.kind];
  if (!label || d.t1 === d.t2) {
    return [];
  }
  const [back, ahead] = (lineEnds(d) ?? []).map((end) => end === 'extend');
  const { t1, p1, t2, p2 } = d;
  if (back && !ahead) {
    return [{ label, shape: { t1: t2, p1: p2, t2: t1, p2: p1, reach: 'ray' } }];
  }
  return [{ label, shape: { t1, p1, t2, p2, reach: back ? 'extended' : ahead ? 'ray' : 'segment' } }];
}

export const targetOf = (d: Drawing, part: string | undefined) => alertTargets(d).find((t) => t.part === part);

export function followDrawings(alerts: Alert[], symbol: string, drawings: Drawing[]) {
  const byId = new Map(drawings.map((d) => [d.id, d]));
  const follow = <T extends AlertTerm>(term: T): T => {
    const l = term.line;
    const d = l?.drawingId ? byId.get(l.drawingId) : undefined;
    const s = d && l ? targetOf(d, l.part)?.shape : undefined;
    if (!l || !s || (l.t1 === s.t1 && l.p1 === s.p1 && l.t2 === s.t2 && l.p2 === s.p2 && l.offset === s.offset && l.reach === s.reach)) {
      return term;
    }
    return { ...term, line: { ...l, ...s, offset: s.offset } };
  };
  const next = alerts.map((a) => {
    if (a.symbol !== symbol) {
      return a;
    }
    const also = a.also?.map(follow);
    const own = follow(a);
    return also?.some((t, i) => t !== a.also![i]) ? { ...own, also } : own;
  });
  return next.some((a, i) => a !== alerts[i]) ? next : alerts;
}
