import type { Candle } from '../data/types';
import type { ChartType } from './Chart';
import { Renko } from './renko';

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
