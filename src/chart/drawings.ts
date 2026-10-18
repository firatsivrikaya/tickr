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
}

export type TwoPointKind = 'trend' | 'ray' | 'extended' | 'arrow' | 'rect' | 'fib' | 'measure' | 'channel';

export type TwoPoint = Common & { kind: TwoPointKind; t1: number; p1: number; t2: number; p2: number; offset?: number };

export type TextNote = Common & { kind: 'text'; t: number; p: number; text: string };

export type Drawing =
  | (Common & { kind: 'hline'; price: number })
  | (Common & { kind: 'vline'; time: number })
  | TwoPoint
  | TextNote;

export type DrawingKind = Drawing['kind'];
export type Tool = 'cursor' | DrawingKind;
export type Handle = 'body' | 'p1' | 'p2' | 'p3' | 'p4';

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIB_COLORS = ['#8a93a3', '#e0524f', '#e5953a', '#3fae6a', '#2fa3a8', '#4a7fd8', '#8a93a3'];
const DASHES: Record<DashStyle, number[]> = { solid: [], dashed: [7, 4], dotted: [1, 4] };
const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const DEFAULT_WIDTH = 1.5;

export const DRAWING_COLORS = ['#4c8dff', '#26b67f', '#ef4f5f', '#f0b429', '#a78bfa', '#3fb6c6', '#e8833a', '#8a93a3'];

export const newId = () => Math.random().toString(36).slice(2, 10);

export const isTwoPoint = (d: Drawing): d is TwoPoint => 't1' in d;

export const styleable = (kind: DrawingKind) => kind !== 'measure';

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

export function withAlpha(hex: string, alpha: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function colorOf(theme: Theme, d: Drawing) {
  return d.style?.color ?? (d.kind === 'text' ? theme.text : theme.drawing);
}

export function textFont(d: TextNote) {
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

export function textBox(v: DrawingView, d: TextNote) {
  const { ctx } = v;
  ctx.font = textFont(d);
  const lines = (d.text || ' ').split('\n');
  const size = 10 + 3 * (d.style?.width ?? 1);
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 10;
  const h = lines.length * size * 1.25 + 6;
  const left = v.x(d.t);
  const top = v.y(d.p) - h / 2;
  return { left, top, w, h, lines, size };
}

export function channelOffsetAt(v: DrawingView, d: TwoPoint, x: number, p: number) {
  const x1 = v.x(d.t1);
  const x2 = v.x(d.t2);
  const frac = x2 === x1 ? 0.5 : (x - x1) / (x2 - x1);
  return p - (d.p1 + (d.p2 - d.p1) * frac);
}

export function handlesOf(v: DrawingView, d: Drawing): [Handle, number, number][] {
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
  if (d.kind !== 'rect' && d.kind !== 'measure') return ends;
  return [...ends, ['p3', x1, y2], ['p4', x2, y1]];
}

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
  if (d.kind === 'vline') return Math.abs(x - v.x(d.time)) < 6 ? 'body' : null;
  if (d.kind === 'text') {
    const b = textBox(v, d);
    return x >= b.left - 4 && x <= b.left + b.w + 4 && y >= b.top - 4 && y <= b.top + b.h + 4 ? 'body' : null;
  }
  for (const [handle, hx, hy] of handlesOf(v, d)) if (Math.hypot(x - hx, y - hy) < 8) return handle;
  const { x1, y1, x2, y2 } = corners(v, d);
  if (d.kind === 'rect' || d.kind === 'measure') {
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

export function moveDrawing(d: Drawing, orig: Drawing, handle: Handle, t: number, p: number, shift: (t: number) => number, dp: number) {
  if (d.kind === 'hline' && orig.kind === 'hline') d.price = orig.price + dp;
  else if (d.kind === 'vline' && orig.kind === 'vline') d.time = shift(orig.time);
  else if (d.kind === 'text' && orig.kind === 'text') [d.t, d.p] = [shift(orig.t), orig.p + dp];
  else if (isTwoPoint(d) && isTwoPoint(orig)) {
    if (handle === 'p1') [d.t1, d.p1] = [t, p];
    else if (handle === 'p2') [d.t2, d.p2] = [t, p];
    else if (handle === 'p3' && d.kind === 'channel') d.offset = p - (orig.p1 + orig.p2) / 2;
    else if (handle === 'p3') [d.t1, d.p2] = [t, p];
    else if (handle === 'p4') [d.t2, d.p1] = [t, p];
    else [d.t1, d.t2, d.p1, d.p2] = [shift(orig.t1), shift(orig.t2), orig.p1 + dp, orig.p2 + dp];
  }
}

export function offsetDrawing(d: Drawing, shift: (t: number) => number, dp: number): Drawing {
  const copy = { ...structuredClone(d), id: newId(), locked: undefined };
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
  if (d.kind === 'hline') {
    const y = Math.round(v.y(d.price)) + 0.5;
    ctx.moveTo(0, y);
    ctx.lineTo(v.width, y);
    ctx.stroke();
  } else if (d.kind === 'vline') {
    const x = Math.round(v.x(d.time)) + 0.5;
    ctx.moveTo(x, v.top);
    ctx.lineTo(x, v.bottom);
    ctx.stroke();
  } else if (d.kind === 'text') {
    renderText(v, d, color, state);
  } else if (d.kind === 'rect') {
    const { x1, y1, x2, y2 } = corners(v, d);
    ctx.fillStyle = withAlpha(color, 0.12);
    ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  } else if (d.kind === 'fib') {
    renderFib(v, d);
  } else if (d.kind === 'measure') {
    ctx.setLineDash([]);
    renderMeasure(v, d);
  } else if (d.kind === 'channel') {
    renderChannel(v, d, color);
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
