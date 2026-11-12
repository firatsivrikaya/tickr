import type { Candle } from './types.ts';

const FLUSH_MS = 100;

// Binance pushes a forming bar only every second or two, while its trades arrive as they happen. Each trade since the
// last push moves the bar's close and stretches its range; volume waits for the next push, which is the exchange's own.
export class FormingBar {
  private bar: Candle | null = null;
  private closes = 0;
  private counted = 0;
  private last = { price: 0, at: 0, id: 0 };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly onCandle: (c: Candle) => void;

  constructor(onCandle: (c: Candle) => void) {
    this.onCandle = onCandle;
  }

  // `counted` is the id of the last trade in the push. A push can arrive after a trade newer than it, so the latest
  // trade is applied to it again.
  push(bar: Candle, closes: number, counted: number) {
    this.bar = bar;
    this.closes = closes;
    this.counted = counted;
    this.cancel();
    this.apply();
    this.onCandle(this.bar);
  }

  trade(price: number, at: number, id: number) {
    this.last = { price, at, id };
    if (this.apply()) {
      this.timer ??= setTimeout(() => {
        this.timer = undefined;
        this.onCandle(this.bar!);
      }, FLUSH_MS);
    }
  }

  private apply() {
    const { bar, last } = this;
    if (!bar || last.id <= this.counted || last.at > this.closes || last.price === bar.close) {
      return false;
    }
    this.bar = { ...bar, close: last.price, high: Math.max(bar.high, last.price), low: Math.min(bar.low, last.price) };
    return true;
  }

  cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
