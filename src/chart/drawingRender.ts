import { FONT_FAMILY } from './fonts';
import {
  colorOf,
  distToSegment,
  fibExtPrice,
  fibOneColor,
  fibOf,
  fibPrice,
  fibText,
  inkOn,
  isNote,
  isBrush,
  isPosition,
  isShape,
  isThreePoint,
  isTwoPoint,
  labelable,
  lineEnds,
  positionStats,
  textFont,
  withAlpha,
  type Callout,
  type Drawing,
  type DrawingKind,
  type DrawingView,
  type Fib,
  type FibRise,
  type Handle,
  type Note,
  type Position,
  type Shape,
  type TextNote,
  type ThreePoint,
  type TwoPoint,
} from './drawings';
import { arrowHead, DASHES, extend, hitShape, label, lineStats, renderShape, shapeHandles } from './shapes';
import { legible } from './theme';
import { numberText } from '../../shared/localeText';


const DEFAULT_WIDTH = 1.5;
const PIN_HEIGHT = 22;
const POST_HEIGHT = 46;
const COMMENT_TAIL = 12;
const CELL_PAD = 6;

function tableLayout(v: DrawingView, d: TextNote) {
  const { ctx } = v;
  ctx.font = textFont(d);
  const cells = (d.text || ' ').split('\n').map((row) => row.split('|').map((c) => c.trim()));
  const cols: number[] = [];
  for (const row of cells) {
    row.forEach((c, j) => (cols[j] = Math.max(cols[j] ?? 0, ctx.measureText(c).width + 2 * CELL_PAD)));
  }
  const width = cols.reduce((a, b) => a + b, 0);
  return { cells, cols, width, rowH: parseFloat(ctx.font) * 1.25 + 8 };
}

function points3(v: DrawingView, d: ThreePoint) {
  return { x1: v.x(d.t1), y1: v.y(d.p1), x2: v.x(d.t2), y2: v.y(d.p2), x3: v.x(d.t3), y3: v.y(d.p3) };
}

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
  const { left, right } = fibOf(d);
  return [left ? 0 : x3, right ? v.width : x3 + Math.max(40, Math.abs(x2 - x1))];
}

function nearPath(x: number, y: number, xs: (i: number) => number, ys: (i: number) => number, from: number, to: number) {
  for (let i = from; i < to; i++) {
    if (distToSegment(x, y, xs(i), ys(i), xs(i + 1), ys(i + 1)) < 6) {
      return true;
    }
  }
  return false;
}

function corners(v: DrawingView, d: TwoPoint) {
  return { x1: v.x(d.t1), y1: v.y(d.p1), x2: v.x(d.t2), y2: v.y(d.p2) };
}

function parallel(v: DrawingView, d: TwoPoint) {
  const off = d.offset ?? 0;
  return { x1: v.x(d.t1), y1: v.y(d.p1 + off), x2: v.x(d.t2), y2: v.y(d.p2 + off) };
}

function segment(v: DrawingView, d: TwoPoint) {
  const { x1, y1, x2, y2 } = corners(v, d);
  const ends = lineEnds(d);
  return extend(x1, y1, x2, y2, ends?.[0] === 'extend', ends?.[1] === 'extend');
}

export function textBox(v: DrawingView, d: Note) {
  const { ctx } = v;
  ctx.font = textFont(d);
  const lines = (d.text || ' ').split('\n');
  const size = parseFloat(ctx.font);
  const bubble = d.kind === 'callout' || d.kind === 'comment';
  const pad = bubble ? 8 : 5;
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 2 * pad;
  const h = lines.length * size * 1.25 + (bubble ? 10 : 6);
  if (d.kind === 'table') {
    const t = tableLayout(v, d);
    return { left: v.x(d.t), top: v.y(d.p), w: t.width, h: t.rowH * t.cells.length, lines, size, pad };
  }
  if (d.kind === 'comment') {
    return { left: v.x(d.t), top: v.y(d.p) - COMMENT_TAIL - h, w, h, lines, size, pad };
  }
  if (d.kind === 'icon') {
    return { left: v.x(d.t) - w / 2, top: v.y(d.p) - h / 2, w, h, lines, size, pad };
  }
  if (d.kind === 'pin' || d.kind === 'signpost') {
    const rise = d.kind === 'pin' ? PIN_HEIGHT + 6 : POST_HEIGHT;
    return { left: v.x(d.t) - w / 2, top: v.y(d.p) - rise - h, w, h, lines, size, pad };
  }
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

function profileBox(v: DrawingView, d: TwoPoint) {
  const p = v.profile(d.t1, d.t2);
  if (!p) {
    return null;
  }
  const [x1, x2] = [v.x(d.t1), v.x(d.t2)].sort((a, b) => a - b);
  const ends = [v.y(p.low), v.y(p.low + p.up.length * p.step)];
  return { p, x1, x2, top: Math.min(...ends), bottom: Math.max(...ends) };
}

export function handlesOf(v: DrawingView, d: Drawing): [Handle, number, number][] {
  if (d.kind === 'hray') {
    return [['p1', v.x(d.time), v.y(d.price)]];
  }
  if (d.kind === 'vprofile') {
    const b = profileBox(v, d);
    const y = b ? (b.top + b.bottom) / 2 : v.y(d.p1);
    return [
      ['p1', v.x(d.t1), y],
      ['p2', v.x(d.t2), y],
    ];
  }
  if (d.kind === 'callout') {
    return [['p1', v.x(d.t), v.y(d.p)]];
  }
  if (d.kind === 'avwap') {
    const line = v.vwap(d.time);
    return line ? [['p1', line.x(line.start), line.y(line.start)]] : [];
  }
  if (isShape(d)) {
    return shapeHandles(v, d).map(([x, y], i) => [`p${i + 1}`, x, y]);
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
  if (!isTwoPoint(d)) {
    return [];
  }
  const { x1, y1, x2, y2 } = corners(v, d);
  const ends: [Handle, number, number][] = [
    ['p1', x1, y1],
    ['p2', x2, y2],
  ];
  if (d.kind === 'channel') {
    const q = parallel(v, d);
    return [...ends, ['p3', (q.x1 + q.x2) / 2, (q.y1 + q.y2) / 2]];
  }
  if (!BOXES.has(d.kind)) {
    return ends;
  }
  return [...ends, ['p3', x1, y2], ['p4', x2, y1]];
}

const BOXES = new Set<DrawingKind>(['rect', 'ellipse', 'measure', 'pricerange', 'daterange']);

function insideQuad(x: number, y: number, pts: [number, number][]) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

export function hitDrawing(v: DrawingView, d: Drawing, x: number, y: number): Handle | null {
  if (d.kind === 'hline') {
    return Math.abs(y - v.y(d.price)) < 6 ? 'body' : null;
  }
  if (isBrush(d)) {
    const pts = d.points;
    return nearPath(x, y, (i) => v.x(pts[2 * i]), (i) => v.y(pts[2 * i + 1]), 0, pts.length / 2 - 1) ? 'body' : null;
  }
  if (d.kind === 'vline') {
    return Math.abs(x - v.x(d.time)) < 6 ? 'body' : null;
  }
  if (isNote(d)) {
    const b = textBox(v, d);
    const inBox = x >= b.left - 4 && x <= b.left + b.w + 4 && y >= b.top - 4 && y <= b.top + b.h + 4;
    if (d.kind === 'text' || d.kind === 'comment' || d.kind === 'table' || d.kind === 'icon') {
      return inBox ? 'body' : null;
    }
    if (d.kind === 'pin') {
      return Math.hypot(x - v.x(d.t), y - (v.y(d.p) - PIN_HEIGHT + 7)) < 10 ? 'body' : null;
    }
    if (d.kind === 'signpost') {
      return inBox || distToSegment(x, y, v.x(d.t), v.y(d.p), v.x(d.t), v.y(d.p) - POST_HEIGHT) < 6 ? 'body' : null;
    }
    const [tx, ty] = [v.x(d.t), v.y(d.p)];
    if (Math.hypot(x - tx, y - ty) < 8) {
      return 'p1';
    }
    if (inBox) {
      return 'p2';
    }
    return distToSegment(x, y, tx, ty, b.left + b.w / 2, b.top + b.h / 2) < 6 ? 'body' : null;
  }
  for (const [handle, hx, hy] of handlesOf(v, d)) {
    if (Math.hypot(x - hx, y - hy) < 8) {
      return handle;
    }
  }
  if (d.kind === 'hray') {
    return Math.abs(y - v.y(d.price)) < 6 && x >= v.x(d.time) - 6 ? 'body' : null;
  }
  if (d.kind === 'avwap') {
    const line = v.vwap(d.time);
    return line && nearPath(x, y, line.x, line.y, line.from, line.to) ? 'body' : null;
  }
  if (isThreePoint(d)) {
    return hitThreePoint(v, d, x, y) ? 'body' : null;
  }
  if (d.kind === 'anchoredvp') {
    const b = profileBox(v, anchoredRange(v, d));
    return b && x >= b.x1 && x <= b.x2 && y >= b.top && y <= b.bottom ? 'body' : null;
  }
  if (isShape(d)) {
    return hitShape(v, d, x, y) ? 'body' : null;
  }
  if (d.kind === 'vprofile') {
    const b = profileBox(v, d);
    return b && x >= b.x1 && x <= b.x2 && y >= b.top && y <= b.bottom ? 'body' : null;
  }
  if (isPosition(d)) {
    const b = positionBox(v, d);
    const top = Math.min(b.yTarget, b.yStop);
    const bottom = Math.max(b.yTarget, b.yStop);
    return x >= b.left && x <= b.right && y >= top && y <= bottom ? 'body' : null;
  }
  if (!isTwoPoint(d)) {
    return null;
  }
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
    const fib = fibOf(d);
    const left = fib.left ? 0 : Math.min(x1, x2);
    const right = fib.right ? v.width : Math.max(x1, x2);
    const onLevel = x >= left && x <= right && fib.shown.some((l) => Math.abs(y - v.y(fibPrice(d, l.value))) < 5);
    return onLevel || (fib.trend && distToSegment(x, y, x1, y1, x2, y2) < 5) ? 'body' : null;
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

const BOX_STEP = 8;

function pointsOn(v: DrawingView, d: Drawing): [number, number][] {
  if (isBrush(d)) {
    return [[v.x(d.points[0]), v.y(d.points[1])]];
  }
  if (isNote(d)) {
    const b = textBox(v, d);
    return [[b.left + b.w / 2, b.top + b.h / 2]];
  }
  return handlesOf(v, d).map(([, x, y]) => [x, y]);
}

// A drawing that is in a box is wholly in it, points and all, or crosses its edge.
export function touchesBox(v: DrawingView, d: Drawing, x1: number, y1: number, x2: number, y2: number) {
  const [left, right, top, bottom] = [Math.min(x1, x2), Math.max(x1, x2), Math.min(y1, y2), Math.max(y1, y2)];
  if (pointsOn(v, d).some(([x, y]) => x >= left && x <= right && y >= top && y <= bottom)) {
    return true;
  }
  for (let x = left; x < right + BOX_STEP; x += BOX_STEP) {
    const at = Math.min(x, right);
    if (hitDrawing(v, d, at, top) || hitDrawing(v, d, at, bottom)) {
      return true;
    }
  }
  for (let y = top; y < bottom + BOX_STEP; y += BOX_STEP) {
    const at = Math.min(y, bottom);
    if (hitDrawing(v, d, left, at) || hitDrawing(v, d, right, at)) {
      return true;
    }
  }
  return false;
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
    const onLevel = x >= left && x <= right && fibOf(d).shown.some((l) => Math.abs(y - v.y(fibExtPrice(d, l.value))) < 5);
    return onLevel || (fibOf(d).trend && (distToSegment(x, y, x1, y1, x2, y2) < 5 || distToSegment(x, y, x2, y2, x3, y3) < 5));
  }
  const f = pitchfork(v, d);
  return (
    distToSegment(x, y, f.x1, f.y1, f.ex, f.ey) < 6 ||
    distToSegment(x, y, f.x2, f.y2, f.x2 + f.dx, f.y2 + f.dy) < 6 ||
    distToSegment(x, y, f.x3, f.y3, f.x3 + f.dx, f.y3 + f.dy) < 6 ||
    distToSegment(x, y, x2, y2, x3, y3) < 6
  );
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
  } else if (isBrush(d)) {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (d.kind === 'highlighter') {
      ctx.strokeStyle = withAlpha(color, 0.35);
      ctx.lineWidth = 6 + 4 * (d.style?.width ?? 1);
    }
    for (let i = 0; i < d.points.length; i += 2) {
      ctx.lineTo(v.x(d.points[i]), v.y(d.points[i + 1]));
    }
    ctx.stroke();
  } else if (d.kind === 'anchoredvp') {
    renderProfile(v, anchoredRange(v, d));
  } else if (isShape(d)) {
    renderShape(v, d, color);
  } else if (isThreePoint(d)) {
    renderThreePoint(v, d, color);
  } else if (d.kind === 'vline') {
    const x = Math.round(v.x(d.time)) + 0.5;
    ctx.moveTo(x, v.top);
    ctx.lineTo(x, v.bottom);
    ctx.stroke();
  } else if (d.kind === 'text') {
    renderText(v, d, color, state);
  } else if (d.kind === 'pin' || d.kind === 'signpost') {
    renderMarkedText(v, d, color, state);
  } else if (d.kind === 'comment') {
    renderComment(v, d, color, state);
  } else if (d.kind === 'table') {
    renderTable(v, d, color, state);
  } else if (d.kind === 'icon') {
    const b = textBox(v, d);
    ctx.font = textFont(d);
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(d.text, b.left + b.w / 2, b.top + b.h / 2);
    if (state !== 'normal') {
      selectionBox(v, b, color);
    }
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
  } else if (d.kind === 'vprofile') {
    renderProfile(v, d);
  } else if (d.kind === 'fib') {
    renderFib(v, d);
  } else if (d.kind === 'measure') {
    ctx.setLineDash([]);
    renderMeasure(v, d);
  } else if (d.kind === 'channel') {
    renderChannel(v, d, color);
  } else if (isPosition(d)) {
    renderPosition(v, d);
  } else if (isTwoPoint(d)) {
    const [x1, y1, x2, y2] = segment(v, d);
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    const ends = lineEnds(d);
    if (ends?.[0] === 'arrow') {
      arrowHead(ctx, x2, y2, x1, y1, color, ctx.lineWidth);
    }
    if (ends?.[1] === 'arrow') {
      arrowHead(ctx, x1, y1, x2, y2, color, ctx.lineWidth);
    }
    if (d.style?.stats?.length) {
      lineStats(v, d.style.stats, [d.t1, d.p1, d.t2, d.p2], color);
    }
  }
  ctx.setLineDash([]);
  ctx.lineCap = 'butt';
  if (d.label && labelable(d.kind)) {
    renderLineLabel(v, d, d.label, color);
  }
  if (state !== 'normal') {
    renderHandles(v, d, color);
  }
  ctx.lineWidth = 1;
}

function lineSpan(v: DrawingView, d: Drawing): [number, number, number, number] | null {
  if (d.kind === 'hline' || d.kind === 'hray') {
    const y = v.y(d.price);
    return [d.kind === 'hray' ? Math.max(0, v.x(d.time)) : 0, y, v.width, y];
  }
  if (d.kind === 'vline') {
    const x = v.x(d.time);
    return [x, v.bottom, x, v.top];
  }
  if (isTwoPoint(d)) {
    const { x1, y1, x2, y2 } = corners(v, d);
    return [x1, y1, x2, y2];
  }
  return null;
}

function renderLineLabel(v: DrawingView, d: Drawing, text: string, color: string) {
  const span = lineSpan(v, d);
  if (!span) {
    return;
  }
  const [x1, y1, x2, y2] = span;
  let angle = Math.atan2(y2 - y1, x2 - x1);
  if (angle > Math.PI / 2 || angle <= -Math.PI / 2) {
    angle += Math.PI;
  }
  const half = Math.hypot(x2 - x1, y2 - y1) / 2;
  const h = d.labelH ?? 'center';
  const vAlign = d.labelV ?? 'top';
  const { ctx } = v;
  ctx.save();
  ctx.translate((x1 + x2) / 2, (y1 + y2) / 2);
  ctx.rotate(angle);
  ctx.font = `${12 + 2 * (d.style?.width ?? 1)}px ${FONT_FAMILY}`;
  ctx.fillStyle = color;
  ctx.textAlign = h;
  ctx.textBaseline = vAlign === 'top' ? 'bottom' : vAlign === 'bottom' ? 'top' : 'middle';
  const x = h === 'left' ? 4 - half : h === 'right' ? half - 4 : 0;
  ctx.fillText(text, x, vAlign === 'top' ? -4 : vAlign === 'bottom' ? 4 : 0);
  ctx.restore();
}

function renderVwap(v: DrawingView, time: number) {
  const { ctx } = v;
  const line = v.vwap(time);
  if (!line) {
    return;
  }
  for (let i = line.from; i <= line.to; i++) {
    ctx.lineTo(line.x(i), line.y(i));
  }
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
  const { x1, y1, x2, y2, x3, y3 } = points3(v, d);
  const [left, right] = fibExtSpan(v, d);
  renderFibLevels(v, fibOf(d), (level) => fibExtPrice(d, level), left, right, [x1, y1, x2, y2, x3, y3]);
}

function renderProfile(v: DrawingView, d: TwoPoint) {
  const b = profileBox(v, d);
  if (!b) {
    return;
  }
  const { ctx, theme } = v;
  const { p, x1, x2 } = b;
  let max = 0;
  for (let r = 0; r < p.up.length; r++) {
    max = Math.max(max, p.up[r] + p.down[r]);
  }
  if (!(max > 0)) {
    return;
  }
  ctx.fillStyle = withAlpha(theme.drawing, 0.05);
  ctx.fillRect(x1, b.top, x2 - x1, b.bottom - b.top);
  const width = Math.max(20, (x2 - x1) * 0.7);
  const colors = [withAlpha(theme.up, 0.25), withAlpha(theme.down, 0.25), withAlpha(theme.up, 0.55), withAlpha(theme.down, 0.55)];
  for (let r = 0; r < p.up.length; r++) {
    const [ya, yb] = [v.y(p.low + r * p.step), v.y(p.low + (r + 1) * p.step)];
    const top = Math.min(ya, yb);
    const height = Math.abs(ya - yb);
    const h = Math.max(1, height > 3 ? height - 1 : height);
    const inValue = r >= p.valueLow && r <= p.valueHigh ? 2 : 0;
    const upW = (width * p.up[r]) / max;
    ctx.fillStyle = colors[inValue];
    ctx.fillRect(x1, top, upW, h);
    ctx.fillStyle = colors[inValue + 1];
    ctx.fillRect(x1 + upW, top, (width * p.down[r]) / max, h);
  }
  const y = Math.round(v.y(p.low + (p.poc + 0.5) * p.step)) + 0.5;
  ctx.strokeStyle = theme.alert;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
}

function anchoredRange(v: DrawingView, d: Shape): TwoPoint {
  const [t, p] = d.points;
  return { id: d.id, kind: 'vprofile', t1: t, p1: p, t2: Math.max(t, v.lastTime ?? t), p2: p };
}

function renderRange(v: DrawingView, d: TwoPoint, color: string) {
  const { ctx } = v;
  const { x1, y1, x2, y2 } = corners(v, d);
  const [left, top] = [Math.min(x1, x2), Math.min(y1, y2)];
  const [w, h] = [Math.abs(x2 - x1), Math.abs(y2 - y1)];
  ctx.fillStyle = withAlpha(color, 0.2);
  ctx.fillRect(left, top, w, h);
  const price = d.kind === 'pricerange';
  const [ax1, ay1, ax2, ay2] = price ? [left + w / 2, y1, left + w / 2, y2] : [x1, top + h / 2, x2, top + h / 2];
  if (price) {
    ctx.moveTo(left, y1);
    ctx.lineTo(left + w, y1);
    ctx.moveTo(left, y2);
    ctx.lineTo(left + w, y2);
  } else {
    ctx.moveTo(x1, top);
    ctx.lineTo(x1, top + h);
    ctx.moveTo(x2, top);
    ctx.lineTo(x2, top + h);
  }
  ctx.moveTo(ax1, ay1);
  ctx.lineTo(ax2, ay2);
  ctx.stroke();
  arrowHead(ctx, ax1, ay1, ax2, ay2, color, 1);
  const change = d.p2 - d.p1;
  const pct = d.p1 ? (change / d.p1) * 100 : 0;
  const text = price ? `${v.price(change)} (${pct.toFixed(2)}%) ${v.ticks(change)}` : v.span(d.t1, d.t2);
  label(v, [text], left + w / 2, price && change < 0 ? top + h + 6 : top - 27, color, 'center');
}

function renderHandles(v: DrawingView, d: Drawing, color: string) {
  const { ctx, theme } = v;
  const points: [number, number][] = handlesOf(v, d).map(([, x, y]) => [x, y]);
  if (d.kind === 'hline') {
    points.push([v.width / 2, v.y(d.price)]);
  }
  if (d.kind === 'vline') {
    points.push([v.x(d.time), (v.top + v.bottom) / 2]);
  }
  ctx.lineWidth = 1.5;
  ctx.fillStyle = d.locked ? theme.levels : theme.background;
  ctx.strokeStyle = d.locked ? theme.levels : color;
  for (const [hx, hy] of points) {
    ctx.beginPath();
    if (d.locked) {
      ctx.rect(hx - 3, hy - 3, 6, 6);
    } else {
      ctx.arc(hx, hy, 4, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();
  }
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

function renderMarkedText(v: DrawingView, d: TextNote, color: string, state: 'normal' | 'hover' | 'active') {
  const { ctx } = v;
  const [x, y] = [v.x(d.t), v.y(d.p)];
  ctx.setLineDash([]);
  if (d.kind === 'signpost') {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y - POST_HEIGHT);
    ctx.stroke();
  } else {
    const head = y - PIN_HEIGHT + 7;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, head, 7, Math.PI * 0.8, Math.PI * 2.2);
    ctx.lineTo(x, y);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = v.theme.background;
    ctx.beginPath();
    ctx.arc(x, head, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
  if (d.kind === 'signpost' || state !== 'normal') {
    renderText(v, d, color, d.kind === 'signpost' ? 'hover' : state);
  }
}

function selectionBox(v: DrawingView, b: { left: number; top: number; w: number; h: number }, color: string) {
  const { ctx } = v;
  ctx.strokeStyle = withAlpha(color, 0.6);
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.strokeRect(b.left - 2, b.top - 2, b.w + 4, b.h + 4);
  ctx.setLineDash([]);
}

function renderComment(v: DrawingView, d: TextNote, color: string, state: 'normal' | 'hover' | 'active') {
  const { ctx } = v;
  const b = textBox(v, d);
  const [x, y] = [v.x(d.t), v.y(d.p)];
  ctx.setLineDash([]);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(b.left, b.top, b.w, b.h, 8);
  ctx.moveTo(x + 4, b.top + b.h - 1);
  ctx.lineTo(x, y);
  ctx.lineTo(x + 16, b.top + b.h - 1);
  ctx.fill();
  if (state !== 'normal') {
    selectionBox(v, b, color);
  }
  ctx.font = textFont(d);
  ctx.fillStyle = inkOn(color);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  b.lines.forEach((line, i) => ctx.fillText(line, b.left + b.pad, b.top + 5 + i * b.size * 1.25));
}

function renderTable(v: DrawingView, d: TextNote, color: string, state: 'normal' | 'hover' | 'active') {
  const { ctx, theme } = v;
  const t = tableLayout(v, d);
  const [left, top] = [v.x(d.t), v.y(d.p)];
  const h = t.rowH * t.cells.length;
  ctx.setLineDash([]);
  ctx.fillStyle = withAlpha(theme.background, 0.9);
  ctx.fillRect(left, top, t.width, h);
  ctx.fillStyle = withAlpha(color, 0.12);
  ctx.fillRect(left, top, t.width, t.rowH);
  ctx.strokeStyle = withAlpha(color, state === 'normal' ? 0.35 : 0.8);
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i <= t.cells.length; i++) {
    ctx.moveTo(left, Math.round(top + i * t.rowH) + 0.5);
    ctx.lineTo(left + t.width, Math.round(top + i * t.rowH) + 0.5);
  }
  for (let j = 0, cx = left; j <= t.cols.length; cx += t.cols[j] ?? 0, j++) {
    ctx.moveTo(Math.round(cx) + 0.5, top);
    ctx.lineTo(Math.round(cx) + 0.5, top + h);
  }
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  t.cells.forEach((row, i) => {
    let cx = left;
    row.forEach((c, j) => {
      ctx.fillText(c, cx + CELL_PAD, top + (i + 0.5) * t.rowH);
      cx += t.cols[j];
    });
  });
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
  if (s.riskAmount !== null) {
    lines.push(`Risk ${numberText(s.riskAmount, 'en-US', { maximumFractionDigits: 2 })}`);
  }
  if (outcome) {
    lines.push(outcome.hit === 'target' ? 'Target hit' : 'Stop hit');
  }
  const labelY = targetAbove ? b.yEntry + 4 : b.yEntry - 8 - lines.length * 15;
  label(v, lines, mid, labelY, theme.labelBg, 'center');
}

export function bellAnchor(v: DrawingView, d: Drawing): [number, number] | null {
  if (isPosition(d)) {
    return [Math.min(v.width - 10, positionBox(v, d).right + 12), v.y(d.entry) - 12];
  }
  if (d.kind === 'hline') {
    return [v.width - 80, v.y(d.price) - 12];
  }
  if (d.kind === 'hray') {
    return [Math.min(v.width - 10, v.x(d.time) + 12), v.y(d.price) - 12];
  }
  if (isThreePoint(d)) {
    const { x1, y1 } = points3(v, d);
    return [Math.min(v.width - 10, x1 + 12), y1 - 12];
  }
  if (isShape(d) && d.points.length >= 4) {
    const [x, y] = shapeHandles(v, d)[1];
    return [Math.min(v.width - 10, x + 12), y - 12];
  }
  if (!isTwoPoint(d)) {
    return null;
  }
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

function fibLabel(v: DrawingView, fib: Fib, value: number, price: number) {
  const level = fibText(fib, value);
  if (!fib.prices) {
    return level;
  }
  return level ? `${level} (${v.price(price)})` : v.price(price);
}

const FIB_BASELINE: Record<FibRise, CanvasTextBaseline> = { top: 'bottom', middle: 'middle', bottom: 'top' };
const FIB_LIFT: Record<FibRise, number> = { top: -3, middle: 0, bottom: 3 };

function renderFib(v: DrawingView, d: TwoPoint) {
  const fib = fibOf(d);
  const { x1, y1, x2, y2 } = corners(v, d);
  const left = fib.left ? 0 : Math.min(x1, x2);
  const right = fib.right ? v.width : Math.max(x1, x2);
  renderFibLevels(v, fib, (level) => fibPrice(d, level), left, right, [x1, y1, x2, y2]);
}

function renderFibLevels(v: DrawingView, fib: Fib, priceAt: (level: number) => number, left: number, right: number, trend: number[]) {
  const { ctx } = v;
  const outside = fib.rise === 'middle';
  const one = fibOneColor(fib, v.theme);
  const anchor: [number, CanvasTextAlign] =
    fib.align === 'center'
      ? [(left + right) / 2, 'center']
      : fib.align === 'left'
        ? outside && !fib.left
          ? [left - 6, 'right']
          : [left + 4, 'left']
        : outside && !fib.right
          ? [right + 6, 'left']
          : [right - 4, 'right'];
  if (fib.fill > 0) {
    for (let k = 1; k < fib.shown.length; k++) {
      const a = v.y(priceAt(fib.shown[k - 1].value));
      const b = v.y(priceAt(fib.shown[k].value));
      ctx.fillStyle = withAlpha(one ?? legible(fib.shown[k].color, v.theme), fib.fill);
      ctx.fillRect(left, Math.min(a, b), right - left, Math.abs(b - a));
    }
  }
  ctx.font = `${fib.size}px ${FONT_FAMILY}`;
  ctx.textAlign = anchor[1];
  ctx.textBaseline = FIB_BASELINE[fib.rise];
  for (const level of fib.shown) {
    const price = priceAt(level.value);
    const y = Math.round(v.y(price)) + 0.5;
    const color = one ?? legible(level.color, v.theme);
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    const text = fibLabel(v, fib, level.value, price);
    if (text) {
      ctx.fillStyle = color;
      ctx.fillText(text, anchor[0], y + FIB_LIFT[fib.rise]);
    }
  }
  if (!fib.trend) {
    return;
  }
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = withAlpha(v.theme.drawing, 0.7);
  ctx.beginPath();
  for (let i = 0; i < trend.length; i += 2) {
    ctx.lineTo(trend[i], trend[i + 1]);
  }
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
