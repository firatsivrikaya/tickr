import type { Candle } from '../data/types';
import { withAlpha } from './drawings';
import { FONT } from './fonts';
import type { ChartTheme } from './look';
import type { PriceScale, TimeScale } from './scales';

export function drawKagi(
  ctx: CanvasRenderingContext2D,
  theme: ChartTheme,
  main: PriceScale,
  time: TimeScale,
  c: Candle[],
  thickness: boolean[],
  switches: number[],
  from: number,
  to: number,
) {
  const segment = (thick: boolean, x1: number, y1: number, x2: number, y2: number) => {
    ctx.strokeStyle = thick ? theme.barUp : theme.barDown;
    ctx.lineWidth = thick ? 3 : 1.25;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };
  ctx.lineCap = 'square';
  for (let i = Math.max(0, from - 1); i <= to; i++) {
    const x = Math.round(time.x(i)) + 0.5;
    const yo = main.y(c[i].open);
    const yc = main.y(c[i].close);
    const thick = thickness[i];
    if (i > 0) {
      segment(thick, Math.round(time.x(i - 1)) + 0.5, yo, x, yo);
    }
    const at = switches[i];
    if (Number.isNaN(at)) {
      segment(thick, x, yo, x, yc);
    } else {
      segment(thick, x, yo, x, main.y(at));
      segment(!thick, x, main.y(at), x, yc);
    }
  }
  ctx.lineCap = 'butt';
  ctx.lineWidth = 1;
}


export function drawPointFigure(
  ctx: CanvasRenderingContext2D,
  theme: ChartTheme,
  main: PriceScale,
  time: TimeScale,
  c: Candle[],
  b: number,
  from: number,
  to: number,
) {
  const boxH = Math.abs(main.y(b) - main.y(0)) || Math.abs(main.y(c[from].close + b) - main.y(c[from].close));
  const w = Math.max(2, time.barSpacing * 0.8);
  const top = main.top;
  const bottom = main.top + main.height;
  ctx.lineWidth = 1.5;
  for (let i = from; i <= to; i++) {
    const k = c[i];
    const up = k.close > k.open;
    const x = time.x(i);
    ctx.strokeStyle = ctx.fillStyle = up ? theme.barUp : theme.barDown;
    const lo = Math.round(Math.min(k.open, k.close) / b);
    const hi = Math.round(Math.max(k.open, k.close) / b);
    const h = Math.abs(main.y((lo + 1) * b) - main.y(lo * b)) || boxH;
    if (h < 5 || w < 5) {
      ctx.fillRect(x - w / 2, main.topOf(hi * b, lo * b), w, Math.max(1, main.between(hi * b, lo * b)));
      continue;
    }
    ctx.beginPath();
    for (let j = lo; j < hi; j++) {
      const yTop = main.topOf(j * b, (j + 1) * b);
      const yBottom = yTop + main.between(j * b, (j + 1) * b);
      if (yBottom < top || yTop > bottom) {
        continue;
      }
      const cy = (yTop + yBottom) / 2;
      const rx = Math.min(w, h) * 0.38;
      if (up) {
        ctx.moveTo(x - rx, cy - rx);
        ctx.lineTo(x + rx, cy + rx);
        ctx.moveTo(x + rx, cy - rx);
        ctx.lineTo(x - rx, cy + rx);
      } else {
        ctx.moveTo(x + rx, cy);
        ctx.arc(x, cy, rx, 0, Math.PI * 2);
      }
    }
    ctx.stroke();
  }
  ctx.lineWidth = 1;
}

export function drawHlcArea(
  ctx: CanvasRenderingContext2D,
  theme: ChartTheme,
  main: PriceScale,
  time: TimeScale,
  c: Candle[],
  from: number,
  to: number,
) {
  const line = (field: 'high' | 'low' | 'close') => {
    const path = new Path2D();
    for (let i = from; i <= to; i++) {
      path.lineTo(time.x(i), main.y(c[i][field]));
    }
    return path;
  };
  const band = (upper: 'high' | 'close', lower: 'close' | 'low') => {
    const path = new Path2D();
    for (let i = from; i <= to; i++) {
      path.lineTo(time.x(i), main.y(c[i][upper]));
    }
    for (let i = to; i >= from; i--) {
      path.lineTo(time.x(i), main.y(c[i][lower]));
    }
    path.closePath();
    return path;
  };
  ctx.fillStyle = withAlpha(theme.barUp, 0.28);
  ctx.fill(band('high', 'close'));
  ctx.fillStyle = withAlpha(theme.barDown, 0.28);
  ctx.fill(band('close', 'low'));
  ctx.lineJoin = 'round';
  for (const [field, color, width] of [
    ['high', theme.barUp, 1],
    ['low', theme.barDown, 1],
    ['close', theme.textMuted, 2],
  ] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke(line(field));
  }
  ctx.lineWidth = 1;
}

export function drawHighLow(
  ctx: CanvasRenderingContext2D,
  theme: ChartTheme,
  main: PriceScale,
  time: TimeScale,
  c: Candle[],
  from: number,
  to: number,
  bodyW: number,
  label: (price: number) => string,
) {
  ctx.fillStyle = theme.line;
  for (let i = from; i <= to; i++) {
    const yh = Math.round(main.y(c[i].high));
    const yl = Math.round(main.y(c[i].low));
    ctx.fillRect(Math.round(time.x(i)) - (bodyW - 1) / 2, Math.min(yh, yl), bodyW, Math.max(1, Math.abs(yl - yh)));
  }
  ctx.font = FONT;
  ctx.textAlign = 'center';
  if (ctx.measureText(label(c[to].high)).width + 6 > time.barSpacing) {
    return;
  }
  for (let i = from; i <= to; i++) {
    const x = Math.round(time.x(i));
    const [upper, lower] = main.flipped ? [c[i].low, c[i].high] : [c[i].high, c[i].low];
    ctx.textBaseline = 'bottom';
    ctx.fillText(label(upper), x, main.y(upper) - 3);
    ctx.textBaseline = 'top';
    ctx.fillText(label(lower), x, main.y(lower) + 3);
  }
}

export function drawColumns(
  ctx: CanvasRenderingContext2D,
  theme: ChartTheme,
  main: PriceScale,
  time: TimeScale,
  c: Candle[],
  from: number,
  to: number,
  bodyW: number,
) {
  const bottom = main.top + main.height;
  for (const up of [true, false]) {
    ctx.fillStyle = withAlpha(up ? theme.barUp : theme.barDown, 0.5);
    for (let i = from; i <= to; i++) {
      if (c[i].close >= (c[i - 1]?.close ?? c[i].open) !== up) {
        continue;
      }
      const top = Math.round(main.y(c[i].close));
      ctx.fillRect(Math.round(time.x(i)) - (bodyW - 1) / 2, top, bodyW, Math.max(1, bottom - top));
    }
  }
}
