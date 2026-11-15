import { NEW_YORK_CALENDAR, intervalMs, intervalUnit, periodStart, type Interval } from './intervals.ts';
import type { Candle, TradingSession } from './types.ts';

const DAY = 86_400_000;
const AHEAD = 40 * DAY;
const RETRY = 60_000;
const SETTLE_MS = 16 * 60_000;

// The exchange's calendar, for telling regular trading from extended hours. A half day closes when the calendar says.
// Until it has answered no trade counts: a daily bar then waits, which beats taking in after-hours trades.
export class RegularSessions {
  private sessions: TradingSession[] = [];
  private until = 0;
  private readonly load: (from: number, to: number) => Promise<TradingSession[] | null>;
  private loaded: Promise<void> = Promise.resolve();

  constructor(load: (from: number, to: number) => Promise<TradingSession[] | null>, now = Date.now()) {
    this.load = load;
    this.fetch(now);
  }

  private fetch(t: number) {
    this.until = t + AHEAD;
    this.loaded = this.load(t - DAY, this.until)
      .then((sessions) => {
        this.sessions = sessions ?? [];
      })
      .catch(() => {
        this.until = t + RETRY;
      });
  }

  has(t: number) {
    this.keepUp(t);
    return this.sessions.some((s) => t >= s.open && t < s.close);
  }

  // The next time a day's bar can change no more by itself: the regular close, then the end of after-hours trading.
  async closeAfter(t: number, now: number) {
    this.keepUp(now);
    await this.loaded;
    return this.sessions.flatMap((s) => [s.close, s.postClose]).find((end) => end > t);
  }

  // Extended hours and overnight too, for intraday bars. Without a calendar these still run: a day's bar can wait, a
  // live chart can't.
  trading(t: number) {
    this.keepUp(t);
    return !this.sessions.length || this.sessions.some((s) => t >= s.nightOpen && t < s.postClose);
  }

  private keepUp(t: number) {
    if (t >= this.until) {
      this.fetch(t);
    }
  }
}

// A free feed sees one exchange's trades, and never the official close or the day's real volume, which reach full-market
// history 15 minutes late. So a day's bar is taken again from history that long after each close, and again after
// after-hours trading ends: the closing auction can land in history after a late odd lot, and volume keeps counting.
export function settleDays(calendar: RegularSessions, settle: (live: () => boolean) => Promise<void>, now = () => Date.now()) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const plan = async () => {
    const close = await calendar.closeAfter(now() - SETTLE_MS, now()).catch(() => undefined);
    if (stopped) {
      return;
    }
    if (close === undefined) {
      timer = setTimeout(() => void plan(), RETRY);
      return;
    }
    timer = setTimeout(() => {
      void settle(() => !stopped)
        .catch(() => {})
        .then(() => {
          if (!stopped) {
            void plan();
          }
        });
    }, Math.max(0, close + SETTLE_MS - now()));
  };
  void plan();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export class TradeAggregator {
  private bar: Candle | null;

  private readonly interval: Interval;
  private readonly counts: ((time: number) => boolean) | undefined;

  constructor(
    interval: Interval,
    seed?: Candle,
    counts?: (time: number) => boolean,
  ) {
    this.interval = interval;
    this.counts = counts;
    this.bar = seed ? { ...seed } : null;
  }

  settled(bar: Candle) {
    if (!this.bar || bar.time >= this.bar.time) {
      this.bar = { ...bar };
    }
  }

  add(price: number, size: number, time: number): Candle | null {
    const bar = this.bar;
    if ((bar && time < bar.time) || this.counts?.(time) === false) {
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
