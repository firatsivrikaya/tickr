import type { VolumeProfile } from '../indicators/profile';
import type { Theme } from './theme';
import { FONT_FAMILY } from './fonts';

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
  | 'vprofile'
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

// A freehand stroke, as time, price pairs; a highlighter's is wide and translucent.
export type Brush = Common & { kind: 'brush' | 'highlighter'; points: number[] };

// Tools drawn through a list of points (time, price pairs), each taking a fixed number of clicks; 0 takes as many as
// are clicked, and a double click ends it.
export const SHAPE_POINTS = {
  infoline: 2,
  trendangle: 2,
  crossline: 1,
  flattop: 3,
  disjoint: 3,
  schiff: 3,
  modschiff: 3,
  circle: 2,
  rotrect: 3,
  arc: 3,
  curve: 3,
  doublecurve: 4,
  path: 0,
  polyline: 0,
  arrowmarker: 2,
  arrowup: 1,
  arrowdown: 1,
  datepricerange: 2,
  pricelabel: 1,
  flag: 1,
  fibchannel: 3,
  fibtimezone: 2,
  fibfan: 2,
  fibtime: 3,
  fibcircles: 2,
  fibspiral: 2,
  fibarcs: 2,
  fibwedge: 3,
  pitchfan: 3,
  gannbox: 2,
  gannsquare: 2,
  gannfan: 2,
  regression: 2,
  anchoredvp: 1,
  forecast: 2,
  sector: 3,
  pricenote: 2,
  xabcd: 5,
  cypher: 5,
  abcd: 4,
  headshoulders: 7,
  trianglepattern: 4,
  threedrives: 7,
  elliottimpulse: 6,
  elliottcorrection: 4,
  elliotttriangle: 6,
  elliottdouble: 4,
  elliotttriple: 6,
  cyclic: 2,
  timecycles: 2,
  sineline: 2,
  gannfixed: 2,
  ghostfeed: 0,
  barspattern: 2,
  image: 2,
} as const;

export type ShapeKind = keyof typeof SHAPE_POINTS;

// A bars pattern carries the bars it copied, as open, high, low, close offsets from its first point's price; an image
// its picture as a data URL.
export type Shape = Common & { kind: ShapeKind; points: number[]; bars?: number[]; src?: string };

// A pin shows its text when pointed at; a signpost holds it up on a post; a comment is a speech bubble above its
// point; a table's rows are its lines, with cells split by `|`; an icon is an emoji.
export type TextNote = Common & { kind: TextKind; t: number; p: number; text: string };
export type TextKind = 'text' | 'pin' | 'signpost' | 'comment' | 'table' | 'icon';
const TEXT_KINDS = new Set<string>(['text', 'pin', 'signpost', 'comment', 'table', 'icon']);
export const isTextKind = (kind: string): kind is TextKind => TEXT_KINDS.has(kind);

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
  | Shape
  | Note
  | Position;

export type DrawingKind = Drawing['kind'];
// What the pointer looks like when no drawing tool is picked: a cross, a dot, the plain arrow, or a highlight that
// follows it for showing a chart to others.
export type Pointer = 'cursor' | 'dot' | 'arrowcursor' | 'demo';
export type Tool = Pointer | 'eraser' | 'zoom' | DrawingKind;
export type Handle = 'body' | `p${number}`;

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
export const FIB_EXTENSIONS = [0, 0.618, 1, 1.618, 2.618, 3.618, 4.236];

export const DRAWING_COLORS = ['#4c8dff', '#26b67f', '#ef4f5f', '#f0b429', '#a78bfa', '#3fb6c6', '#e8833a', '#8a93a3'];

export const newId = () => Math.random().toString(36).slice(2, 10);

export const isPointer = (tool: Tool): tool is Pointer => tool === 'cursor' || tool === 'dot' || tool === 'arrowcursor' || tool === 'demo';
export const isTwoPoint = (d: Drawing): d is TwoPoint => 't1' in d && !('t3' in d);
export const isThreePoint = (d: Drawing): d is ThreePoint => 't3' in d;
export const threePointKind = (kind: string): kind is ThreePointKind =>
  kind === 'triangle' || kind === 'fibext' || kind === 'pitchfork';
export const isPosition = (d: Drawing): d is Position => d.kind === 'long' || d.kind === 'short';
export const isNote = (d: Drawing): d is Note => d.kind === 'callout' || isTextKind(d.kind);
export const isBrush = (d: Drawing): d is Brush => d.kind === 'brush' || d.kind === 'highlighter';
export const isShapeKind = (kind: string): kind is ShapeKind => Object.hasOwn(SHAPE_POINTS, kind);
export const isShape = (d: Drawing): d is Shape => isShapeKind(d.kind);

export const styleable = (kind: DrawingKind) => kind !== 'measure' && kind !== 'long' && kind !== 'short' && kind !== 'vprofile';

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
    if (long ? low <= d.stop : high >= d.stop) {
      return { hit: 'stop', index: i };
    }
    if (long ? high >= d.target : low <= d.target) {
      return { hit: 'target', index: i };
    }
  }
  return null;
}

// Keeps target and stop on their own side of the entry while dragging, so a long never turns into a short.
export function clampPosition(d: Position) {
  const sign = d.kind === 'long' ? 1 : -1;
  if ((d.target - d.entry) * sign < 0) {
    d.target = d.entry;
  }
  if ((d.entry - d.stop) * sign < 0) {
    d.stop = d.entry;
  }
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
  // The volume profile of the bars between two times.
  profile(t1: number, t2: number): VolumeProfile | null;
  // The least-squares line through the closes between two times, at its first and last bar, and the closes'
  // standard deviation from it.
  regression(t1: number, t2: number): { t1: number; p1: number; t2: number; p2: number; deviation: number } | null;
  // The newest bar's time.
  lastTime: number | null;
  barSpacing: number;
  // Paints again, once an image has loaded.
  repaint(): void;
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

export function withAlpha(hex: string, alpha: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function colorOf(theme: Theme, d: Drawing) {
  return d.style?.color ?? (d.kind === 'text' || d.kind === 'table' ? theme.text : theme.drawing);
}

export function textFont(d: Note) {
  const width = d.style?.width ?? 1;
  return `${d.kind === 'icon' ? 16 + 8 * width : 10 + 3 * width}px ${FONT_FAMILY}`;
}

export function moveDrawing(d: Drawing, orig: Drawing, handle: Handle, t: number, p: number, shift: (t: number) => number, dp: number) {
  if (d.kind === 'hline' && orig.kind === 'hline') {
    d.price = orig.price + dp;
  } else if (d.kind === 'hray' && orig.kind === 'hray') {
    if (handle === 'p1') {
      [d.time, d.price] = [t, p];
    } else {
      [d.time, d.price] = [shift(orig.time), orig.price + dp];
    }
  } else if (d.kind === 'avwap' && orig.kind === 'avwap') {
    d.time = handle === 'p1' ? t : shift(orig.time);
  } else if ((isBrush(d) && isBrush(orig)) || (isShape(d) && isShape(orig) && handle === 'body')) {
    d.points = orig.points.map((v, i) => (i % 2 === 0 ? shift(v) : v + dp));
  } else if (isShape(d)) {
    const i = (Number(handle.slice(1)) - 1) * 2;
    [d.points[i], d.points[i + 1]] = [t, p];
  } else if (isThreePoint(d) && isThreePoint(orig)) {
    if (handle === 'p1') {
      [d.t1, d.p1] = [t, p];
    } else if (handle === 'p2') {
      [d.t2, d.p2] = [t, p];
    } else if (handle === 'p3') {
      [d.t3, d.p3] = [t, p];
    } else {
      [d.t1, d.t2, d.t3] = [shift(orig.t1), shift(orig.t2), shift(orig.t3)];
      [d.p1, d.p2, d.p3] = [orig.p1 + dp, orig.p2 + dp, orig.p3 + dp];
    }
  } else if (d.kind === 'vline' && orig.kind === 'vline') {
    d.time = shift(orig.time);
  } else if (isNote(d) && d.kind !== 'callout' && isNote(orig)) {
    [d.t, d.p] = [shift(orig.t), orig.p + dp];
  } else if (d.kind === 'callout' && orig.kind === 'callout') {
    if (handle === 'p1') {
      [d.t, d.p] = [t, p];
    } else {
      [d.bt, d.bp] = [shift(orig.bt), orig.bp + dp];
      if (handle === 'body') {
        [d.t, d.p] = [shift(orig.t), orig.p + dp];
      }
    }
  } else if (isPosition(d) && isPosition(orig)) {
    if (handle === 'p1') {
      [d.start, d.entry] = [t, p];
    } else if (handle === 'p2') {
      d.target = p;
    } else if (handle === 'p3') {
      d.stop = p;
    } else if (handle === 'p4') {
      d.end = t;
    } else {
      [d.start, d.end] = [shift(orig.start), shift(orig.end)];
      [d.entry, d.stop, d.target] = [orig.entry + dp, orig.stop + dp, orig.target + dp];
    }
    clampPosition(d);
  } else if (isTwoPoint(d) && isTwoPoint(orig)) {
    if (handle === 'p1') {
      [d.t1, d.p1] = [t, p];
    } else if (handle === 'p2') {
      [d.t2, d.p2] = [t, p];
    } else if (handle === 'p3' && d.kind === 'channel') {
      d.offset = p - (orig.p1 + orig.p2) / 2;
    } else if (handle === 'p3') {
      [d.t1, d.p2] = [t, p];
    } else if (handle === 'p4') {
      [d.t2, d.p1] = [t, p];
    } else {
      [d.t1, d.t2, d.p1, d.p2] = [shift(orig.t1), shift(orig.t2), orig.p1 + dp, orig.p2 + dp];
    }
  }
}

export function offsetDrawing(d: Drawing, shift: (t: number) => number, dp: number): Drawing {
  const copy = { ...structuredClone(d), id: newId(), locked: undefined, hidden: undefined };
  moveDrawing(copy, d, 'body', 0, 0, shift, dp);
  return copy;
}

// Dark text on light bubble colours, white on the rest (Rec. 709 luma).
export function inkOn(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const luma = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
  return luma > 160 ? '#131722' : '#ffffff';
}
