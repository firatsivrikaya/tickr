import { newYorkDayStart, newYorkMonthStart, newYorkWeekStart } from './sessions';
import { INTERVAL_MS, type Candle, type Interval } from './types';

export class TradeAggregator {
  private bar: Candle | null;

  constructor(
    private readonly interval: Interval,
    seed?: Candle,
  ) {
    this.bar = seed ? { ...seed } : null;
  }

  add(price: number, size: number, time: number): Candle | null {
    const bar = this.bar;
    if (bar && time < bar.time) return null;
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
    if (this.interval === '1d') return newYorkDayStart(t);
    if (this.interval === '1w') return newYorkWeekStart(t);
    if (this.interval === '1M') return newYorkMonthStart(t);
    const ms = INTERVAL_MS[this.interval];
    // Anchor to the provider's last bar so intraday buckets keep its alignment.
    const anchor = this.bar ? this.bar.time : 0;
    return anchor + Math.floor((t - anchor) / ms) * ms;
  }
}
