import type { Candle } from './types.ts';

const FLUSH_MS = 100;

// Binance pushes a forming bar only every second or two, while its trades arrive as they happen. Each trade since the
// last push moves the bar's close and stretches its range, and the first trade after a bar has settled starts the next
// one. Volume waits for the next push, which is the exchange's own.
export class FormingBar {
  private bar: Candle | null = null;
  private next: Candle | null = null;
  private settled = false;
  private closes = 0;
  private counted = 0;
  private last = { price: 0, at: 0, id: 0 };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly onCandle: (c: Candle) => void;

  constructor(onCandle: (c: Candle) => void) {
    this.onCandle = onCandle;
  }

  // `counted` is the id of the last trade in the push. A push can arrive after a trade newer than it, so the latest
  // trade is applied to it again. The chart drops a bar older than its last, so the next bar waits for this one's
  // settled push.
  push(bar: Candle, closes: number, counted: number, settled: boolean) {
    if (this.next && bar.time >= this.next.time) {
      this.next = null;
    }
    this.bar = bar;
    this.closes = closes;
    this.counted = counted;
    this.settled = settled;
    this.cancel();
    this.apply();
    this.onCandle(this.bar);
    if (settled && this.next) {
      this.onCandle(this.next);
    }
  }

  trade(price: number, at: number, id: number) {
    this.last = { price, at, id };
    if (this.bar && at > this.closes) {
      this.next = stretch(this.next ?? { time: this.closes + 1, open: price, high: price, low: price, close: price, volume: 0 }, price);
      if (this.settled) {
        this.schedule();
      }
    } else if (this.apply()) {
      this.schedule();
    }
  }

  cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule() {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.onCandle(this.settled && this.next ? this.next : this.bar!);
    }, FLUSH_MS);
  }

  private apply() {
    const { bar, last } = this;
    if (!bar || last.id <= this.counted || last.at > this.closes || last.price === bar.close) {
      return false;
    }
    this.bar = stretch(bar, last.price);
    return true;
  }
}

const stretch = (bar: Candle, price: number): Candle => ({
  ...bar,
  close: price,
  high: Math.max(bar.high, price),
  low: Math.min(bar.low, price),
});
