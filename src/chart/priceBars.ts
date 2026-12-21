import type { Candle } from '../data/types';
import type { ChartType } from './Chart';
import { Renko } from './renko';

export { atrBox } from './renko';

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
