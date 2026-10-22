import type { Candle } from '../data/types';
import type { ChartType } from './Chart';
import { withAlpha } from './drawings';
import { FONT } from './fonts';
import { Renko } from './renko';
import type { PriceScale, TimeScale } from './scales';
import type { Theme } from './theme';

export { atrBox } from './renko';

// Charts whose bars come from price movement rather than time: each builder turns the feed's candles into its own
// bars. `step(c, true, out)` advances by a closed candle and appends the bars it completed; `step(c, false, out)`
// previews a forming candle without changing state, appending what it would complete plus the bar still forming.
// A forming bar keeps its time and open until it completes, so live ticks update it in place.
export interface BarBuilder {
  readonly box: number;
  step(c: Candle, commit: boolean, out: Candle[]): void;
}

const bar = (time: number, open: number, close: number, high: number, low: number, volume: number): Candle => ({
  time,
  open,
  high: Math.max(high, open, close),
  low: Math.min(low, open, close),
  close,
  volume,
});

// Three-line break on closes: a line extends the trend whenever the close passes the last line, and reverses only when
// it passes the extreme of the last `box` lines.
export class LineBreak implements BarBuilder {
  readonly box: number;
  private lines: { open: number; close: number }[] = [];

  constructor(lines = 3) {
    this.box = lines;
  }

  step(c: Candle, commit: boolean, out: Candle[]) {
    const p = c.close;
    const last = this.lines[this.lines.length - 1];
    let line: { open: number; close: number } | null = null;
    if (!last) {
      if (p !== c.open) {
        line = { open: c.open, close: p };
      }
    } else {
      const recent = this.lines.slice(-this.box);
      const hi = Math.max(...recent.map((l) => Math.max(l.open, l.close)));
      const lo = Math.min(...recent.map((l) => Math.min(l.open, l.close)));
      const up = last.close > last.open;
      if (up ? p > last.close : p < last.close) {
        line = { open: last.close, close: p };
      } else if (up ? p < lo : p > hi) {
        line = { open: last.open, close: p };
      }
    }
    if (!line) {
      return;
    }
    out.push(bar(c.time, line.open, line.close, line.open, line.close, c.volume));
    if (commit) {
      this.lines.push(line);
      if (this.lines.length > this.box) {
        this.lines.shift();
      }
    }
  }
}

interface Open {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// Range bars: each bar spans exactly `box` from its low to its high before the next one starts where it closed. Only
// OHLC is known inside a candle, so its path is taken as open, then the nearer extreme, then the other, then close.
export class RangeBars implements BarBuilder {
  readonly box: number;
  private current: Open | null = null;

  constructor(box: number) {
    this.box = box;
  }

  step(c: Candle, commit: boolean, out: Candle[]) {
    const r = this.box;
    let b: Open = this.current ? { ...this.current } : { time: c.time, open: c.open, high: c.open, low: c.open, close: c.open, volume: 0 };
    let k = 0;
    const path = c.close >= c.open ? [c.open, c.low, c.high, c.close] : [c.open, c.high, c.low, c.close];
    for (const p of path) {
      for (;;) {
        if (p > b.close) {
          const ceil = b.low + r;
          if (p <= ceil) {
            b.high = Math.max(b.high, p);
            b.close = p;
            break;
          }
          out.push(bar(b.time, b.open, ceil, ceil, b.low, b.volume));
          b = { time: c.time + ++k, open: ceil, high: ceil, low: ceil, close: ceil, volume: 0 };
        } else if (p < b.close) {
          const floor = b.high - r;
          if (p >= floor) {
            b.low = Math.min(b.low, p);
            b.close = p;
            break;
          }
          out.push(bar(b.time, b.open, floor, b.high, floor, b.volume));
          b = { time: c.time + ++k, open: floor, high: floor, low: floor, close: floor, volume: 0 };
        } else {
          break;
        }
      }
    }
    b.volume += c.volume;
    if (commit) {
      this.current = b;
    } else {
      out.push(bar(b.time, b.open, b.close, b.high, b.low, b.volume));
    }
  }
}

// Kagi on closes: the line runs on in one direction and turns only after price comes back by `box` from its extreme.
// Each run is one bar, open where it turned and close at its extreme.
export class Kagi implements BarBuilder {
  readonly box: number;
  private dir = 0;
  private start = NaN;
  private end = NaN;
  private time = 0;
  private volume = 0;

  constructor(box: number) {
    this.box = box;
  }

  step(c: Candle, commit: boolean, out: Candle[]) {
    let { dir, start, end, time, volume } = this;
    const p = c.close;
    if (Number.isNaN(start)) {
      [start, end, time] = [c.open, c.open, c.time];
    }
    volume += c.volume;
    if (dir === 0) {
      if (Math.abs(p - start) >= this.box) {
        [dir, end] = [Math.sign(p - start), p];
      }
    } else if ((p - end) * dir > 0) {
      end = p;
    } else if ((end - p) * dir >= this.box) {
      out.push(bar(time, start, end, start, end, volume - c.volume));
      [dir, start, end, time, volume] = [-dir, end, p, c.time + 1, c.volume];
    }
    if (commit) {
      Object.assign(this, { dir, start, end, time, volume });
    } else if (dir !== 0) {
      out.push(bar(time, start, end, start, end, volume));
    }
  }
}

// Point & Figure on closes: columns of X (rising) and O (falling) boxes of size `box`. A column turns after a move of
// `reversal` boxes the other way; the new one starts a box from the old one's extreme. A column's bar opens and closes
// on box boundaries, so its boxes are (close - open) / box.
export class PointFigure implements BarBuilder {
  readonly box: number;
  readonly reversal: number;
  private dir = 0;
  private lo = NaN;
  private hi = NaN;
  private time = 0;
  private volume = 0;

  constructor(box: number, reversal = 3) {
    this.box = box;
    this.reversal = reversal;
  }

  step(c: Candle, commit: boolean, out: Candle[]) {
    const b = this.box;
    const R = this.reversal;
    let { dir, lo, hi, time, volume } = this;
    const p = c.close;
    if (Number.isNaN(lo)) {
      [lo, hi, time] = [Math.round(p / b), Math.round(p / b), c.time];
    }
    volume += c.volume;
    const column = (d: number, l: number, h: number, t: number, v: number) =>
      d > 0 ? bar(t, l * b, h * b, h * b, l * b, v) : bar(t, h * b, l * b, h * b, l * b, v);
    if (dir === 0) {
      if (Math.floor(p / b) > hi) {
        [dir, hi] = [1, Math.floor(p / b)];
      } else if (Math.ceil(p / b) < lo) {
        [dir, lo] = [-1, Math.ceil(p / b)];
      }
    } else if (dir > 0) {
      if (Math.floor(p / b) > hi) {
        hi = Math.floor(p / b);
      } else if (p <= (hi - 1 - R) * b) {
        out.push(column(1, lo, hi, time, volume - c.volume));
        [dir, hi, lo, time, volume] = [-1, hi - 1, Math.ceil(p / b), c.time + 1, c.volume];
      }
    } else if (Math.ceil(p / b) < lo) {
      lo = Math.ceil(p / b);
    } else if (p >= (lo + 1 + R) * b) {
      out.push(column(-1, lo, hi, time, volume - c.volume));
      [dir, lo, hi, time, volume] = [1, lo + 1, Math.floor(p / b), c.time + 1, c.volume];
    }
    if (commit) {
      Object.assign(this, { dir, lo, hi, time, volume });
    } else if (dir !== 0) {
      out.push(column(dir, lo, hi, time, volume));
    }
  }
}

export function builderFor(type: ChartType, box: number): BarBuilder {
  if (type === 'linebreak') {
    return new LineBreak(3);
  }
  if (type === 'range') {
    return new RangeBars(box);
  }
  if (type === 'kagi') {
    return new Kagi(box);
  }
  if (type === 'pnf') {
    return new PointFigure(box);
  }
  return new Renko(box);
}

// Kagi thickness: the line turns thick (yang) when it rises past the last shoulder, the high where the previous
// rise ended, and thin (yin) when it falls past the last waist. Recomputed from `from`, so a live tick redoes one bar.
export function kagiFrom(c: Candle[], thickness: boolean[], switches: number[], from: number) {
  thickness.length = from;
  switches.length = from;
  let thick = from > 0 ? thickness[from - 1] !== !Number.isNaN(switches[from - 1]) : c[0]?.close > c[0]?.open;
  let shoulder = -Infinity;
  let waist = Infinity;
  for (let i = Math.max(0, from - 2); i < from; i++) {
    if (c[i].close > c[i].open) {
      shoulder = c[i].close;
    } else {
      waist = c[i].close;
    }
  }
  for (let i = from; i < c.length; i++) {
    const { open, close } = c[i];
    thickness.push(thick);
    let at = NaN;
    if (close > open && !thick && close > shoulder && shoulder > -Infinity) {
      [at, thick] = [shoulder, true];
    } else if (close < open && thick && close < waist && waist < Infinity) {
      [at, thick] = [waist, false];
    }
    switches.push(at);
    if (close > open) {
      shoulder = close;
    } else {
      waist = close;
    }
  }
}


export function drawKagi(
  ctx: CanvasRenderingContext2D,
  theme: Theme,
  main: PriceScale,
  time: TimeScale,
  c: Candle[],
  thickness: boolean[],
  switches: number[],
  from: number,
  to: number,
) {
  const segment = (thick: boolean, x1: number, y1: number, x2: number, y2: number) => {
    ctx.strokeStyle = thick ? theme.up : theme.down;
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


// X boxes up, O boxes down. Boxes too small to draw as marks fill the column instead.
export function drawPointFigure(
  ctx: CanvasRenderingContext2D,
  theme: Theme,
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
    ctx.strokeStyle = ctx.fillStyle = up ? theme.up : theme.down;
    const lo = Math.round(Math.min(k.open, k.close) / b);
    const hi = Math.round(Math.max(k.open, k.close) / b);
    const h = Math.abs(main.y((lo + 1) * b) - main.y(lo * b)) || boxH;
    if (h < 5 || w < 5) {
      const y1 = main.y(hi * b);
      ctx.fillRect(x - w / 2, y1, w, Math.max(1, main.y(lo * b) - y1));
      continue;
    }
    ctx.beginPath();
    for (let j = lo; j < hi; j++) {
      const yTop = main.y((j + 1) * b);
      const yBottom = main.y(j * b);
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

// Lines at the highs, lows and closes, shaded green from the high down to the close and red from the close down to
// the low.
export function drawHlcArea(
  ctx: CanvasRenderingContext2D,
  theme: Theme,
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
  ctx.fillStyle = withAlpha(theme.up, 0.28);
  ctx.fill(band('high', 'close'));
  ctx.fillStyle = withAlpha(theme.down, 0.28);
  ctx.fill(band('close', 'low'));
  ctx.lineJoin = 'round';
  for (const [field, color, width] of [
    ['high', theme.up, 1],
    ['low', theme.down, 1],
    ['close', theme.textMuted, 2],
  ] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke(line(field));
  }
  ctx.lineWidth = 1;
}

// One solid body per bar from its high to its low; zoomed in far enough, each is labelled with both prices.
export function drawHighLow(
  ctx: CanvasRenderingContext2D,
  theme: Theme,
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
    const top = Math.round(main.y(c[i].high));
    ctx.fillRect(Math.round(time.x(i)) - (bodyW - 1) / 2, top, bodyW, Math.max(1, Math.round(main.y(c[i].low)) - top));
  }
  ctx.font = FONT;
  ctx.textAlign = 'center';
  if (ctx.measureText(label(c[to].high)).width + 6 > time.barSpacing) {
    return;
  }
  for (let i = from; i <= to; i++) {
    const x = Math.round(time.x(i));
    ctx.textBaseline = 'bottom';
    ctx.fillText(label(c[i].high), x, main.y(c[i].high) - 3);
    ctx.textBaseline = 'top';
    ctx.fillText(label(c[i].low), x, main.y(c[i].low) + 3);
  }
}

// Columns rise from the bottom of the price pane to each close, coloured by the change from the previous close.
export function drawColumns(
  ctx: CanvasRenderingContext2D,
  theme: Theme,
  main: PriceScale,
  time: TimeScale,
  c: Candle[],
  from: number,
  to: number,
  bodyW: number,
) {
  const bottom = main.top + main.height;
  for (const up of [true, false]) {
    ctx.fillStyle = withAlpha(up ? theme.up : theme.down, 0.5);
    for (let i = from; i <= to; i++) {
      if (c[i].close >= (c[i - 1]?.close ?? c[i].open) !== up) {
        continue;
      }
      const top = Math.round(main.y(c[i].close));
      ctx.fillRect(Math.round(time.x(i)) - (bodyW - 1) / 2, top, bodyW, Math.max(1, bottom - top));
    }
  }
}
