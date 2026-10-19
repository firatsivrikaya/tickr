import type { Theme } from './theme';

export type DashStyle = 'solid' | 'dashed' | 'dotted';

export interface DrawingStyle {
  color?: string;
  width?: number;
  dash?: DashStyle;
}

interface Common {
  id: string;
  style?: DrawingStyle;
  locked?: boolean;
  hidden?: boolean;
}

export type TwoPointKind =
  | 'trend'
  | 'ray'
  | 'extended'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'fib'
  | 'measure'
  | 'pricerange'
  | 'daterange'
  | 'channel';

export type TwoPoint = Common & { kind: TwoPointKind; t1: number; p1: number; t2: number; p2: number; offset?: number };

export type ThreePointKind = 'triangle' | 'fibext' | 'pitchfork';

export type ThreePoint = Common & {
  kind: ThreePointKind;
  t1: number;
  p1: number;
  t2: number;
  p2: number;
  t3: number;
  p3: number;
};

// A freehand stroke, as time, price pairs.
export type Brush = Common & { kind: 'brush'; points: number[] };

export type TextNote = Common & { kind: 'text'; t: number; p: number; text: string };

// A text bubble at (bt, bp) with a pointer to the point (t, p) it describes.
export type Callout = Common & { kind: 'callout'; t: number; p: number; bt: number; bp: number; text: string };

export type Note = TextNote | Callout;

// A planned trade: entry, protective stop and profit target over a time span. Account size and risk % are optional
// and only used to size the position.
export type Position = Common & {
  kind: 'long' | 'short';
  start: number;
  end: number;
  entry: number;
  stop: number;
  target: number;
  account?: number;
  risk?: number;
};

export type Drawing =
  | (Common & { kind: 'hline'; price: number })
  | (Common & { kind: 'hray'; time: number; price: number })
  | (Common & { kind: 'vline'; time: number })
  | (Common & { kind: 'avwap'; time: number })
  | TwoPoint
  | ThreePoint
  | Brush
  | Note
  | Position;

export type DrawingKind = Drawing['kind'];
export type Tool = 'cursor' | DrawingKind;
export type Handle = 'body' | 'p1' | 'p2' | 'p3' | 'p4';

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
export const FIB_EXTENSIONS = [0, 0.618, 1, 1.618, 2.618, 3.618, 4.236];
const FIB_COLORS = ['#8a93a3', '#e0524f', '#e5953a', '#3fae6a', '#2fa3a8', '#4a7fd8', '#8a93a3'];
const DASHES: Record<DashStyle, number[]> = { solid: [], dashed: [7, 4], dotted: [1, 4] };
const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const DEFAULT_WIDTH = 1.5;

export const DRAWING_COLORS = ['#4c8dff', '#26b67f', '#ef4f5f', '#f0b429', '#a78bfa', '#3fb6c6', '#e8833a', '#8a93a3'];

export const newId = () => Math.random().toString(36).slice(2, 10);

export const isTwoPoint = (d: Drawing): d is TwoPoint => 't1' in d && !('t3' in d);
export const isThreePoint = (d: Drawing): d is ThreePoint => 't3' in d;
export const threePointKind = (kind: string): kind is ThreePointKind =>
  kind === 'triangle' || kind === 'fibext' || kind === 'pitchfork';
export const isPosition = (d: Drawing): d is Position => d.kind === 'long' || d.kind === 'short';
export const isNote = (d: Drawing): d is Note => d.kind === 'text' || d.kind === 'callout';

export const styleable = (kind: DrawingKind) => kind !== 'measure' && kind !== 'long' && kind !== 'short';

export interface PositionStats {
  reward: number;
  risk: number;
  rewardPct: number;
  riskPct: number;
  ratio: number;
  // Only when an account size and risk % are set: the money at risk and the quantity that risks exactly that.
  riskAmount: number | null;
  qty: number | null;
}

export function positionStats(d: Position): PositionStats {
  const reward = Math.abs(d.target - d.entry);
  const risk = Math.abs(d.entry - d.stop);
  const riskAmount = d.account && d.risk ? (d.account * d.risk) / 100 : null;
  return {
    reward,
    risk,
    rewardPct: d.entry ? (reward / d.entry) * 100 : 0,
    riskPct: d.entry ? (risk / d.entry) * 100 : 0,
    ratio: risk > 0 ? reward / risk : NaN,
    riskAmount,
    qty: riskAmount !== null && risk > 0 ? riskAmount / risk : null,
  };
}

export interface OutcomeBar {
  time: number;
  high: number;
  low: number;
}

// Walks the bars from `from` (the first bar at or after the position's start) until the target or stop is touched.
// When one bar reaches both, which came first isn't knowable from OHLC, so it counts as the stop, the cautious read.
export function positionOutcome(bars: ArrayLike<OutcomeBar>, from: number, d: Position): { hit: 'target' | 'stop'; index: number } | null {
  const long = d.kind === 'long';
  for (let i = Math.max(0, from); i < bars.length && bars[i].time <= d.end; i++) {
    const { high, low } = bars[i];
    if (long ? low <= d.stop : high >= d.stop) return { hit: 'stop', index: i };
    if (long ? high >= d.target : low <= d.target) return { hit: 'target', index: i };
  }
  return null;
}

// Keeps target and stop on their own side of the entry while dragging, so a long never turns into a short.
export function clampPosition(d: Position) {
  const sign = d.kind === 'long' ? 1 : -1;
  if ((d.target - d.entry) * sign < 0) d.target = d.entry;
  if ((d.entry - d.stop) * sign < 0) d.stop = d.entry;
}

export function flipPosition(d: Position): Position {
  return { ...d, kind: d.kind === 'long' ? 'short' : 'long', target: 2 * d.entry - d.target, stop: 2 * d.entry - d.stop };
}

export interface DrawingView {
  ctx: CanvasRenderingContext2D;
  theme: Theme;
  width: number;
  top: number;
  bottom: number;
  x(time: number): number;
  y(price: number): number;
  price(p: number): string;
  span(t1: number, t2: number): string;
  outcome(d: Position): { hit: 'target' | 'stop'; time: number } | null;
  // The anchored VWAP from the first bar at or after `time`, over the bars [from, to] on screen.
  vwap(time: number): { start: number; from: number; to: number; x(i: number): number; y(i: number): number } | null;
}

export function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function fibPrice(d: TwoPoint, level: number) {
  return d.p2 + (d.p1 - d.p2) * level;
}

// A trend-based extension projects the A→B move from C.
export function fibExtPrice(d: ThreePoint, level: number) {
  return d.p3 + (d.p2 - d.p1) * level;
}

function points3(v: DrawingView, d: ThreePoint) {
  return { x1: v.x(d.t1), y1: v.y(d.p1), x2: v.x(d.t2), y2: v.y(d.p2), x3: v.x(d.t3), y3: v.y(d.p3) };
}

// Andrews' pitchfork: the median runs from the first point through the middle of the other two, and the tines run
// parallel to it from each of them, all extended to the right.
function pitchfork(v: DrawingView, d: ThreePoint) {
  const { x1, y1, x2, y2, x3, y3 } = points3(v, d);
  const mx = (x2 + x3) / 2;
  const my = (y2 + y3) / 2;
  const [, , ex, ey] = extend(x1, y1, mx, my, false);
  const [dx, dy] = [ex - x1, ey - y1];
  return { x1, y1, x2, y2, x3, y3, mx, my, ex, ey, dx, dy };
}

function fibExtSpan(v: DrawingView, d: ThreePoint) {
  const { x1, x2, x3 } = points3(v, d);
  return [x3, x3 + Math.max(40, Math.abs(x2 - x1))];
}

function nearPath(x: number, y: number, xs: (i: number) => number, ys: (i: number) => number, from: number, to: number) {
  for (let i = from; i < to; i++) if (distToSegment(x, y, xs(i), ys(i), xs(i + 1), ys(i + 1)) < 6) return true;
  return false;
}

export function withAlpha(hex: string, alpha: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function colorOf(theme: Theme, d: Drawing) {
  return d.style?.color ?? (d.kind === 'text' ? theme.text : theme.drawing);
}

export function textFont(d: Note) {
  return `${10 + 3 * (d.style?.width ?? 1)}px ${FONT_FAMILY}`;
}

function corners(v: DrawingView, d: TwoPoint) {
  return { x1: v.x(d.t1), y1: v.y(d.p1), x2: v.x(d.t2), y2: v.y(d.p2) };
}

function parallel(v: DrawingView, d: TwoPoint) {
  const off = d.offset ?? 0;
  return { x1: v.x(d.t1), y1: v.y(d.p1 + off), x2: v.x(d.t2), y2: v.y(d.p2 + off) };
}

function extend(x1: number, y1: number, x2: number, y2: number, back: boolean) {
  const far = 1e5 / Math.max(1e-9, Math.hypot(x2 - x1, y2 - y1));
  const [dx, dy] = [(x2 - x1) * far, (y2 - y1) * far];
  return back ? [x1 - dx, y1 - dy, x2 + dx, y2 + dy] : [x1, y1, x2 + dx, y2 + dy];
}

function segment(v: DrawingView, d: TwoPoint) {
  const { x1, y1, x2, y2 } = corners(v, d);
  if (d.kind === 'ray') return extend(x1, y1, x2, y2, false);
  if (d.kind === 'extended') return extend(x1, y1, x2, y2, true);
  return [x1, y1, x2, y2];
}

export function textBox(v: DrawingView, d: Note) {
  const { ctx } = v;
  ctx.font = textFont(d);
  const lines = (d.text || ' ').split('\n');
  const size = 10 + 3 * (d.style?.width ?? 1);
  const pad = d.kind === 'callout' ? 8 : 5;
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 2 * pad;
  const h = lines.length * size * 1.25 + (d.kind === 'callout' ? 10 : 6);
  const left = v.x(d.kind === 'callout' ? d.bt : d.t);
  const top = v.y(d.kind === 'callout' ? d.bp : d.p) - h / 2;
  return { left, top, w, h, lines, size, pad };
}

export function channelOffsetAt(v: DrawingView, d: TwoPoint, x: number, p: number) {
  const x1 = v.x(d.t1);
  const x2 = v.x(d.t2);
  const frac = x2 === x1 ? 0.5 : (x - x1) / (x2 - x1);
  return p - (d.p1 + (d.p2 - d.p1) * frac);
}

function positionBox(v: DrawingView, d: Position) {
  const xa = v.x(d.start);
  const xb = v.x(d.end);
  return { left: Math.min(xa, xb), right: Math.max(xa, xb), yEntry: v.y(d.entry), yTarget: v.y(d.target), yStop: v.y(d.stop) };
}

export function handlesOf(v: DrawingView, d: Drawing): [Handle, number, number][] {
  if (d.kind === 'hray') return [['p1', v.x(d.time), v.y(d.price)]];
  if (d.kind === 'callout') return [['p1', v.x(d.t), v.y(d.p)]];
  if (d.kind === 'avwap') {
    const line = v.vwap(d.time);
    return line ? [['p1', line.x(line.start), line.y(line.start)]] : [];
  }
  if (isThreePoint(d)) {
    const { x1, y1, x2, y2, x3, y3 } = points3(v, d);
    return [
      ['p1', x1, y1],
      ['p2', x2, y2],
      ['p3', x3, y3],
    ];
  }
  if (isPosition(d)) {
    const b = positionBox(v, d);
    return [
      ['p1', b.left, b.yEntry],
      ['p2', b.left, b.yTarget],
      ['p3', b.left, b.yStop],
      ['p4', b.right, b.yEntry],
    ];
  }
  if (!isTwoPoint(d)) return [];
  const { x1, y1, x2, y2 } = corners(v, d);
  const ends: [Handle, number, number][] = [
    ['p1', x1, y1],
    ['p2', x2, y2],
  ];
  if (d.kind === 'channel') {
    const q = parallel(v, d);
    return [...ends, ['p3', (q.x1 + q.x2) / 2, (q.y1 + q.y2) / 2]];
  }
  if (!BOXES.has(d.kind)) return ends;
  return [...ends, ['p3', x1, y2], ['p4', x2, y1]];
}

const BOXES = new Set<DrawingKind>(['rect', 'ellipse', 'measure', 'pricerange', 'daterange']);

function insideQuad(x: number, y: number, pts: [number, number][]) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function hitDrawing(v: DrawingView, d: Drawing, x: number, y: number): Handle | null {
  if (d.kind === 'hline') return Math.abs(y - v.y(d.price)) < 6 ? 'body' : null;
  if (d.kind === 'brush') {
    const pts = d.points;
    return nearPath(x, y, (i) => v.x(pts[2 * i]), (i) => v.y(pts[2 * i + 1]), 0, pts.length / 2 - 1) ? 'body' : null;
  }
  if (d.kind === 'vline') return Math.abs(x - v.x(d.time)) < 6 ? 'body' : null;
  if (isNote(d)) {
    const b = textBox(v, d);
    const inBox = x >= b.left - 4 && x <= b.left + b.w + 4 && y >= b.top - 4 && y <= b.top + b.h + 4;
    if (d.kind === 'text') return inBox ? 'body' : null;
    const [tx, ty] = [v.x(d.t), v.y(d.p)];
    if (Math.hypot(x - tx, y - ty) < 8) return 'p1';
    if (inBox) return 'p2';
    return distToSegment(x, y, tx, ty, b.left + b.w / 2, b.top + b.h / 2) < 6 ? 'body' : null;
  }
  for (const [handle, hx, hy] of handlesOf(v, d)) if (Math.hypot(x - hx, y - hy) < 8) return handle;
  if (d.kind === 'hray') return Math.abs(y - v.y(d.price)) < 6 && x >= v.x(d.time) - 6 ? 'body' : null;
  if (d.kind === 'avwap') {
    const line = v.vwap(d.time);
    return line && nearPath(x, y, line.x, line.y, line.from, line.to) ? 'body' : null;
  }
  if (isThreePoint(d)) return hitThreePoint(v, d, x, y) ? 'body' : null;
  if (isPosition(d)) {
    const b = positionBox(v, d);
    const top = Math.min(b.yTarget, b.yStop);
    const bottom = Math.max(b.yTarget, b.yStop);
    return x >= b.left && x <= b.right && y >= top && y <= bottom ? 'body' : null;
  }
  if (!isTwoPoint(d)) return null;
  const { x1, y1, x2, y2 } = corners(v, d);
  if (d.kind === 'ellipse') {
    const [rx, ry] = [Math.abs(x2 - x1) / 2 || 1, Math.abs(y2 - y1) / 2 || 1];
    return ((x - (x1 + x2) / 2) / rx) ** 2 + ((y - (y1 + y2) / 2) / ry) ** 2 <= 1.1 ? 'body' : null;
  }
  if (BOXES.has(d.kind)) {
    const inside = x >= Math.min(x1, x2) && x <= Math.max(x1, x2) && y >= Math.min(y1, y2) && y <= Math.max(y1, y2);
    return inside ? 'body' : null;
  }
  if (d.kind === 'fib') {
    const [left, right] = [Math.min(x1, x2), Math.max(x1, x2)];
    const onLevel = x >= left && x <= right && FIB_LEVELS.some((l) => Math.abs(y - v.y(fibPrice(d, l))) < 5);
    return onLevel || distToSegment(x, y, x1, y1, x2, y2) < 5 ? 'body' : null;
  }
  if (d.kind === 'channel') {
    const q = parallel(v, d);
    const quad: [number, number][] = [
      [x1, y1],
      [x2, y2],
      [q.x2, q.y2],
      [q.x1, q.y1],
    ];
    const near = distToSegment(x, y, x1, y1, x2, y2) < 6 || distToSegment(x, y, q.x1, q.y1, q.x2, q.y2) < 6;
    return near || insideQuad(x, y, quad) ? 'body' : null;
  }
  const [sx1, sy1, sx2, sy2] = segment(v, d);
  return distToSegment(x, y, sx1, sy1, sx2, sy2) < 6 ? 'body' : null;
}

function hitThreePoint(v: DrawingView, d: ThreePoint, x: number, y: number) {
  const { x1, y1, x2, y2, x3, y3 } = points3(v, d);
  if (d.kind === 'triangle') {
    const tri: [number, number][] = [
      [x1, y1],
      [x2, y2],
      [x3, y3],
    ];
    return insideQuad(x, y, tri) || distToSegment(x, y, x1, y1, x2, y2) < 6 || distToSegment(x, y, x2, y2, x3, y3) < 6;
  }
  if (d.kind === 'fibext') {
    const [left, right] = fibExtSpan(v, d);
    const onLevel = x >= left && x <= right && FIB_EXTENSIONS.some((l) => Math.abs(y - v.y(fibExtPrice(d, l))) < 5);
    return onLevel || distToSegment(x, y, x1, y1, x2, y2) < 5 || distToSegment(x, y, x2, y2, x3, y3) < 5;
  }
  const f = pitchfork(v, d);
  return (
    distToSegment(x, y, f.x1, f.y1, f.ex, f.ey) < 6 ||
    distToSegment(x, y, f.x2, f.y2, f.x2 + f.dx, f.y2 + f.dy) < 6 ||
    distToSegment(x, y, f.x3, f.y3, f.x3 + f.dx, f.y3 + f.dy) < 6 ||
    distToSegment(x, y, x2, y2, x3, y3) < 6
  );
}

export function moveDrawing(d: Drawing, orig: Drawing, handle: Handle, t: number, p: number, shift: (t: number) => number, dp: number) {
  if (d.kind === 'hline' && orig.kind === 'hline') d.price = orig.price + dp;
  else if (d.kind === 'hray' && orig.kind === 'hray') {
    if (handle === 'p1') [d.time, d.price] = [t, p];
    else [d.time, d.price] = [shift(orig.time), orig.price + dp];
  } else if (d.kind === 'avwap' && orig.kind === 'avwap') d.time = handle === 'p1' ? t : shift(orig.time);
  else if (d.kind === 'brush' && orig.kind === 'brush') {
    d.points = orig.points.map((v, i) => (i % 2 === 0 ? shift(v) : v + dp));
  } else if (isThreePoint(d) && isThreePoint(orig)) {
    if (handle === 'p1') [d.t1, d.p1] = [t, p];
    else if (handle === 'p2') [d.t2, d.p2] = [t, p];
    else if (handle === 'p3') [d.t3, d.p3] = [t, p];
    else {
      [d.t1, d.t2, d.t3] = [shift(orig.t1), shift(orig.t2), shift(orig.t3)];
      [d.p1, d.p2, d.p3] = [orig.p1 + dp, orig.p2 + dp, orig.p3 + dp];
    }
  }
  else if (d.kind === 'vline' && orig.kind === 'vline') d.time = shift(orig.time);
  else if (d.kind === 'text' && orig.kind === 'text') [d.t, d.p] = [shift(orig.t), orig.p + dp];
  else if (d.kind === 'callout' && orig.kind === 'callout') {
    if (handle === 'p1') [d.t, d.p] = [t, p];
    else {
      [d.bt, d.bp] = [shift(orig.bt), orig.bp + dp];
      if (handle === 'body') [d.t, d.p] = [shift(orig.t), orig.p + dp];
    }
  }
  else if (isPosition(d) && isPosition(orig)) {
    if (handle === 'p1') [d.start, d.entry] = [t, p];
    else if (handle === 'p2') d.target = p;
    else if (handle === 'p3') d.stop = p;
    else if (handle === 'p4') d.end = t;
    else {
      [d.start, d.end] = [shift(orig.start), shift(orig.end)];
      [d.entry, d.stop, d.target] = [orig.entry + dp, orig.stop + dp, orig.target + dp];
    }
    clampPosition(d);
  } else if (isTwoPoint(d) && isTwoPoint(orig)) {
    if (handle === 'p1') [d.t1, d.p1] = [t, p];
    else if (handle === 'p2') [d.t2, d.p2] = [t, p];
    else if (handle === 'p3' && d.kind === 'channel') d.offset = p - (orig.p1 + orig.p2) / 2;
    else if (handle === 'p3') [d.t1, d.p2] = [t, p];
    else if (handle === 'p4') [d.t2, d.p1] = [t, p];
    else [d.t1, d.t2, d.p1, d.p2] = [shift(orig.t1), shift(orig.t2), orig.p1 + dp, orig.p2 + dp];
  }
}

export function offsetDrawing(d: Drawing, shift: (t: number) => number, dp: number): Drawing {
  const copy = { ...structuredClone(d), id: newId(), locked: undefined, hidden: undefined };
  moveDrawing(copy, d, 'body', 0, 0, shift, dp);
  return copy;
}

function applyStroke(ctx: CanvasRenderingContext2D, d: Drawing, color: string, emphasis: boolean) {
  ctx.strokeStyle = color;
  ctx.lineWidth = (d.style?.width ?? DEFAULT_WIDTH) + (emphasis ? 0.5 : 0);
  ctx.setLineDash(DASHES[d.style?.dash ?? 'solid']);
  ctx.lineCap = d.style?.dash === 'dotted' ? 'round' : 'butt';
}

export function renderDrawing(v: DrawingView, d: Drawing, state: 'normal' | 'hover' | 'active') {
  const { ctx, theme } = v;
  const color = colorOf(theme, d);
  applyStroke(ctx, d, color, state !== 'normal');
  ctx.beginPath();
  if (d.kind === 'hline' || d.kind === 'hray') {
    const y = Math.round(v.y(d.price)) + 0.5;
    ctx.moveTo(d.kind === 'hray' ? v.x(d.time) : 0, y);
    ctx.lineTo(v.width, y);
    ctx.stroke();
  } else if (d.kind === 'avwap') {
    renderVwap(v, d.time);
  } else if (d.kind === 'brush') {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (let i = 0; i < d.points.length; i += 2) ctx.lineTo(v.x(d.points[i]), v.y(d.points[i + 1]));
    ctx.stroke();
  } else if (isThreePoint(d)) {
    renderThreePoint(v, d, color);
  } else if (d.kind === 'vline') {
    const x = Math.round(v.x(d.time)) + 0.5;
    ctx.moveTo(x, v.top);
    ctx.lineTo(x, v.bottom);
    ctx.stroke();
  } else if (d.kind === 'text') {
    renderText(v, d, color, state);
  } else if (d.kind === 'callout') {
    renderCallout(v, d, color, state);
  } else if (d.kind === 'rect') {
    const { x1, y1, x2, y2 } = corners(v, d);
    ctx.fillStyle = withAlpha(color, 0.12);
    ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  } else if (d.kind === 'ellipse') {
    const { x1, y1, x2, y2 } = corners(v, d);
    ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
    ctx.fillStyle = withAlpha(color, 0.12);
    ctx.fill();
    ctx.stroke();
  } else if (d.kind === 'pricerange' || d.kind === 'daterange') {
    renderRange(v, d, color);
  } else if (d.kind === 'fib') {
    renderFib(v, d);
  } else if (d.kind === 'measure') {
    ctx.setLineDash([]);
    renderMeasure(v, d);
  } else if (d.kind === 'channel') {
    renderChannel(v, d, color);
  } else if (isPosition(d)) {
    renderPosition(v, d);
  } else {
    const [x1, y1, x2, y2] = segment(v, d);
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    if (d.kind === 'arrow') renderArrowHead(ctx, x1, y1, x2, y2, color, ctx.lineWidth);
  }
  ctx.setLineDash([]);
  ctx.lineCap = 'butt';
  if (state !== 'normal') renderHandles(v, d, color);
  ctx.lineWidth = 1;
}

function renderVwap(v: DrawingView, time: number) {
  const { ctx } = v;
  const line = v.vwap(time);
  if (!line) return;
  for (let i = line.from; i <= line.to; i++) ctx.lineTo(line.x(i), line.y(i));
  ctx.stroke();
}

function renderThreePoint(v: DrawingView, d: ThreePoint, color: string) {
  const { ctx } = v;
  const { x1, y1, x2, y2, x3, y3 } = points3(v, d);
  if (d.kind === 'triangle') {
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x3, y3);
    ctx.closePath();
    ctx.fillStyle = withAlpha(color, 0.12);
    ctx.fill();
    ctx.stroke();
    return;
  }
  if (d.kind === 'fibext') {
    renderFibExt(v, d);
    return;
  }
  const f = pitchfork(v, d);
  ctx.save();
  ctx.fillStyle = withAlpha(color, 0.08);
  ctx.beginPath();
  ctx.moveTo(f.x2, f.y2);
  ctx.lineTo(f.x2 + f.dx, f.y2 + f.dy);
  ctx.lineTo(f.x3 + f.dx, f.y3 + f.dy);
  ctx.lineTo(f.x3, f.y3);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.moveTo(f.x1, f.y1);
  ctx.lineTo(f.ex, f.ey);
  ctx.moveTo(f.x2, f.y2);
  ctx.lineTo(f.x2 + f.dx, f.y2 + f.dy);
  ctx.moveTo(f.x3, f.y3);
  ctx.lineTo(f.x3 + f.dx, f.y3 + f.dy);
  ctx.moveTo(f.x2, f.y2);
  ctx.lineTo(f.x3, f.y3);
  ctx.stroke();
}

function renderFibExt(v: DrawingView, d: ThreePoint) {
  const { ctx } = v;
  const { x1, y1, x2, y2, x3, y3 } = points3(v, d);
  const [left, right] = fibExtSpan(v, d);
  ctx.font = `11px ${FONT_FAMILY}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  FIB_EXTENSIONS.forEach((level, k) => {
    const price = fibExtPrice(d, level);
    const y = Math.round(v.y(price)) + 0.5;
    const color = FIB_COLORS[k % FIB_COLORS.length];
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fillText(`${level} (${v.price(price)})`, left + 2, y - 2);
  });
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = withAlpha(v.theme.drawing, 0.7);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.stroke();
  ctx.setLineDash([]);
}

// A price range measures only the move between the two prices, a date range only the bars and time between them.
function renderRange(v: DrawingView, d: TwoPoint, color: string) {
  const { ctx } = v;
  const { x1, y1, x2, y2 } = corners(v, d);
  const [left, top] = [Math.min(x1, x2), Math.min(y1, y2)];
  const [w, h] = [Math.abs(x2 - x1), Math.abs(y2 - y1)];
  ctx.fillStyle = withAlpha(color, 0.12);
  ctx.fillRect(left, top, w, h);
  const price = d.kind === 'pricerange';
  const [ax1, ay1, ax2, ay2] = price ? [left + w / 2, y1, left + w / 2, y2] : [x1, top + h / 2, x2, top + h / 2];
  ctx.moveTo(ax1, ay1);
  ctx.lineTo(ax2, ay2);
  ctx.stroke();
  renderArrowHead(ctx, ax1, ay1, ax2, ay2, color, 1);
  const change = d.p2 - d.p1;
  const pct = d.p1 ? (change / d.p1) * 100 : 0;
  const text = price ? `${change >= 0 ? '+' : ''}${v.price(change)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)` : v.span(d.t1, d.t2);
  label(v, [text], left + w / 2, price && change < 0 ? top + h + 6 : top - 27, color, 'center');
}

function renderHandles(v: DrawingView, d: Drawing, color: string) {
  const { ctx, theme } = v;
  const points: [number, number][] = handlesOf(v, d).map(([, x, y]) => [x, y]);
  if (d.kind === 'hline') points.push([v.width / 2, v.y(d.price)]);
  if (d.kind === 'vline') points.push([v.x(d.time), (v.top + v.bottom) / 2]);
  ctx.lineWidth = 1.5;
  ctx.fillStyle = d.locked ? theme.levels : theme.background;
  ctx.strokeStyle = d.locked ? theme.levels : color;
  for (const [hx, hy] of points) {
    ctx.beginPath();
    if (d.locked) ctx.rect(hx - 3, hy - 3, 6, 6);
    else ctx.arc(hx, hy, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

function renderArrowHead(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string, width: number) {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const len = 9 + width * 2;
  ctx.setLineDash([]);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - len * Math.cos(angle - 0.42), y2 - len * Math.sin(angle - 0.42));
  ctx.lineTo(x2 - len * Math.cos(angle + 0.42), y2 - len * Math.sin(angle + 0.42));
  ctx.closePath();
  ctx.fill();
}

function renderText(v: DrawingView, d: TextNote, color: string, state: 'normal' | 'hover' | 'active') {
  const { ctx, theme } = v;
  const b = textBox(v, d);
  ctx.setLineDash([]);
  ctx.fillStyle = withAlpha(theme.background, 0.75);
  ctx.beginPath();
  ctx.roundRect(b.left, b.top, b.w, b.h, 4);
  ctx.fill();
  if (state !== 'normal') {
    ctx.strokeStyle = withAlpha(color, 0.6);
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.font = textFont(d);
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  b.lines.forEach((line, i) => ctx.fillText(line, b.left + 5, b.top + 3 + i * b.size * 1.25));
}

// Dark text on light bubble colours, white on the rest (Rec. 709 luma).
export function inkOn(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const luma = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
  return luma > 160 ? '#131722' : '#ffffff';
}

function renderCallout(v: DrawingView, d: Callout, color: string, state: 'normal' | 'hover' | 'active') {
  const { ctx } = v;
  const b = textBox(v, d);
  const [tx, ty] = [v.x(d.t), v.y(d.p)];
  const [cx, cy] = [b.left + b.w / 2, b.top + b.h / 2];
  const len = Math.hypot(tx - cx, ty - cy) || 1;
  const half = Math.min(5, b.h / 2 - 2);
  const [nx, ny] = [(-(ty - cy) / len) * half, ((tx - cx) / len) * half];
  ctx.setLineDash([]);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx + nx, cy + ny);
  ctx.lineTo(tx, ty);
  ctx.lineTo(cx - nx, cy - ny);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(b.left, b.top, b.w, b.h, 5);
  ctx.fill();
  if (state !== 'normal') {
    ctx.strokeStyle = inkOn(color);
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(b.left + 2, b.top + 2, b.w - 4, b.h - 4, 4);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.font = textFont(d);
  ctx.fillStyle = inkOn(color);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  b.lines.forEach((line, i) => ctx.fillText(line, b.left + b.pad, b.top + 5 + i * b.size * 1.25));
}

function renderChannel(v: DrawingView, d: TwoPoint, color: string) {
  const { ctx } = v;
  const a = corners(v, d);
  const b = parallel(v, d);
  ctx.save();
  ctx.setLineDash([]);
  ctx.fillStyle = withAlpha(color, 0.08);
  ctx.beginPath();
  ctx.moveTo(a.x1, a.y1);
  ctx.lineTo(a.x2, a.y2);
  ctx.lineTo(b.x2, b.y2);
  ctx.lineTo(b.x1, b.y1);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.moveTo(a.x1, a.y1);
  ctx.lineTo(a.x2, a.y2);
  ctx.moveTo(b.x1, b.y1);
  ctx.lineTo(b.x2, b.y2);
  ctx.stroke();
  ctx.save();
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = withAlpha(color, 0.6);
  ctx.beginPath();
  ctx.moveTo((a.x1 + b.x1) / 2, (a.y1 + b.y1) / 2);
  ctx.lineTo((a.x2 + b.x2) / 2, (a.y2 + b.y2) / 2);
  ctx.stroke();
  ctx.restore();
}

function label(v: DrawingView, text: string[], x: number, y: number, bg: string, align: 'left' | 'center') {
  const { ctx } = v;
  ctx.font = `11px ${FONT_FAMILY}`;
  const w = Math.max(...text.map((t) => ctx.measureText(t).width)) + 12;
  const h = text.length * 15 + 6;
  const left = align === 'center' ? x - w / 2 : x;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(left, y, w, h, 4);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  text.forEach((t, i) => ctx.fillText(t, left + w / 2, y + 4 + i * 15));
}

function renderPosition(v: DrawingView, d: Position) {
  const { ctx, theme } = v;
  const b = positionBox(v, d);
  const w = b.right - b.left;
  ctx.setLineDash([]);
  ctx.fillStyle = withAlpha(theme.up, 0.16);
  ctx.fillRect(b.left, Math.min(b.yEntry, b.yTarget), w, Math.abs(b.yTarget - b.yEntry));
  ctx.fillStyle = withAlpha(theme.down, 0.16);
  ctx.fillRect(b.left, Math.min(b.yEntry, b.yStop), w, Math.abs(b.yStop - b.yEntry));

  const outcome = v.outcome(d);
  if (outcome) {
    const hx = Math.max(b.left, Math.min(b.right, v.x(outcome.time)));
    const won = outcome.hit === 'target';
    const yExit = won ? b.yTarget : b.yStop;
    ctx.fillStyle = withAlpha(won ? theme.up : theme.down, 0.22);
    ctx.fillRect(b.left, Math.min(b.yEntry, yExit), hx - b.left, Math.abs(yExit - b.yEntry));
    ctx.strokeStyle = theme.text;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(b.left, b.yEntry);
    ctx.lineTo(hx, yExit);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.strokeStyle = theme.text;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(b.left, Math.round(b.yEntry) + 0.5);
  ctx.lineTo(b.right, Math.round(b.yEntry) + 0.5);
  ctx.stroke();

  const s = positionStats(d);
  const long = d.kind === 'long';
  const mid = (b.left + b.right) / 2;
  const qty = s.qty === null ? '' : ` · Qty ${s.qty < 10 ? s.qty.toPrecision(3) : Math.round(s.qty)}`;
  const targetText = `Target ${v.price(d.target)} (${long ? '+' : '-'}${s.rewardPct.toFixed(2)}%)`;
  const stopText = `Stop ${v.price(d.stop)} (${long ? '-' : '+'}${s.riskPct.toFixed(2)}%)`;
  const targetAbove = b.yTarget < b.yEntry;
  label(v, [targetText], mid, targetAbove ? b.yTarget - 23 : b.yTarget + 2, theme.up, 'center');
  label(v, [stopText], mid, targetAbove ? b.yStop + 2 : b.yStop - 23, theme.down, 'center');
  const lines = [`${long ? 'Long' : 'Short'} · R/R ${Number.isFinite(s.ratio) ? s.ratio.toFixed(2) : '—'}${qty}`];
  if (s.riskAmount !== null) lines.push(`Risk ${s.riskAmount.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
  if (outcome) lines.push(outcome.hit === 'target' ? 'Target hit' : 'Stop hit');
  const labelY = targetAbove ? b.yEntry + 4 : b.yEntry - 8 - lines.length * 15;
  label(v, lines, mid, labelY, theme.labelBg, 'center');
}

// Where an alert bell sits for a drawing: just past its last point, above the line.
export function bellAnchor(v: DrawingView, d: Drawing): [number, number] | null {
  if (isPosition(d)) return [Math.min(v.width - 10, positionBox(v, d).right + 12), v.y(d.entry) - 12];
  if (d.kind === 'hline') return [v.width - 80, v.y(d.price) - 12];
  if (d.kind === 'hray') return [Math.min(v.width - 10, v.x(d.time) + 12), v.y(d.price) - 12];
  if (isThreePoint(d)) {
    const { x1, y1 } = points3(v, d);
    return [Math.min(v.width - 10, x1 + 12), y1 - 12];
  }
  if (!isTwoPoint(d)) return null;
  const x1 = v.x(d.t1);
  const x2 = v.x(d.t2);
  const [x, y] = x2 >= x1 ? [x2, v.y(d.p2)] : [x1, v.y(d.p1)];
  return [Math.min(v.width - 10, x + 12), y - 12];
}

export function renderBell(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, background: string) {
  ctx.setLineDash([]);
  ctx.fillStyle = background;
  ctx.beginPath();
  ctx.arc(x, y, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x - 4.5, y + 3);
  ctx.quadraticCurveTo(x - 4, y - 5, x, y - 5);
  ctx.quadraticCurveTo(x + 4, y - 5, x + 4.5, y + 3);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y + 4.5, 1.4, 0, Math.PI * 2);
  ctx.fill();
}

function renderFib(v: DrawingView, d: TwoPoint) {
  const { ctx } = v;
  const { x1, y1, x2, y2 } = corners(v, d);
  const [left, right] = [Math.min(x1, x2), Math.max(x1, x2)];
  FIB_LEVELS.forEach((level, k) => {
    if (k === 0) return;
    const a = v.y(fibPrice(d, FIB_LEVELS[k - 1]));
    const b = v.y(fibPrice(d, level));
    ctx.fillStyle = withAlpha(FIB_COLORS[k], 0.08);
    ctx.fillRect(left, Math.min(a, b), right - left, Math.abs(b - a));
  });
  ctx.font = `11px ${FONT_FAMILY}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  FIB_LEVELS.forEach((level, k) => {
    const price = fibPrice(d, level);
    const y = Math.round(v.y(price)) + 0.5;
    ctx.strokeStyle = FIB_COLORS[k];
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.fillStyle = FIB_COLORS[k];
    ctx.fillText(`${level} (${v.price(price)})`, left - 6, y);
  });
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = withAlpha(v.theme.drawing, 0.7);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.setLineDash([]);
}

function renderMeasure(v: DrawingView, d: TwoPoint) {
  const { ctx, theme } = v;
  const { x1, y1, x2, y2 } = corners(v, d);
  const up = d.p2 >= d.p1;
  const color = up ? theme.up : theme.down;
  ctx.fillStyle = withAlpha(color, 0.15);
  ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  const midX = (x1 + x2) / 2;
  const midY = (y1 + y2) / 2;
  ctx.beginPath();
  ctx.moveTo(midX, y1);
  ctx.lineTo(midX, y2);
  ctx.moveTo(x1, midY);
  ctx.lineTo(x2, midY);
  ctx.stroke();
  const change = d.p2 - d.p1;
  const pct = d.p1 ? (change / d.p1) * 100 : 0;
  const text = [`${change >= 0 ? '+' : ''}${v.price(change)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`, v.span(d.t1, d.t2)];
  const below = up ? Math.min(y1, y2) - text.length * 15 - 12 : Math.max(y1, y2) + 6;
  label(v, text, midX, below, color, 'center');
}
