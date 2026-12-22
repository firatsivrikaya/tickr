import type { Frames } from '../frames.ts';
import type { VolumeProfile } from '../indicators/profile';
import { legible, type Theme } from './theme';
import { FONT_FAMILY } from './fonts';

export type DashStyle = 'solid' | 'dashed' | 'dotted';

export interface FibLevel {
  value: number;
  color: string;
  on: boolean;
}

export type FibText = 'value' | 'percent' | 'none';
export type FibAlign = 'left' | 'center' | 'right';
export type FibRise = 'top' | 'middle' | 'bottom';

export interface FibStyle {
  levels?: FibLevel[];
  trend?: boolean;
  left?: boolean;
  right?: boolean;
  fill?: number;
  oneColor?: string;
  reverse?: boolean;
  prices?: boolean;
  text?: FibText;
  align?: FibAlign;
  rise?: FibRise;
  size?: number;
  log?: boolean;
}

export interface Fib extends Required<Omit<FibStyle, 'oneColor'>> {
  oneColor?: string;
  shown: FibLevel[];
}

export const LINE_ENDS = ['plain', 'arrow', 'extend'] as const;
export type LineEnd = (typeof LINE_ENDS)[number];
export type LineEnds = [LineEnd, LineEnd];

export const LINE_STATS = ['price', 'percent', 'bars', 'angle'] as const;
export type LineStat = (typeof LINE_STATS)[number];

export interface DrawingStyle {
  color?: string;
  width?: number;
  dash?: DashStyle;
  ends?: LineEnds;
  stats?: LineStat[];
  fib?: FibStyle;
}

interface Common {
  id: string;
  style?: DrawingStyle;
  locked?: boolean;
  hidden?: boolean;
  frames?: Frames;
  label?: string;
  labelH?: LabelH;
  labelV?: LabelV;
}

export const LABEL_H = ['left', 'center', 'right'] as const;
export const LABEL_V = ['top', 'middle', 'bottom'] as const;
export type LabelH = (typeof LABEL_H)[number];
export type LabelV = (typeof LABEL_V)[number];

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

export type Brush = Common & { kind: 'brush' | 'highlighter'; points: number[] };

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

export type Shape = Common & { kind: ShapeKind; points: number[]; bars?: number[]; src?: string };

export type TextNote = Common & { kind: TextKind; t: number; p: number; text: string };
export type TextKind = 'text' | 'pin' | 'signpost' | 'comment' | 'table' | 'icon';
const TEXT_KINDS = new Set<string>(['text', 'pin', 'signpost', 'comment', 'table', 'icon']);
export const isTextKind = (kind: string): kind is TextKind => TEXT_KINDS.has(kind);

export type Callout = Common & { kind: 'callout'; t: number; p: number; bt: number; bp: number; text: string };

export type Note = TextNote | Callout;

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
export type Pointer = 'cursor' | 'dot' | 'arrowcursor' | 'demo';
export type Tool = Pointer | 'eraser' | 'zoom' | DrawingKind;
export type Handle = 'body' | `p${number}`;

const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIB_EXTENSIONS = [0, 0.618, 1, 1.618, 2.618, 3.618, 4.236];
export const FIB_COLORS = ['#8a93a3', '#e0524f', '#e5953a', '#3fae6a', '#2fa3a8', '#4a7fd8', '#8a93a3'];
export const FIB_SLOTS = 24;
export const FIB_THEME_COLOR = 'theme';
export const FIB_SIZES = [10, 11, 12, 14, 16, 20, 24];
const FIB_SPARE = [1.272, 1.414, 1.618, 2, 2.272, 2.414, 2.618, 3, 3.272, 3.414, 3.618, 4, 4.236, 4.618, 4.764, -0.272, -0.618];
const FIB_POOL = [...FIB_LEVELS, ...FIB_SPARE];
const FIB_SPEED = [0, 0.25, 0.382, 0.5, 0.618, 0.75, 1];
const FIB_RADII = [0.236, 0.382, 0.5, 0.618, 0.786, 1];

export type FibOption = 'trend' | 'extend' | 'fill' | 'reverse' | 'prices' | 'place' | 'log' | 'color';

export interface FibTool {
  title: string;
  levels: number[];
  off?: number;
  tint?: number;
  spare?: number[];
  fill?: number;
  rise?: FibRise;
  options: readonly FibOption[];
}

const FULL: readonly FibOption[] = ['trend', 'extend', 'fill', 'reverse', 'prices', 'place', 'log'];
const FIB_TOOLS: Partial<Record<DrawingKind, FibTool>> = {
  fib: { title: 'Fib retracement', levels: FIB_LEVELS, fill: 0.08, options: FULL },
  fibext: { title: 'Fib extension', levels: FIB_EXTENSIONS, rise: 'top', options: FULL },
  fibchannel: { title: 'Fib channel', levels: FIB_LEVELS, fill: 0.06, options: ['fill', 'color'] },
  fibfan: { title: 'Fib speed resistance fan', levels: FIB_SPEED, off: 0, options: ['color'] },
  fibtime: { title: 'Trend-based fib time', levels: [0, 0.382, 0.5, 0.618, 1, 1.382, 1.618, 2, 2.382, 2.618, 3, 3.618, 4.236], options: ['trend'] },
  fibtimezone: { title: 'Fib time zone', levels: [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89], spare: [], options: [] },
  fibcircles: { title: 'Fib circles', levels: [...FIB_RADII, 1.618, 2.618], tint: 1, options: ['trend', 'color'] },
  fibarcs: { title: 'Fib speed resistance arcs', levels: FIB_RADII, tint: 1, options: ['trend', 'color'] },
  fibwedge: { title: 'Fib wedge', levels: FIB_RADII, tint: 1, options: ['color'] },
  pitchfan: { title: 'Pitchfan', levels: FIB_SPEED, options: ['color'] },
};
export const fibTool = (kind: DrawingKind) => FIB_TOOLS[kind];

function defaultLevels({ levels, off, tint = 0, spare = FIB_POOL.filter((l) => !levels.includes(l)) }: FibTool): FibLevel[] {
  return [...levels, ...spare].slice(0, FIB_SLOTS).map((value, k) => ({
    value,
    color: FIB_COLORS[(k + tint) % FIB_COLORS.length],
    on: k < levels.length && value !== off,
  }));
}
const HEX = /^#[0-9a-f]{6}$/i;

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

const KIND_ENDS: Partial<Record<DrawingKind, LineEnds>> = {
  trend: ['plain', 'plain'],
  ray: ['plain', 'extend'],
  extended: ['extend', 'extend'],
  arrow: ['plain', 'arrow'],
};
export const lineEnds = (d: Drawing): LineEnds | null => (KIND_ENDS[d.kind] ? (d.style?.ends ?? KIND_ENDS[d.kind]!) : null);

const LINE_KINDS = new Set<string>(['hline', 'hray', 'vline', 'trend', 'ray', 'extended', 'arrow']);
export const labelable = (kind: DrawingKind) => LINE_KINDS.has(kind);
export const styleable = (kind: DrawingKind) => kind !== 'measure' && kind !== 'long' && kind !== 'short' && kind !== 'vprofile';

export interface PositionStats {
  reward: number;
  risk: number;
  rewardPct: number;
  riskPct: number;
  ratio: number;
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
  ticks(change: number): string;
  span(t1: number, t2: number): string;
  outcome(d: Position): { hit: 'target' | 'stop'; time: number } | null;
  vwap(time: number): { start: number; from: number; to: number; x(i: number): number; y(i: number): number } | null;
  profile(t1: number, t2: number): VolumeProfile | null;
  regression(t1: number, t2: number): { t1: number; p1: number; t2: number; p2: number; deviation: number } | null;
  lastTime: number | null;
  barSpacing: number;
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
  const fib = d.style?.fib;
  const [one, zero] = fib?.reverse ? [d.p2, d.p1] : [d.p1, d.p2];
  return fib?.log && one > 0 && zero > 0 ? zero * (one / zero) ** level : zero + (one - zero) * level;
}

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T) => allowed.find((a) => a === value) ?? fallback;

function readFib(style: FibStyle, tool: FibTool): Fib {
  const stored = Array.isArray(style.levels)
    ? style.levels.filter((l) => l && Number.isFinite(l.value) && HEX.test(l.color)).slice(0, FIB_SLOTS)
    : defaultLevels(tool);
  const levels = stored.map((l) => ({ value: l.value, color: l.color, on: !!l.on }));
  const usual = tool.fill ?? 0;
  const fill = Number(style.fill ?? usual);
  return {
    levels,
    shown: levels.filter((l) => l.on).sort((a, b) => a.value - b.value),
    trend: style.trend !== false,
    left: !!style.left,
    right: !!style.right,
    fill: Number.isFinite(fill) ? Math.max(0, Math.min(1, fill)) : usual,
    oneColor: typeof style.oneColor === 'string' && (style.oneColor === FIB_THEME_COLOR || HEX.test(style.oneColor)) ? style.oneColor : undefined,
    reverse: !!style.reverse,
    prices: style.prices !== false,
    text: oneOf(style.text, ['value', 'percent', 'none'], 'value'),
    align: oneOf(style.align, ['left', 'center', 'right'], 'left'),
    rise: oneOf(style.rise, ['top', 'middle', 'bottom'], tool.rise ?? 'middle'),
    size: FIB_SIZES.find((s) => s === style.size) ?? 11,
    log: !!style.log,
  };
}

const PLAIN: FibStyle = {};
const fibs = new Map<FibTool, WeakMap<FibStyle, Fib>>();

export function fibOf(d: Drawing): Fib {
  const tool = FIB_TOOLS[d.kind] ?? FIB_TOOLS.fib!;
  const own = d.style?.fib;
  const style = own && typeof own === 'object' ? own : PLAIN;
  let read = fibs.get(tool);
  if (!read) {
    fibs.set(tool, (read = new WeakMap()));
  }
  let fib = read.get(style);
  if (!fib) {
    read.set(style, (fib = readFib(style, tool)));
  }
  return fib;
}

export const fibName = (value: number) => String(Number(value.toFixed(3)));
export const fibText = (fib: Fib, value: number) => (fib.text === 'value' ? fibName(value) : fib.text === 'percent' ? `${(value * 100).toFixed(2)}%` : '');
export const fibOneColor = (fib: Fib, theme: Theme) => (fib.oneColor === FIB_THEME_COLOR ? theme.text : fib.oneColor && legible(fib.oneColor, theme));

export function fibExtPrice(d: ThreePoint, level: number) {
  const fib = d.style?.fib;
  const reach = fib?.reverse ? -level : level;
  return fib?.log && d.p1 > 0 && d.p2 > 0 && d.p3 > 0 ? d.p3 * (d.p2 / d.p1) ** reach : d.p3 + (d.p2 - d.p1) * reach;
}

export function withAlpha(hex: string, alpha: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function colorOf(theme: Theme, d: Drawing) {
  return d.style?.color ? legible(d.style.color, theme) : d.kind === 'text' || d.kind === 'table' ? theme.text : theme.drawing;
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

type PriceSlot = [label: string, get: () => number, set: (price: number) => void];

function priceSlots(d: Drawing): PriceSlot[] {
  if (d.kind === 'hline' || d.kind === 'hray') {
    return [['Price', () => d.price, (v) => (d.price = v)]];
  }
  if (isPosition(d)) {
    return [
      ['Entry', () => d.entry, (v) => (d.entry = v)],
      ['Target', () => d.target, (v) => (d.target = v)],
      ['Stop', () => d.stop, (v) => (d.stop = v)],
    ];
  }
  if (d.kind === 'callout') {
    return [
      ['Point', () => d.p, (v) => (d.p = v)],
      ['Label', () => d.bp, (v) => (d.bp = v)],
    ];
  }
  if (isNote(d)) {
    return [['Price', () => d.p, (v) => (d.p = v)]];
  }
  if (isThreePoint(d)) {
    return [
      ['#1 price', () => d.p1, (v) => (d.p1 = v)],
      ['#2 price', () => d.p2, (v) => (d.p2 = v)],
      ['#3 price', () => d.p3, (v) => (d.p3 = v)],
    ];
  }
  if (isTwoPoint(d) && d.kind !== 'vprofile') {
    return [
      ['#1 price', () => d.p1, (v) => (d.p1 = v)],
      ['#2 price', () => d.p2, (v) => (d.p2 = v)],
    ];
  }
  if (isShape(d)) {
    return Array.from({ length: d.points.length / 2 }, (_, i): PriceSlot => [
      `#${i + 1} price`,
      () => d.points[2 * i + 1],
      (v) => (d.points[2 * i + 1] = v),
    ]);
  }
  return [];
}

export const drawingPrices = (d: Drawing) => priceSlots(d).map(([label, get]) => ({ label, price: get() }));

export function setDrawingPrices(d: Drawing, prices: readonly number[]) {
  priceSlots(d).forEach(([, , set], i) => {
    if (Number.isFinite(prices[i])) {
      set(prices[i]);
    }
  });
  if (isPosition(d)) {
    clampPosition(d);
  }
}

export const typedPrices = (shown: readonly string[], typed: readonly string[]) =>
  typed.map((text, i) => (text.trim() === '' || text === shown[i] ? NaN : Number(text.replace(/[,\s]/g, ''))));

export function offsetDrawing(d: Drawing, shift: (t: number) => number, dp: number): Drawing {
  const copy = { ...structuredClone(d), id: newId(), locked: undefined, hidden: undefined };
  moveDrawing(copy, d, 'body', 0, 0, shift, dp);
  return copy;
}

export function inkOn(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const luma = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
  return luma > 160 ? '#131722' : '#ffffff';
}
