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
// How much of the first page's reach the others are counted on for, so that few of them take a second request.
const SURE_REACH = 0.92;
// How many bars a day has with its extended hours, for each one of the regular session.
const EXTENDED_SHARE = 2.5;
const DAY = 86_400_000;
const HOUR = 3_600_000;
// Session days are built from hours: every market's sessions open and close on the hour.
const SESSION_BASE: Interval = '1h';

export interface FeedProfile {
  natives: readonly Interval[];
  calendar: Calendar;
  zone: ExchangeZone;
  liveAnyInterval?: boolean;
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
    // The longest session, as a holiday's early close at 13:15 would ask every other day for 15m bars too.
    const session = recent?.reduce<TradingSession | undefined>((full, s) => (full && full.close - full.open > s.close - s.open ? full : s), undefined);
    if (!session) {
      throw new FeedError('unavailable', 'The trading calendar is unavailable right now.');
    }
    const { dayStart } = this.profile.calendar;
    const base = regularBase(interval, this.profile.natives, session.open - dayStart(session.open), session.close - dayStart(session.close));
    if (!base) {
      throw new FeedError('not-found', `${intervalLabel(interval)} regular-hours bars aren't available for this market.`);
    }
    return { base, sessionMs: session.close - session.open };
  }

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
    const { base, sessionMs } = await this.regularBaseFor(symbol, interval, opts.endTime ?? Date.now(), extended);
    const factor = Math.max(1, Math.round(ms / intervalMs(base)));
    const inSession = factor === 1 ? limit : (limit + 1) * factor;
    // A feed with its own hours returns every hour of the day, and only the session's rows make bars.
    let needed = this.profile.hours?.(symbol) ? Math.ceil((inSession * DAY) / sessionMs) : inSession;
    let endTime = opts.endTime;
    let rows: Candle[];
    let exhausted: boolean;
    let sessions: TradingSession[];
    let bars: Candle[];
    do {
      ({ rows, exhausted } =
        opts.since === undefined || this.profile.hours?.(symbol)
          ? await this.fetchSessionRows(symbol, interval, base, needed, { ...opts, endTime })
          : await this.fetchSince(symbol, base, opts.since, needed * EXTENDED_SHARE, { ...opts, endTime }));
      if (rows.length === 0) {
        return [];
      }
      sessions = (await this.sessionsOf(symbol, rows[0].time - DAY, rows[rows.length - 1].time + DAY, extended)) ?? [];
      bars = resampleRegular(rows, ms, sessions);
      endTime = rows[0].time - 1;
      needed = MAX_ROWS;
    } while (bars.length === 0 && !exhausted);
    const firstRegular = rows.find((r) => !Number.isNaN(sessionBucket(r.time, ms, sessions)));
    if (!exhausted && bars.length && firstRegular && bars[0].time < firstRegular.time) {
      bars = bars.slice(1);
    }
    const forming = bars[bars.length - 1];
    if (opts.endTime === undefined && forming) {
      const parts = rows.filter((r) => sessionBucket(r.time, ms, sessions) === forming.time);
      this.formingParts.set(sessionKey(symbol, interval, extended), { rows: parts, base, sessions });
    }
    return opts.since === undefined ? bars.slice(-limit) : bars;
  }

  async fetchCandles(symbol: string, interval: Interval, opts: CandleRequest = {}) {
    if (this.bySession(symbol, interval, opts)) {
      const hours = this.profile.hours?.(symbol);
      return hours && !isIntraday(interval)
        ? this.fetchSessionDays(symbol, interval, hours, opts)
        : this.fetchRegular(symbol, interval, opts);
    }
    const base = this.baseFor(interval);
    if (base === interval && opts.since !== undefined) {
      return (await this.fetchSince(symbol, interval, opts.since, opts.limit ?? PAGE, opts)).rows;
    }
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
    const { rows, exhausted } =
      opts.since === undefined
        ? await this.fetchBase(symbol, base, (limit + 1) * factor, opts)
        : await this.fetchSince(symbol, base, opts.since, (limit + 1) * factor, opts);
    let bars = resample(rows, interval, calendar);
    if (!exhausted && bars.length && bars[0].time < rows[0].time) {
      bars = bars.slice(1);
    }
    const forming = bars[bars.length - 1];
    if (opts.endTime === undefined && forming) {
      this.formingParts.set(`${symbol}|${interval}`, { rows: rows.filter((r) => r.time >= forming.time), base });
    }
    return opts.since === undefined ? bars.slice(-limit) : bars;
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

  // Every bar back to a moment. The first page shows how far one reaches, whatever hours the market keeps, and the
  // rest is split into stretches a little shorter than that, each loaded until it is whole.
  private async fetchSince(symbol: string, base: Interval, since: number, most: number, { endTime, background, signal, regularHours }: CandleRequest) {
    const load = (end: number | undefined, limit: number) =>
      this.inner.fetchCandles(symbol, base, { endTime: end, limit, background, signal, regularHours });
    const first = await load(endTime, this.page);
    if (first.length === 0 || first[0].time <= since) {
      return { rows: first, exhausted: first.length === 0 };
    }
    const ms = intervalMs(base);
    const newest = endTime ?? first[first.length - 1].time;
    const reach = Math.max(ms, (newest - first[0].time) * SURE_REACH);
    const lanes = Math.min(Math.ceil((first[0].time - since) / reach), Math.max(1, Math.ceil(most / first.length) - 1));
    const oldest = Math.max(since, first[0].time - lanes * reach);
    let exhausted = false;
    const stretch = async (k: number) => {
      const from = Math.max(oldest, first[0].time - (k + 1) * reach);
      let rows: Candle[] = [];
      for (let end = first[0].time - k * reach - 1; end >= from; end = rows[0].time - 1) {
        const older = await load(end, rows.length ? Math.min(this.page, Math.ceil((end - from) / ms) + 1) : this.page);
        if (older.length === 0) {
          exhausted = true;
          break;
        }
        rows = older.concat(rows);
      }
      return rows;
    };
    const older = await Promise.all(Array.from({ length: lanes }, (_, k) => stretch(k)));
    const all = older.reverse().flat().concat(first).sort((a, b) => a.time - b.time);
    return { rows: all.filter((c, i) => i === 0 || c.time !== all[i - 1].time), exhausted };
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
      void this.regularBaseFor(symbol, interval, Date.now(), extended).then((found) => start(found.base), () => {});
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
    const limit = Math.min(this.page, PAGE);
    let rows = await this.inner.fetchCandles(symbol, base, { limit, regularHours });
    const starts = () => rows.map((c) => bucketOf(c.time)).filter((t) => !Number.isNaN(t));
    const bucket = Math.max(...starts());
    while (rows.length < MAX_ROWS && rows.length && !starts().some((t) => t < bucket)) {
      const older = await this.inner.fetchCandles(symbol, base, { endTime: rows[0].time - 1, limit, regularHours });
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
