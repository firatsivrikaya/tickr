import type { Theme } from './theme';

export type TwoPointKind = 'trend' | 'ray' | 'extended' | 'rect' | 'fib' | 'measure';

export type TwoPoint = { id: string; kind: TwoPointKind; t1: number; p1: number; t2: number; p2: number };

export type Drawing = { id: string; kind: 'hline'; price: number } | { id: string; kind: 'vline'; time: number } | TwoPoint;

export type DrawingKind = Drawing['kind'];
export type Tool = 'cursor' | DrawingKind;
export type Handle = 'body' | 'p1' | 'p2' | 'p3' | 'p4';

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIB_COLORS = ['#8a93a3', '#e0524f', '#e5953a', '#3fae6a', '#2fa3a8', '#4a7fd8', '#8a93a3'];

export const newId = () => Math.random().toString(36).slice(2, 10);

export const isTwoPoint = (d: Drawing): d is TwoPoint => 't1' in d;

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

function corners(v: DrawingView, d: TwoPoint) {
  return { x1: v.x(d.t1), y1: v.y(d.p1), x2: v.x(d.t2), y2: v.y(d.p2) };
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

export function handlesOf(v: DrawingView, d: Drawing): [Handle, number, number][] {
  if (!isTwoPoint(d)) return [];
  const { x1, y1, x2, y2 } = corners(v, d);
  const ends: [Handle, number, number][] = [
    ['p1', x1, y1],
    ['p2', x2, y2],
  ];
  if (d.kind !== 'rect' && d.kind !== 'measure') return ends;
  return [...ends, ['p3', x1, y2], ['p4', x2, y1]];
}

export function hitDrawing(v: DrawingView, d: Drawing, x: number, y: number): Handle | null {
  if (d.kind === 'hline') return Math.abs(y - v.y(d.price)) < 6 ? 'body' : null;
  if (d.kind === 'vline') return Math.abs(x - v.x(d.time)) < 6 ? 'body' : null;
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
  const [sx1, sy1, sx2, sy2] = segment(v, d);
  return distToSegment(x, y, sx1, sy1, sx2, sy2) < 6 ? 'body' : null;
}

export function moveDrawing(d: Drawing, orig: Drawing, handle: Handle, t: number, p: number, shift: (t: number) => number, dp: number) {
  if (d.kind === 'hline' && orig.kind === 'hline') d.price = orig.price + dp;
  else if (d.kind === 'vline' && orig.kind === 'vline') d.time = shift(orig.time);
  else if (isTwoPoint(d) && isTwoPoint(orig)) {
    if (handle === 'p1') [d.t1, d.p1] = [t, p];
    else if (handle === 'p2') [d.t2, d.p2] = [t, p];
    else if (handle === 'p3') [d.t1, d.p2] = [t, p];
    else if (handle === 'p4') [d.t2, d.p1] = [t, p];
    else [d.t1, d.t2, d.p1, d.p2] = [shift(orig.t1), shift(orig.t2), orig.p1 + dp, orig.p2 + dp];
  }
}

export function renderDrawing(v: DrawingView, d: Drawing, state: 'normal' | 'hover' | 'active') {
  const { ctx, theme } = v;
  const color = state === 'active' ? theme.drawingSelected : theme.drawing;
  ctx.strokeStyle = color;
  ctx.lineWidth = state === 'normal' ? 1.5 : 2;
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
  } else if (d.kind === 'rect') {
    const { x1, y1, x2, y2 } = corners(v, d);
    ctx.fillStyle = withAlpha(theme.drawing, 0.12);
    ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  } else if (d.kind === 'fib') {
    renderFib(v, d);
  } else if (d.kind === 'measure') {
    renderMeasure(v, d);
  } else {
    const [x1, y1, x2, y2] = segment(v, d);
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  if (state !== 'normal') {
    ctx.fillStyle = theme.background;
    ctx.strokeStyle = color;
    for (const [, hx, hy] of handlesOf(v, d)) {
      ctx.beginPath();
      ctx.arc(hx, hy, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.lineWidth = 1;
}

function label(v: DrawingView, text: string[], x: number, y: number, bg: string, align: 'left' | 'center') {
  const { ctx } = v;
  ctx.font = '11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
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
  ctx.font = '11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 1;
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
