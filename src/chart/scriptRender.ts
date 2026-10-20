import type { Candle } from '../data/types';
import type { ScriptBox, ScriptDrawings, ScriptLabel, ScriptLine, ScriptTable } from '../indicators/registry';
import { FONT_FAMILY } from './fonts';
import type { PriceScale, TimeScale } from './scales';
import type { Theme } from './theme';

const LABEL_SIZES = { auto: 11, tiny: 9, small: 10, normal: 12, large: 15, huge: 20 } as const;

export interface ScriptView {
  ctx: CanvasRenderingContext2D;
  time: TimeScale;
  theme: Theme;
  candles: Candle[];
  intervalMs: number;
  plotW: number;
  plotH: number;
}

// Where a script's x lands on the bar axis: a bar index as it is, a time by finding its bar, past the last bar by
// counting intervals forward.
function scriptX(v: ScriptView, x: number, xloc: 'bar' | 'time') {
  if (xloc === 'bar') {
    return x;
  }
  const c = v.candles;
  const n = c.length;
  if (n === 0 || !Number.isFinite(x)) {
    return NaN;
  }
  if (x >= c[n - 1].time) {
    return n - 1 + (x - c[n - 1].time) / v.intervalMs;
  }
  if (x <= c[0].time) {
    return (x - c[0].time) / v.intervalMs;
  }
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (c[mid].time <= x) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo + (x - c[lo].time) / (c[hi].time - c[lo].time);
}

function dash(v: ScriptView, style: ScriptLine['style'], width: number) {
  v.ctx.setLineDash(style === 'dashed' ? [6 * width, 4 * width] : style === 'dotted' ? [width, 2 * width] : []);
}

export function drawScriptDrawings(v: ScriptView, drawings: ScriptDrawings, scale: PriceScale) {
  const { ctx } = v;
  for (const { shape } of drawings.boxes) {
    drawScriptBox(v, shape, scale);
  }
  ctx.lineCap = 'butt';
  for (const { shape } of drawings.lines) {
    drawScriptLine(v, shape, scale);
  }
  ctx.setLineDash([]);
  for (const { shape } of drawings.labels) {
    drawScriptLabel(v, shape, scale);
  }
  for (const { shape } of drawings.tables) {
    drawScriptTable(v, shape, scale);
  }
}

// A table pinned to one of nine places in its pane, each column as wide as its widest text.
function drawScriptTable(v: ScriptView, t: ScriptTable, scale: PriceScale) {
  const { ctx } = v;
  const padX = 6;
  const padY = 4;
  const widths = new Array<number>(t.columns).fill(0);
  const heights = new Array<number>(t.rows).fill(0);
  const covered = new Set<number>();
  const spans = new Map<number, { c1: number; r1: number }>();
  for (const m of t.merges) {
    spans.set(m.r0 * t.columns + m.c0, { c1: m.c1, r1: m.r1 });
    for (let r = m.r0; r <= m.r1; r++) {
      for (let c = m.c0; c <= m.c1; c++) {
        if (r !== m.r0 || c !== m.c0) {
          covered.add(r * t.columns + c);
        }
      }
    }
  }
  t.cells.forEach((cell, k) => {
    if (!cell || covered.has(k) || spans.has(k)) {
      return;
    }
    ctx.font = `${LABEL_SIZES[cell.size]}px ${FONT_FAMILY}`;
    const lines = cell.text.split('\n');
    const w = lines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 0);
    const c = k % t.columns;
    const r = Math.floor(k / t.columns);
    widths[c] = Math.max(widths[c], w + 2 * padX);
    heights[r] = Math.max(heights[r], lines.length * (LABEL_SIZES[cell.size] + 3) + 2 * padY - 3);
  });
  const width = widths.reduce((a, b) => a + b, 0);
  const height = heights.reduce((a, b) => a + b, 0);
  if (width === 0 || height === 0) {
    return;
  }
  const margin = 8;
  const [vertical, h] = t.position.split('_');
  const left = h === 'left' ? margin : h === 'right' ? v.plotW - width - margin : (v.plotW - width) / 2;
  const top = vertical === 'top' ? scale.top + margin : vertical === 'bottom' ? scale.top + scale.height - height - margin : scale.top + (scale.height - height) / 2;
  if (t.bgColor) {
    ctx.fillStyle = t.bgColor;
    ctx.fillRect(left, top, width, height);
  }
  const colX = (c: number) => left + widths.slice(0, c).reduce((a, b) => a + b, 0);
  const rowY = (r: number) => top + heights.slice(0, r).reduce((a, b) => a + b, 0);
  t.cells.forEach((cell, k) => {
    if (!cell || covered.has(k)) {
      return;
    }
    const c = k % t.columns;
    const r = Math.floor(k / t.columns);
    const span = spans.get(k);
    const x0 = colX(c);
    const y0 = rowY(r);
    const x1 = span ? colX(Math.min(span.c1, t.columns - 1) + 1) : x0 + widths[c];
    const y1 = span ? rowY(Math.min(span.r1, t.rows - 1) + 1) : y0 + heights[r];
    if (cell.bgColor) {
      ctx.fillStyle = cell.bgColor;
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
    if (t.borderColor && t.borderWidth > 0) {
      ctx.strokeStyle = t.borderColor;
      ctx.lineWidth = t.borderWidth;
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    }
    if (!cell.textColor || !cell.text) {
      return;
    }
    const size = LABEL_SIZES[cell.size];
    ctx.font = `${size}px ${FONT_FAMILY}`;
    ctx.fillStyle = cell.textColor;
    ctx.textAlign = cell.halign;
    ctx.textBaseline = 'top';
    const lines = cell.text.split('\n');
    const blockH = lines.length * (size + 3) - 3;
    const ty = cell.valign === 'top' ? y0 + padY : cell.valign === 'bottom' ? y1 - padY - blockH : (y0 + y1 - blockH) / 2;
    const tx = cell.halign === 'left' ? x0 + padX : cell.halign === 'right' ? x1 - padX : (x0 + x1) / 2;
    lines.forEach((l, i) => ctx.fillText(l, tx, ty + i * (size + 3)));
  });
  if (t.frameColor && t.frameWidth > 0) {
    ctx.strokeStyle = t.frameColor;
    ctx.lineWidth = t.frameWidth;
    ctx.strokeRect(left, top, width, height);
  }
}

function drawScriptBox(v: ScriptView, b: ScriptBox, scale: PriceScale) {
  const { ctx, time } = v;
  const l = scriptX(v, b.left, b.xloc);
  const r = scriptX(v, b.right, b.xloc);
  if (!(Number.isFinite(l) && Number.isFinite(r) && Number.isFinite(b.top) && Number.isFinite(b.bottom))) {
    return;
  }
  const x0 = b.extend === 'left' || b.extend === 'both' ? 0 : time.x(Math.min(l, r));
  const x1 = b.extend === 'right' || b.extend === 'both' ? v.plotW : time.x(Math.max(l, r));
  const y0 = scale.y(Math.max(b.top, b.bottom));
  const y1 = scale.y(Math.min(b.top, b.bottom));
  if (b.bgColor) {
    ctx.fillStyle = b.bgColor;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  }
  if (b.borderColor && b.borderWidth > 0) {
    ctx.strokeStyle = b.borderColor;
    ctx.lineWidth = b.borderWidth;
    dash(v, b.borderStyle, b.borderWidth);
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.setLineDash([]);
  }
  if (b.text && b.textColor) {
    ctx.font = `${LABEL_SIZES[b.textSize]}px ${FONT_FAMILY}`;
    ctx.fillStyle = b.textColor;
    ctx.textAlign = b.halign;
    ctx.textBaseline = b.valign === 'top' ? 'top' : b.valign === 'bottom' ? 'bottom' : 'middle';
    const tx = b.halign === 'left' ? x0 + 4 : b.halign === 'right' ? x1 - 4 : (x0 + x1) / 2;
    const ty = b.valign === 'top' ? y0 + 3 : b.valign === 'bottom' ? y1 - 3 : (y0 + y1) / 2;
    ctx.fillText(b.text, tx, ty);
  }
}

function drawScriptLine(v: ScriptView, l: ScriptLine, scale: PriceScale) {
  const { ctx, time } = v;
  if (!l.color) {
    return;
  }
  const i1 = scriptX(v, l.x1, l.xloc);
  const i2 = scriptX(v, l.x2, l.xloc);
  if (!(Number.isFinite(i1) && Number.isFinite(i2) && Number.isFinite(l.y1) && Number.isFinite(l.y2))) {
    return;
  }
  let ax = time.x(i1);
  let ay = scale.y(l.y1);
  let bx = time.x(i2);
  let by = scale.y(l.y2);
  if (l.extend !== 'none' && ax !== bx) {
    const slope = (by - ay) / (bx - ax);
    const [lx, ly, rx, ry] = ax < bx ? [ax, ay, bx, by] : [bx, by, ax, ay];
    const left = l.extend === 'left' || l.extend === 'both';
    const right = l.extend === 'right' || l.extend === 'both';
    [ax, ay] = left ? [0, ly - slope * lx] : [lx, ly];
    [bx, by] = right ? [v.plotW, ry + slope * (v.plotW - rx)] : [rx, ry];
  } else if (l.extend !== 'none') {
    [ay, by] = [0, v.plotH];
  }
  ctx.strokeStyle = l.color;
  ctx.lineWidth = l.width;
  dash(v, l.style, l.width);
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.stroke();
  if (l.style.startsWith('arrow')) {
    ctx.setLineDash([]);
    ctx.fillStyle = l.color;
    if (l.style !== 'arrow_left') {
      arrowHead(v, ax, ay, bx, by, l.width);
    }
    if (l.style !== 'arrow_right') {
      arrowHead(v, bx, by, ax, ay, l.width);
    }
  }
}

function arrowHead(v: ScriptView, fromX: number, fromY: number, x: number, y: number, width: number) {
  const { ctx } = v;
  const angle = Math.atan2(y - fromY, x - fromX);
  const size = 5 + width * 2;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - size * Math.cos(angle - 0.45), y - size * Math.sin(angle - 0.45));
  ctx.lineTo(x - size * Math.cos(angle + 0.45), y - size * Math.sin(angle + 0.45));
  ctx.closePath();
  ctx.fill();
}

function drawScriptLabel(v: ScriptView, l: ScriptLabel, scale: PriceScale) {
  const { ctx, time } = v;
  const i = scriptX(v, l.x, l.xloc);
  if (!Number.isFinite(i)) {
    return;
  }
  const bar = v.candles[Math.round(i)];
  const price = l.yloc === 'abovebar' ? bar?.high : l.yloc === 'belowbar' ? bar?.low : l.y;
  if (price === undefined || !Number.isFinite(price)) {
    return;
  }
  const x = time.x(i);
  const y = scale.y(price);
  const fontSize = LABEL_SIZES[l.size];
  ctx.font = `${fontSize}px ${FONT_FAMILY}`;
  const lines = l.text ? l.text.split('\n') : [];
  const textW = lines.reduce((w, t) => Math.max(w, ctx.measureText(t).width), 0);
  const lineH = fontSize + 3;
  const style = l.style;
  const bubble = style.startsWith('label_');
  if (!bubble && style !== 'none' && style !== 'text_outline' && l.color) {
    drawLabelShape(v, style, x, y, fontSize, l.color);
  }
  if (lines.length === 0) {
    return;
  }
  const padX = 6;
  const padY = 3;
  const w = textW + padX * 2;
  const h = lines.length * lineH + padY * 2 - 3;
  const pointer = bubble && style !== 'label_center' && l.color ? 5 : 0;
  // Where the box's top-left corner sits relative to the point it labels.
  let bx = x - w / 2;
  let byTop = y - h / 2;
  if (style === 'label_down' || style === 'arrowdown' || style === 'triangledown' || style === 'flag' || style === 'xcross' || style === 'cross' || style === 'circle' || style === 'square' || style === 'diamond') {
    byTop = y - h - pointer - (bubble ? 0 : fontSize);
  } else if (style === 'label_up' || style === 'arrowup' || style === 'triangleup') {
    byTop = y + pointer + (bubble ? 0 : fontSize);
  } else if (style === 'label_left') {
    bx = x + pointer;
  } else if (style === 'label_right') {
    bx = x - w - pointer;
  } else if (style === 'label_lower_left') {
    [bx, byTop] = [x + pointer, y];
  } else if (style === 'label_lower_right') {
    [bx, byTop] = [x - w - pointer, y];
  } else if (style === 'label_upper_left') {
    [bx, byTop] = [x + pointer, y - h];
  } else if (style === 'label_upper_right') {
    [bx, byTop] = [x - w - pointer, y - h];
  }
  if (bubble && l.color) {
    ctx.fillStyle = l.color;
    ctx.beginPath();
    ctx.roundRect(bx, byTop, w, h, 3);
    if (style === 'label_down') {
      ctx.moveTo(x - 5, byTop + h), ctx.lineTo(x, y), ctx.lineTo(x + 5, byTop + h);
    } else if (style === 'label_up') {
      ctx.moveTo(x - 5, byTop), ctx.lineTo(x, y), ctx.lineTo(x + 5, byTop);
    } else if (style === 'label_left') {
      ctx.moveTo(bx, y - 5), ctx.lineTo(x, y), ctx.lineTo(bx, y + 5);
    } else if (style === 'label_right') {
      ctx.moveTo(bx + w, y - 5), ctx.lineTo(x, y), ctx.lineTo(bx + w, y + 5);
    }
    ctx.fill();
  }
  if (!l.textColor) {
    return;
  }
  ctx.fillStyle = l.textColor;
  ctx.textBaseline = 'top';
  ctx.textAlign = l.align;
  const tx = l.align === 'left' ? bx + padX : l.align === 'right' ? bx + w - padX : bx + w / 2;
  if (style === 'text_outline') {
    ctx.strokeStyle = v.theme.background;
    ctx.lineWidth = 3;
    lines.forEach((t, k) => ctx.strokeText(t, tx, byTop + padY + k * lineH));
  }
  lines.forEach((t, k) => ctx.fillText(t, tx, byTop + padY + k * lineH));
}

function drawLabelShape(v: ScriptView, style: string, x: number, y: number, size: number, color: string) {
  const { ctx } = v;
  const r = size * 0.45;
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  if (style === 'circle') {
    ctx.arc(x, y, r, 0, 2 * Math.PI);
  } else if (style === 'square') {
    ctx.rect(x - r, y - r, 2 * r, 2 * r);
  } else if (style === 'diamond') {
    ctx.moveTo(x, y - r), ctx.lineTo(x + r, y), ctx.lineTo(x, y + r), ctx.lineTo(x - r, y);
  } else if (style === 'triangleup' || style === 'arrowup') {
    ctx.moveTo(x, y - r), ctx.lineTo(x + r, y + r), ctx.lineTo(x - r, y + r);
  } else if (style === 'triangledown' || style === 'arrowdown' || style === 'flag') {
    ctx.moveTo(x, y + r), ctx.lineTo(x + r, y - r), ctx.lineTo(x - r, y - r);
  } else {
    ctx.moveTo(x - r, y - r), ctx.lineTo(x + r, y + r), ctx.moveTo(x + r, y - r), ctx.lineTo(x - r, y + r);
    ctx.stroke();
    return;
  }
  ctx.closePath();
  ctx.fill();
}
