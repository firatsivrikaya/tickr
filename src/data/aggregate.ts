import { NEW_YORK_CALENDAR, intervalMs, intervalUnit, periodStart, type Interval } from './intervals.ts';
import type { Candle, TradingSession } from './types.ts';

const DAY = 86_400_000;
const AHEAD = 40 * DAY;
const RETRY = 60_000;
const SETTLE_MS = 16 * 60_000;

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

  async closeAfter(t: number, now: number) {
    this.keepUp(now);
    await this.loaded;
    return this.sessions.flatMap((s) => [s.close, s.postClose]).find((end) => end > t);
  }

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

  resume(bar: Candle) {
    const own = this.bar;
    if (own?.time !== bar.time) {
      this.settled(bar);
      return;
    }
    this.bar = {
      ...own,
      open: bar.open,
      high: Math.max(own.high, bar.high),
      low: Math.min(own.low, bar.low),
      volume: Math.max(own.volume, bar.volume),
    };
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
    const anchor = this.bar ? this.bar.time : 0;
    return anchor + Math.floor((t - anchor) / ms) * ms;
  }
}

interface Trade {
  p: number;
  v: number;
  t: number;
}

const HOLD_MS = 3000;
// History publishes a minute's trades once the minute is over.
const PUBLISHED_MS = 75_000;

// Trades say nothing of the part of the bar that passed before they were followed, or while the connection was down.
// So they wait for the bar so far, or a bar begun mid-way would replace the whole one on the chart.
export class LiveBar {
  private held: Trade[] | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private recheck: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private readonly aggregator: TradeAggregator;
  private readonly load: () => Promise<Candle | undefined>;
  private readonly onCandle: (c: Candle) => void;

  constructor(aggregator: TradeAggregator, load: () => Promise<Candle | undefined>, onCandle: (c: Candle) => void) {
    this.aggregator = aggregator;
    this.load = load;
    this.onCandle = onCandle;
  }

  catchUp() {
    this.held ??= [];
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.release(), HOLD_MS);
    void this.resume().then(() => this.release());
    clearTimeout(this.recheck);
    this.recheck = setTimeout(() => void this.resume(), PUBLISHED_MS);
  }

  private resume() {
    return this.load().then(
      (bar) => {
        if (bar) {
          this.aggregator.resume(bar);
        }
      },
      () => {},
    );
  }

  trades(trades: Trade[]) {
    if (this.held) {
      this.held.push(...trades);
      return;
    }
    let latest: Candle | null = null;
    for (const t of trades) {
      latest = this.aggregator.add(t.p, t.v, t.t) ?? latest;
    }
    if (latest && !this.stopped) {
      this.onCandle(latest);
    }
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.recheck);
  }

  private release() {
    clearTimeout(this.timer);
    const held = this.held ?? [];
    this.held = null;
    this.trades(held);
  }
}
