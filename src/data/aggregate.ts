import { NEW_YORK_CALENDAR, intervalMs, intervalUnit, periodStart, type Interval } from './intervals.ts';
import type { Candle } from './types.ts';

export class TradeAggregator {
  private bar: Candle | null;

  private readonly interval: Interval;

  constructor(
    interval: Interval,
    seed?: Candle,
  ) {
    this.interval = interval;
    this.bar = seed ? { ...seed } : null;
  }

  add(price: number, size: number, time: number): Candle | null {
    const bar = this.bar;
    if (bar && time < bar.time) {
      return null;
    }
    if (!bar || this.periodStart(time) > this.periodStart(bar.time)) {
      this.bar = { time: this.periodStart(time), open: price, high: price, low: price, close: price, volume: size };
    } else {
      this.bar = {
        ...bar,
        high: Math.max(bar.high, price),
        low: Math.min(bar.low, price),
        close: price,
        volume: bar.volume + size,
      };
    }
    return this.bar;
  }

  private periodStart(t: number) {
    if (!'smh'.includes(intervalUnit(this.interval))) {
      return periodStart(t, this.interval, NEW_YORK_CALENDAR);
    }
    const ms = intervalMs(this.interval);
    // Anchor to the provider's last bar so intraday buckets keep its alignment.
    const anchor = this.bar ? this.bar.time : 0;
    return anchor + Math.floor((t - anchor) / ms) * ms;
  }
}
