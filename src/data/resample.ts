import { UTC_CALENDAR, baseInterval, intervalLabel, intervalMs, periodStart, type Calendar, type Interval } from './intervals.ts';
import type { SymbolInfo } from './symbols.ts';
import { marketSessions, sessionDay, type MarketHours } from './marketSessions.ts';
import { groupBars, isIntraday, regularBase, resampleRegular, sessionBucket } from './regularHours.ts';
import {
  FeedError,
  type Candle,
  type CandleRequest,
  type ConnectionState,
  type DataFeed,
  addBuyVolume,
  type ExchangeZone,
  type Ticker,
  type TradingSession,
} from './types.ts';

const PAGE = 1000;
const MAX_ROWS = 5000;
const DAY = 86_400_000;
const HOUR = 3_600_000;
// Session days are built from hours: every market's sessions open and close on the hour.
const SESSION_BASE: Interval = '1h';

export interface FeedProfile {
  natives: readonly Interval[];
  calendar: Calendar;
  zone: ExchangeZone;
  // The provider builds live bars of any size itself (from trades), so only history needs resampling.
  liveAnyInterval?: boolean;
  // Latency, not size, dominates a request, so one big page beats several in a row.
  page?: number;
  hours?: (symbol: string) => MarketHours | undefined;
}

export function resample(base: Candle[], interval: Interval, calendar: Calendar): Candle[] {
  const out: Candle[] = [];
  let bar: Candle | null = null;
  for (const c of base) {
    const start = periodStart(c.time, interval, calendar);
    if (bar && bar.time === start) {
      bar.high = Math.max(bar.high, c.high);
      bar.low = Math.min(bar.low, c.low);
      bar.close = c.close;
      bar.volume += c.volume;
      bar.buyVolume = addBuyVolume(bar.buyVolume, c.buyVolume);
    } else {
      bar = { time: start, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, buyVolume: c.buyVolume };
      out.push(bar);
    }
  }
  return out;
}

// Base history can stop short of the start of a long bar, and only the bar from history still knows how it began.
function beforeParts(bar: Candle, parts: Iterable<Candle>): Candle {
  let volume = bar.volume;
  for (const c of parts) {
    volume -= c.volume;
  }
  return { time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.open, volume: Math.max(0, volume) };
}

function merge(parts: Iterable<Candle>, time: number): Candle | null {
  let first: Candle | null = null;
  let last: Candle | null = null;
  let high = -Infinity;
  let low = Infinity;
  let volume = 0;
  let buyVolume: number | undefined = 0;
  for (const c of parts) {
    if (!first || c.time < first.time) {
      first = c;
    }
    if (!last || c.time > last.time) {
      last = c;
    }
    high = Math.max(high, c.high);
    low = Math.min(low, c.low);
    volume += c.volume;
    buyVolume = addBuyVolume(buyVolume, c.buyVolume);
  }
  return first && last ? { time, open: first.open, high, low, close: last.close, volume, buyVolume } : null;
}

const sessionKey = (symbol: string, interval: Interval, extended: boolean) => `${symbol}|${interval}|${extended ? 'eth' : 'rth'}`;

export class ResamplingFeed implements DataFeed {
  private readonly formingParts = new Map<string, { rows: Candle[]; base: Interval; sessions?: TradingSession[] }>();

  private readonly inner: DataFeed;
  private readonly profile: FeedProfile;
  private readonly page: number;

  constructor(
    inner: DataFeed,
    profile: FeedProfile,
  ) {
    this.inner = inner;
    this.profile = profile;
    this.page = profile.page ?? PAGE;
  }

  supportsInterval(_symbol: string, interval: Interval) {
    return baseInterval(interval, this.profile.natives) !== null;
  }

  private baseFor(interval: Interval) {
    const base = baseInterval(interval, this.profile.natives);
    if (!base) {
      throw new FeedError('not-found', `${intervalLabel(interval)} bars aren't available for this market.`);
    }
    return base;
  }

  private bySession(symbol: string, interval: Interval, request?: { regularHours?: boolean }) {
    if (this.profile.hours?.(symbol)) {
      return true;
    }
    return !!request?.regularHours && isIntraday(interval) && !!this.inner.sessions;
  }

  private sessionsOf(symbol: string, from: number, to: number, extended = false): Promise<TradingSession[] | null> {
    const hours = this.profile.hours?.(symbol);
    if (hours) {
      const sessions = marketSessions(hours, from, to);
      return Promise.resolve(extended ? sessions.map((s) => ({ ...s, open: s.preOpen, close: s.postClose })) : sessions);
    }
    return this.inner.sessions ? this.inner.sessions(symbol, from, to) : Promise.resolve(null);
  }

  private sessionDayBucket(interval: Interval, hours: MarketHours) {
    return (t: number) => {
      const day = sessionDay(hours, t);
      return Number.isNaN(day) ? NaN : periodStart(day * DAY, interval, UTC_CALENDAR);
    };
  }

  private async fetchSessionDays(symbol: string, interval: Interval, hours: MarketHours, opts: CandleRequest) {
    const limit = opts.limit ?? PAGE;
    const needed = (limit + 1) * Math.round(intervalMs(interval) / HOUR);
    const { rows, exhausted } = await this.fetchBase(symbol, SESSION_BASE, needed, opts);
    let days = groupBars(rows, this.sessionDayBucket('1d', hours));
    // The hourly history ends well before the daily one, wherever the fetch stopped, so a chart's days don't depend
    // on how far back the hourly bars happen to reach today. Daily bars (UTC days) stand in, weekends left out.
    const short = days.length < needed / 24 && this.profile.natives.includes('1d');
    if (short) {
      days = exhausted ? days : days.slice(1);
      const before = days[0]?.time ?? opts.endTime ?? Date.now();
      const { background, signal } = opts;
      const older = await this.inner.fetchCandles(symbol, '1d', { endTime: before - 1, limit: Math.ceil(needed / 24), background, signal });
      days = older.filter((c) => c.time < before && !Number.isNaN(sessionDay(hours, c.time + DAY / 2))).concat(days);
    }
    let bars = interval === '1d' ? days : resample(days, interval, UTC_CALENDAR);
    if (!short && !exhausted && bars.length) {
      bars = bars.slice(1);
    }
    return bars.slice(-limit);
  }

  private async regularBaseFor(symbol: string, interval: Interval, around: number, extended: boolean) {
    const recent = await this.sessionsOf(symbol, around - 14 * DAY, around + DAY, extended);
    const session = recent?.[recent.length - 1];
    if (!session) {
      throw new FeedError('unavailable', 'The trading calendar is unavailable right now.');
    }
    const { dayStart } = this.profile.calendar;
    const base = regularBase(interval, this.profile.natives, session.open - dayStart(session.open), session.close - dayStart(session.close));
    if (!base) {
      throw new FeedError('not-found', `${intervalLabel(interval)} regular-hours bars aren't available for this market.`);
    }
    return base;
  }

  // A provider that keeps a fixed number of bars per size reaches less far back in the small ones a session's open
  // needs, so where they fall short larger ones carry on, the smallest first, each counted in the session bar its
  // middle falls in.
  private async fetchSessionRows(symbol: string, interval: Interval, base: Interval, needed: number, opts: CandleRequest) {
    const exact = await this.fetchBase(symbol, base, needed, opts);
    if (!this.profile.hours?.(symbol)) {
      return exact;
    }
    const ms = intervalMs(interval);
    const larger = this.profile.natives
      .filter((n) => isIntraday(n) && intervalMs(n) > intervalMs(base) && ms % intervalMs(n) === 0)
      .sort((a, b) => intervalMs(a) - intervalMs(b));
    let { rows, exhausted } = exact;
    let start = rows[0]?.time;
    let remaining = (needed - rows.length) * intervalMs(base);
    for (const size of larger) {
      if (remaining <= 0) {
        break;
      }
      const sizeMs = intervalMs(size);
      const endTime = start === undefined ? opts.endTime : start - 1;
      const older = await this.fetchBase(symbol, size, Math.ceil(remaining / sizeMs), { ...opts, endTime });
      const before = older.rows.filter((c) => start === undefined || c.time + sizeMs <= start);
      rows = before.map((c) => ({ ...c, time: c.time + sizeMs / 2 })).concat(rows);
      start = before[0]?.time ?? start;
      remaining -= before.length * sizeMs;
      exhausted = older.exhausted;
    }
    return { rows, exhausted };
  }

  private async fetchRegular(symbol: string, interval: Interval, opts: CandleRequest) {
    const ms = intervalMs(interval);
    const limit = opts.limit ?? PAGE;
    const extended = !opts.regularHours;
    const base = await this.regularBaseFor(symbol, interval, opts.endTime ?? Date.now(), extended);
    const factor = Math.max(1, Math.round(ms / intervalMs(base)));
    // The spare bucket covers an oldest one cut off by the page; bars as long as the base are never cut, and asking
    // for one more would cost a whole second page.
    const needed = factor === 1 ? limit : (limit + 1) * factor;
    const { rows, exhausted } = await this.fetchSessionRows(symbol, interval, base, needed, opts);
    if (rows.length === 0) {
      return [];
    }
    const sessions = (await this.sessionsOf(symbol, rows[0].time - DAY, rows[rows.length - 1].time + DAY, extended)) ?? [];
    let bars = resampleRegular(rows, ms, sessions);
    const firstRegular = rows.find((r) => !Number.isNaN(sessionBucket(r.time, ms, sessions)));
    if (!exhausted && bars.length && firstRegular && bars[0].time < firstRegular.time) {
      bars = bars.slice(1);
    }
    const forming = bars[bars.length - 1];
    if (opts.endTime === undefined && forming) {
      const parts = rows.filter((r) => sessionBucket(r.time, ms, sessions) === forming.time);
      this.formingParts.set(sessionKey(symbol, interval, extended), { rows: parts, base, sessions });
    }
    return bars.slice(-limit);
  }

  async fetchCandles(symbol: string, interval: Interval, opts: CandleRequest = {}) {
    if (this.bySession(symbol, interval, opts)) {
      const hours = this.profile.hours?.(symbol);
      return hours && !isIntraday(interval)
        ? this.fetchSessionDays(symbol, interval, hours, opts)
        : this.fetchRegular(symbol, interval, opts);
    }
    const base = this.baseFor(interval);
    if (base === interval && (opts.limit ?? PAGE) > this.page) {
      const { rows } = await this.fetchBase(symbol, interval, opts.limit!, opts, opts.limit);
      return rows.slice(-opts.limit!);
    }
    if (base === interval) {
      const { endTime, limit, background, batch, signal, regularHours } = opts;
      return this.inner.fetchCandles(symbol, interval, { endTime, limit, background, batch, signal, regularHours });
    }
    const { calendar } = this.profile;
    const limit = opts.limit ?? PAGE;
    const factor = Math.max(1, Math.round(intervalMs(interval) / intervalMs(base)));
    const { rows, exhausted } = await this.fetchBase(symbol, base, (limit + 1) * factor, opts);
    let bars = resample(rows, interval, calendar);
    if (!exhausted && bars.length && bars[0].time < rows[0].time) {
      bars = bars.slice(1);
    }
    const forming = bars[bars.length - 1];
    if (opts.endTime === undefined && forming) {
      this.formingParts.set(`${symbol}|${interval}`, { rows: rows.filter((r) => r.time >= forming.time), base });
    }
    return bars.slice(-limit);
  }

  // When the provider fills whole pages, the pages after the first are requested in parallel at end times one
  // page-span apart: where the market has gaps a page reaches further back than one span, so pages can overlap but
  // never leave holes, and overlaps are dropped. Providers that return short pages (Alpaca splits responses by time)
  // are walked one page at a time from the oldest bar received, as are the pages still missing where overlaps left
  // the parallel ones short. Only an empty page proves there is no older data.
  private async fetchBase(
    symbol: string,
    base: Interval,
    needed: number,
    { endTime, background, signal, regularHours }: CandleRequest,
    max = MAX_ROWS,
  ) {
    const { page } = this;
    const wanted = Math.min(needed, max);
    const pages = Math.ceil(wanted / page);
    const first = await this.inner.fetchCandles(symbol, base, { endTime, limit: pages === 1 ? wanted : page, background, signal, regularHours });
    if (first.length === 0) {
      return { rows: first, exhausted: true };
    }
    if (pages === 1) {
      return { rows: first, exhausted: false };
    }
    if (first.length < page) {
      let rows = first;
      for (let p = 1; p < pages; p++) {
        const older = await this.inner.fetchCandles(symbol, base, { endTime: rows[0].time - 1, limit: page, background, signal, regularHours });
        if (older.length === 0) {
          return { rows, exhausted: true };
        }
        rows = older.concat(rows);
      }
      return { rows, exhausted: false };
    }
    const span = page * intervalMs(base);
    const older = await Promise.all(
      Array.from({ length: pages - 1 }, (_, k) =>
        this.inner.fetchCandles(symbol, base, { endTime: first[0].time - 1 - k * span, limit: page, background, signal, regularHours }),
      ),
    );
    const all = older.reverse().flat().concat(first).sort((a, b) => a.time - b.time);
    let rows = all.filter((c, i) => i === 0 || c.time !== all[i - 1].time);
    if (older.some((page) => page.length === 0)) {
      return { rows, exhausted: true };
    }
    for (let p = 1; p < pages && rows.length < wanted; p++) {
      const more = await this.inner.fetchCandles(symbol, base, { endTime: rows[0].time - 1, limit: page, background, signal, regularHours });
      if (more.length === 0) {
        return { rows, exhausted: true };
      }
      rows = more.concat(rows);
    }
    return { rows, exhausted: false };
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
    request?: Pick<CandleRequest, 'regularHours'>,
  ) {
    if (this.bySession(symbol, interval, request)) {
      const hours = this.profile.hours?.(symbol);
      if (hours && !isIntraday(interval)) {
        return this.followBase({
          symbol,
          base: SESSION_BASE,
          bucketOf: this.sessionDayBucket(interval, hours),
          regularHours: true,
          onCandle,
          onState,
          seed,
        });
      }
      return this.subscribeRegular(symbol, interval, !request?.regularHours, onCandle, onState, seed);
    }
    const base = baseInterval(interval, this.profile.natives);
    if (!base) {
      return () => {};
    }
    if (base === interval || this.profile.liveAnyInterval) {
      return this.inner.subscribeCandles(symbol, interval, onCandle, onState, seed);
    }
    const { calendar } = this.profile;
    return this.followBase({
      symbol,
      base,
      bucketOf: (t) => periodStart(t, interval, calendar),
      cached: this.formingParts.get(`${symbol}|${interval}`)?.rows,
      onCandle,
      onState,
      seed,
    });
  }

  // Regular-hours bars are built from base bars on the client for history and live alike, so trades in extended
  // hours never touch them, whatever the provider does with its own live bars.
  private subscribeRegular(
    symbol: string,
    interval: Interval,
    extended: boolean,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
  ) {
    const ms = intervalMs(interval);
    const cached = this.formingParts.get(sessionKey(symbol, interval, extended));
    let sessions = cached?.sessions ?? [];
    let closed = false;
    let unsubscribe = () => {};
    const start = (base: Interval) => {
      if (closed) {
        return;
      }
      unsubscribe = this.followBase({
        symbol,
        base,
        bucketOf: (t) => sessionBucket(t, ms, sessions),
        // A month of calendar ahead keeps a long-lived chart rolling into new sessions without refetching.
        prepare: async () => {
          const now = Date.now();
          const fresh = await this.sessionsOf(symbol, now - 3 * DAY, now + 30 * DAY, extended);
          if (fresh?.length) {
            sessions = fresh;
          }
        },
        cached: cached?.rows,
        regularHours: true,
        onCandle,
        onState,
        seed,
      });
    };
    if (cached) {
      start(cached.base);
    } else {
      void this.regularBaseFor(symbol, interval, Date.now(), extended).then(start, () => {});
    }
    return () => {
      closed = true;
      unsubscribe();
    };
  }

  private followBase(o: {
    symbol: string;
    base: Interval;
    bucketOf: (t: number) => number;
    prepare?: () => Promise<void>;
    cached?: Candle[];
    regularHours?: boolean;
    onCandle: (c: Candle) => void;
    onState?: (s: ConnectionState) => void;
    seed?: Candle;
  }) {
    const parts = new Map<number, Candle>();
    let bucket = -Infinity;
    let synced = false;
    let closed = false;
    let wasOpen = false;
    const pending: Candle[] = [];

    const add = (c: Candle) => {
      const start = o.bucketOf(c.time);
      if (Number.isNaN(start) || start < bucket) {
        return false;
      }
      if (start > bucket) {
        parts.clear();
        bucket = start;
      }
      parts.set(c.time, c);
      return true;
    };
    const emit = () => {
      const bar = merge(parts.values(), bucket);
      if (bar) {
        o.onCandle(bar);
      }
    };
    // After a reconnect, base bars that closed while offline would otherwise be missing or stale.
    const sync = async () => {
      try {
        await o.prepare?.();
        const recent = await this.formingBars(o.symbol, o.base, o.bucketOf, o.regularHours);
        if (closed) {
          return;
        }
        recent.forEach(add);
        if (o.seed?.time === bucket && !parts.has(bucket) && !recent.some((c) => o.bucketOf(c.time) < bucket)) {
          parts.set(bucket, beforeParts(o.seed, parts.values()));
        }
      } catch {
        if (closed) {
          return;
        }
      }
      synced = true;
      pending.splice(0).forEach(add);
      emit();
    };

    if (o.seed && o.cached?.length && o.bucketOf(o.cached[0].time) === o.seed.time) {
      o.cached.forEach(add);
      synced = true;
      if (o.prepare) {
        void o.prepare().catch(() => {});
      }
    } else {
      void sync();
    }

    const unsubscribe = this.inner.subscribeCandles(
      o.symbol,
      o.base,
      (c) => {
        if (!synced) {
          pending.push(c);
        } else if (add(c)) {
          emit();
        }
      },
      (state) => {
        o.onState?.(state);
        if (state !== 'open') {
          return;
        }
        if (wasOpen) {
          synced = false;
          void sync();
        }
        wasOpen = true;
      },
    );
    return () => {
      closed = true;
      unsubscribe();
    };
  }

  private async formingBars(symbol: string, base: Interval, bucketOf: (t: number) => number, regularHours?: boolean) {
    let rows = await this.inner.fetchCandles(symbol, base, { limit: this.page, regularHours });
    const starts = () => rows.map((c) => bucketOf(c.time)).filter((t) => !Number.isNaN(t));
    const bucket = Math.max(...starts());
    while (rows.length < MAX_ROWS && rows.length && !starts().some((t) => t < bucket)) {
      const older = await this.inner.fetchCandles(symbol, base, { endTime: rows[0].time - 1, limit: this.page, regularHours });
      if (!older.length) {
        break;
      }
      rows = older.concat(rows);
    }
    return rows;
  }

  exchangeZone() {
    return this.profile.zone;
  }

  sessions(symbol: string, from: number, to: number) {
    return this.sessionsOf(symbol, from, to);
  }

  // A contract that trades around the clock stands in for a market with hours: while that market is shut, its price
  // is the session's close, as on the chart, not the contract's.
  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    const hoursOf = this.profile.hours;
    if (!hoursOf || !symbols.some((s) => hoursOf(s))) {
      return this.inner.subscribeTickers(symbols, onTick);
    }
    let stopped = false;
    const shut = new Set<string>();
    const stop = this.inner.subscribeTickers(symbols, (t) => {
      const hours = hoursOf(t.symbol);
      if (!hours || Number.isFinite(sessionDay(hours, Date.now()))) {
        shut.delete(t.symbol);
        onTick(t);
        return;
      }
      if (shut.has(t.symbol)) {
        return;
      }
      shut.add(t.symbol);
      void this.sessionClose(t.symbol).then((close) => {
        if (close && !stopped && shut.has(t.symbol)) {
          onTick(close);
        }
      });
    });
    return () => {
      stopped = true;
      stop();
    };
  }

  private async sessionClose(symbol: string): Promise<Ticker | null> {
    const days = await this.fetchCandles(symbol, '1d', { limit: 2, regularHours: true, background: true }).catch(() => []);
    const last = days.at(-1);
    if (!last) {
      return null;
    }
    const before = days.length > 1 ? days[0].close : last.open;
    const change = last.close - before;
    return { symbol, price: last.close, change, changePct: before ? (change / before) * 100 : 0 };
  }

  searchSymbols(query: string): Promise<SymbolInfo[]> {
    return this.inner.searchSymbols(query);
  }

  sourceNote(symbol: string) {
    return this.inner.sourceNote?.(symbol) ?? null;
  }

  onSourceChange(listener: () => void) {
    return this.inner.onSourceChange?.(listener) ?? (() => {});
  }
}
