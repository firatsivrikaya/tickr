import type { Candle } from '../data/types';

// The VWAP of typical price from an anchor bar. Sums over closed bars are kept and only extended as bars close, so a
// live tick recomputes just the forming bar.
export class AnchoredVwap {
  readonly start: number;
  private readonly values: number[] = [];
  private sumPV = 0;
  private sumV = 0;
  private done = 0;
  private doneTime = NaN;

  constructor(start: number) {
    this.start = start;
  }

  // False when the bars it summed are no longer the chart's (history loaded in front, bricks rebuilt).
  matches(candles: Candle[], start: number) {
    return start === this.start && (this.done === 0 || candles[start + this.done - 1]?.time === this.doneTime);
  }

  update(candles: Candle[]) {
    const last = candles.length - 1;
    while (this.start + this.done < last) {
      const c = candles[this.start + this.done];
      const tp = (c.high + c.low + c.close) / 3;
      this.sumPV += tp * c.volume;
      this.sumV += c.volume;
      this.values[this.done++] = this.sumV > 0 ? this.sumPV / this.sumV : tp;
      this.doneTime = c.time;
    }
    if (last < this.start) {
      return;
    }
    const c = candles[last];
    const tp = (c.high + c.low + c.close) / 3;
    const v = this.sumV + c.volume;
    this.values[last - this.start] = v > 0 ? (this.sumPV + tp * c.volume) / v : tp;
  }

  at(index: number) {
    return this.values[index - this.start] ?? NaN;
  }
}
