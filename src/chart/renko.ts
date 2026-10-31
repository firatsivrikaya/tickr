import type { Candle } from '../data/types';
import { Atr } from '../indicators/kernels';

// Traditional Renko on closes: a brick forms each time the close moves a full box past the last brick, so a reversal
// takes two boxes. Bricks sit on a grid of whole boxes, which keeps them the same whatever bar the chart starts on.
export class Renko {
  readonly box: number;
  private top = NaN;
  private bottom = NaN;
  private volume = 0;

  constructor(box: number) {
    this.box = box;
  }

  step(c: Candle, commit: boolean, out: Candle[]) {
    const { box } = this;
    let top = this.top;
    let bottom = this.bottom;
    if (Number.isNaN(top)) {
      bottom = Math.floor(c.close / box);
      top = bottom + 1;
    }
    let volume = this.volume + c.volume;
    let k = 0;
    // Several bricks from one bar get times a millisecond apart, so every brick keeps a distinct, ordered time.
    const brick = (open: number, close: number) => {
      out.push({
        time: c.time + k++,
        open: open * box,
        close: close * box,
        high: Math.max(open, close) * box,
        low: Math.min(open, close) * box,
        volume,
      });
      volume = 0;
    };
    while (c.close >= (top + 1) * box) {
      brick(top, top + 1);
      bottom = top;
      top += 1;
    }
    while (c.close <= (bottom - 1) * box) {
      brick(bottom, bottom - 1);
      top = bottom;
      bottom -= 1;
    }
    if (commit) {
      this.top = top;
      this.bottom = bottom;
      this.volume = volume;
    }
  }
}

// The box TradingView defaults to: the 14-bar ATR at the last bar, here rounded to two significant digits.
export function atrBox(candles: Candle[]) {
  const atr = new Atr(14);
  let v = NaN;
  for (const c of candles) {
    v = atr.step(c, true);
  }
  if (!(v > 0)) {
    // Too few bars for the ATR. The box has to fit inside the move there has been, or there's no brick to draw.
    const closes = candles.map((c) => c.close);
    const moved = Math.max(...closes) - Math.min(...closes);
    v = Math.min(candles.reduce((n, c) => n + c.high - c.low, 0) / candles.length, moved / 4);
  }
  if (!(v > 0)) {
    return NaN;
  }
  const scale = 10 ** (Math.floor(Math.log10(v)) - 1);
  return Math.round(v / scale) * scale;
}

export function renkoBricks(candles: Candle[], box: number) {
  const renko = new Renko(box);
  const out: Candle[] = [];
  for (const c of candles) {
    renko.step(c, true, out);
  }
  return out;
}
