import { Interest } from '../shared/interest.ts';
import {
  TIMEFRAMES,
  type WireAsset,
  type WireBar,
  type WireActions,
  type WireNews,
  type WireNewsPage,
  type WireDividend,
  type WireQuote,
  type WireScreener,
  type WireSession,
} from '../shared/stocks.ts';
import { newYorkDay, newYorkOffset, newYorkTime } from '../src/data/sessions.ts';
import type { StockConfig } from './config.ts';
import { PromiseCache } from './cache.ts';
import { HeldBars, inWindows } from './heldBars.ts';
import { HttpError } from './http.ts';
import { buildScreener, MARKET_BATCH, UsualVolumes } from './market.ts';
import { dirname } from 'node:path';
import { OptionsDesk } from './options.ts';

const MINUTE = 60_000;
const USAGE_WINDOW = 10 * MINUTE;
const SNAPSHOT_BATCH = 200;
// Alpaca pages bars by a stretch of time, not by count; a few pages keep loads within the free plan's rate limit.
const MAX_BAR_PAGES = 4;
const ASSET_TTL = 12 * 60 * MINUTE;
const DAY = 24 * 60 * MINUTE;
const WINDOWED: Record<string, number> = { '5Min': 5 * MINUTE, '15Min': 15 * MINUTE, '30Min': 30 * MINUTE, '1Hour': 60 * MINUTE };
const WINDOW = 14 * DAY;
const MAX_WINDOWS = 16;
const OVERNIGHT_WINDOW = 4 * WINDOW;
const HELD_SERIES = 120;
const TRADING_MS_PER_DAY = (16 * 5 * 60 * MINUTE) / 7;
const windowsFor = (timeframe: string, limit: number) =>
  Math.max(1, Math.min(MAX_WINDOWS, Math.ceil(limit / ((WINDOW / DAY) * (TRADING_MS_PER_DAY / WINDOWED[timeframe])))));
const BAR_CACHE_SIZE = 300;
// Alpaca's free plan allows 200 requests a minute, so excess queues and a 429 waits and retries.
const MAX_IN_FLIGHT = 6;
const RATE_LIMIT_RETRIES = 3;
const BACKGROUND_BUDGET = 140;
const SEARCHABLE_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'ARCA', 'AMEX', 'BATS']);
const SCREENER_TTL = 30_000;
const ACTIONS_TTL = 24 * 60 * MINUTE;
const NEWS_TTL = 2 * MINUTE;
const NEWS_BATCH = 100;
const MAX_NEWS_PAGES = 6;
const DIVIDENDS_TTL = 6 * 60 * MINUTE;
const DELAYED_TTL = 10_000;
const WHOLE_MARKET_TTL = MINUTE;
const WHOLE_MARKET_KEEP = 5 * MINUTE;
const LAST_BARS_TTL = 10 * 60_000;
const DELAY_MS = 15 * 60_000;
const SESSION_BARS = new Set(['1Min', '5Min', '15Min', '30Min', '1Hour']);
const OVERNIGHT_FEED = 'boats';
const INTRADAY_PER_BAR = DAY / TRADING_MS_PER_DAY;
// Alpaca chains intraday pages stock by stock: 37 stocks in one chain took 11 s, in chains of 4 side by side 1.7 s.
const INTRADAY_GROUP = 4;
const BATCHED: Record<string, { perBar: number; pad: number; group?: number }> = {
  '5m': { perBar: 5 * MINUTE * INTRADAY_PER_BAR, pad: 4 * DAY, group: INTRADAY_GROUP },
  '1h': { perBar: 60 * MINUTE * INTRADAY_PER_BAR, pad: 4 * DAY, group: INTRADAY_GROUP },
  '1d': { perBar: 1.5 * DAY, pad: 10 * DAY },
  '1w': { perBar: 7.2 * DAY, pad: 10 * DAY },
  '1M': { perBar: 31 * DAY, pad: 10 * DAY },
};
const BATCH_BARS = 10_000;
const maxBatchPages = (stocks: number) => 2 * stocks + 5;
const BATCH_TTL = 30_000;
export const MAX_BATCH_SYMBOLS = 100;

export interface RawBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  vw?: number;
}

export interface RawSnapshot {
  latestTrade?: { p: number; t: string };
  dailyBar?: RawBar;
  prevDailyBar?: RawBar;
}

interface RawCalendarDay {
  date: string;
  open: string;
  close: string;
  session_open: string;
  session_close: string;
}

const hhmm = (t: string) => (t.includes(':') ? t : `${t.slice(0, 2)}:${t.slice(2)}`);

const NEW_YORK = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

function newYorkClock(t: number) {
  const p = Object.fromEntries(NEW_YORK.formatToParts(t).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}

// The delayed full-market feed lags 15 minutes, so the window stays open that much past the close.
export function inSession(days: WireSession[], t: number) {
  const { date, minute } = newYorkClock(t);
  const day = days.find((d) => d.d === date);
  return !!day && minutes(day.pre) <= minute && minute < minutes(day.post) + 15;
}

export function sessionPart(days: WireSession[], t: number): 'pre' | 'regular' | 'post' | null {
  const { date, minute } = newYorkClock(t);
  const day = days.find((d) => d.d === date);
  if (!day || minute < minutes(day.pre) || minute >= minutes(day.post)) {
    return null;
  }
  return minute < minutes(day.o) ? 'pre' : minute < minutes(day.c) ? 'regular' : 'post';
}

const ACTION_PAGES = 20;
const ACTION_BATCH = 100;
const OVERNIGHT_OPEN = 20 * 60;
const OVERNIGHT_CLOSE = 4 * 60;

// A trade stamped outside the overnight session, such as Friday night, is a late report.
export function overnightOpen(days: WireSession[], t: number) {
  const { date, minute } = newYorkClock(t);
  const leadsInto = minute >= OVERNIGHT_OPEN ? newYorkClock(t + 12 * 3_600_000).date : minute < OVERNIGHT_CLOSE ? date : null;
  return leadsInto !== null && (!days.length || days.some((d) => d.d === leadsInto));
}

// Off-exchange trades are reported hours late at old prices, so outside a session the session's last bar stands in.
export function marketTrade(snapshot: RawSnapshot, days: WireSession[], lastBar?: RawBar): RawSnapshot {
  const { latestTrade: trade, dailyBar: daily } = snapshot;
  if (!trade || !days.length || sessionPart(days, Date.parse(trade.t)) !== null) {
    return snapshot;
  }
  if (lastBar) {
    return { ...snapshot, latestTrade: { p: lastBar.c, t: lastBar.t } };
  }
  if (!daily) {
    return snapshot;
  }
  const { date } = newYorkClock(Date.parse(daily.t));
  const day = days.find((d) => d.d === date);
  const close = day ? newYorkTime(day.d, day.c) : Date.parse(daily.t);
  return { ...snapshot, latestTrade: { p: daily.c, t: new Date(Math.min(close, Date.parse(trade.t))).toISOString() } };
}

function extendedOf(days: WireSession[], t: number) {
  const part = sessionPart(days, t);
  return part === 'pre' || part === 'post' ? part : undefined;
}

// The delayed feed still shows the session for 15 minutes after it ends.
export function quotePart(days: WireSession[], t: number | undefined, now: number) {
  return t !== undefined && (extendedOf(days, now) ?? extendedOf(days, now - DELAY_MS)) ? extendedOf(days, t) : undefined;
}

export const newYorkYears = (bars: WireBar[]) => [...new Set(bars.map((b) => new Date(b.t + newYorkOffset(b.t)).getUTCFullYear()))];

// Overnight trades reach the consolidated feed stamped up to a day late, so its bars are kept only within sessions.
export function sessionBars(bars: WireBar[], days: WireSession[], overnight = false) {
  if (overnight) {
    return bars.filter((b) => overnightOpen(days, b.t));
  }
  return days.length ? bars.filter((b) => sessionPart(days, b.t) !== null) : bars;
}

export function withOvernight(day: WireBar[], night: WireBar[]) {
  const from = day[0]?.t ?? Infinity;
  return [...day, ...night.filter((b) => b.t >= from)].sort((a, b) => a.t - b.t);
}

export const toSession = (day: RawCalendarDay): WireSession => ({
  d: day.date,
  pre: hhmm(day.session_open),
  o: hhmm(day.open),
  c: hhmm(day.close),
  post: hhmm(day.session_close),
});

interface RawAsset {
  symbol: string;
  name: string;
  exchange: string;
  status: string;
  tradable: boolean;
}

const toWire = (b: RawBar): WireBar => ({ t: Date.parse(b.t), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
const iso = (ms: number) => new Date(ms).toISOString();

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function plainText(html: string) {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] !== '#') {
        return ENTITIES[e.toLowerCase()] ?? m;
      }
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export function mergeRecent(history: WireBar[], recent: WireBar[], settled = false): WireBar[] {
  const out = history.slice();
  const last = out[out.length - 1];
  for (const bar of recent) {
    if (last && bar.t < last.t) {
      continue;
    }
    if (last && bar.t === last.t) {
      if (settled) {
        continue;
      }
      out[out.length - 1] = { ...last, h: Math.max(last.h, bar.h), l: Math.min(last.l, bar.l), c: bar.c };
    } else {
      out.push(bar);
    }
  }
  return out;
}

export function mergeDelayed(live: RawSnapshot, delayed: RawSnapshot | undefined) {
  const trade = delayed?.latestTrade;
  if (!trade) {
    return null;
  }
  const t = Date.parse(trade.t);
  const liveT = live.latestTrade ? Date.parse(live.latestTrade.t) : -Infinity;
  return t > liveT ? { p: trade.p, t } : null;
}

export function previousClose(snapshot: RawSnapshot, traded: number) {
  const daily = snapshot.dailyBar;
  if (!daily) {
    return snapshot.prevDailyBar?.c ?? NaN;
  }
  const sameSession = newYorkDay(Date.parse(daily.t)) === newYorkDay(traded);
  return sameSession ? (snapshot.prevDailyBar?.c ?? daily.o) : daily.c;
}

// The full market's snapshot comes 15 minutes late, so it can still be on the day before, but never on a later day than
// a live trade. A stock IEX hasn't traded today is, and then only IEX's own days match its price.
export function officialPreviousClose(live: RawSnapshot, whole: RawSnapshot | undefined, traded: number) {
  const day = whole?.dailyBar && newYorkDay(Date.parse(whole.dailyBar.t));
  return previousClose(whole && day && day <= newYorkDay(traded) ? whole : live, traded);
}

// 'all' also takes the dividends paid since out of past prices.
export type Adjustment = 'split' | 'all';

export function newestOf(pages: { stories: WireNews[]; next: string | null }[]): WireNewsPage {
  const whole = Math.max(-Infinity, ...pages.filter((p) => p.next).map((p) => p.stories.at(-1)?.t ?? -Infinity));
  const all = new Map(pages.flatMap((p) => p.stories).map((s) => [s.id, s]));
  return { stories: [...all.values()].filter((s) => s.t >= whole).sort((a, b) => b.t - a.t || b.id - a.id), more: pages.some((p) => p.next) };
}

export class AlpacaClient {
  private readonly config: StockConfig;
  private readonly assets = new PromiseCache<WireAsset[]>(1);
  private readonly calendars = new PromiseCache<WireSession[]>(BAR_CACHE_SIZE);
  private readonly lastBars = new PromiseCache<Record<string, RawBar[]>>(BAR_CACHE_SIZE);
  private readonly dividendCache = new PromiseCache<WireDividend[]>(BAR_CACHE_SIZE);
  private readonly wholeMarket = new Map<string, { at: number; snap: RawSnapshot }>();
  private readonly wholeMarketCache = new PromiseCache<void>(BAR_CACHE_SIZE);
  private calendarDays: WireSession[] = [];
  private readonly barCache = new PromiseCache<WireBar[]>(BAR_CACHE_SIZE);
  private readonly heldBars: HeldBars;
  private readonly interests = new Map<string, Interest>();
  private readonly widestLatest = new Map<string, number>();
  private readonly usualVolumes: UsualVolumes;
  private readonly closesCache = new PromiseCache<Map<string, number>>(20);
  private readonly screenerCache = new PromiseCache<WireScreener>(1);
  private readonly batchCache = new PromiseCache<Record<string, WireBar[]>>(BAR_CACHE_SIZE);
  private readonly newsCache = new PromiseCache<WireNews[]>(BAR_CACHE_SIZE);
  private readonly newestCache = new PromiseCache<WireNewsPage>(20);
  private readonly actionsCache = new PromiseCache<WireActions>(BAR_CACHE_SIZE);
  private readonly listingCache = new PromiseCache<number>(BAR_CACHE_SIZE);
  private readonly delayedCache = new PromiseCache<Record<string, RawSnapshot> | null>(BAR_CACHE_SIZE);
  readonly options: OptionsDesk;
  private inFlight = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly waitingBackground: (() => void)[] = [];
  private readonly calls: { at: number; what: string; background: boolean; refused: boolean }[] = [];
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(config: StockConfig, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), barsDir: string | null = null) {
    this.config = config;
    this.heldBars = new HeldBars(HELD_SERIES, barsDir);
    this.usualVolumes = new UsualVolumes(barsDir && dirname(barsDir));
    this.sleep = sleep;
    this.options = new OptionsDesk(config, (url, background) => this.get(url, background));
  }

  get busy() {
    return this.waiting.length > 0 || this.callsLastMinute() >= BACKGROUND_BUDGET;
  }

  private async get<T>(url: string, background = false, signal?: AbortSignal): Promise<T> {
    if (this.inFlight >= MAX_IN_FLIGHT) {
      const queue = background ? this.waitingBackground : this.waiting;
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal?.removeEventListener('abort', leave);
          resolve();
        };
        const leave = () => {
          queue.splice(queue.indexOf(go) >>> 0, 1);
          reject(new HttpError(499, 'Nobody is waiting for these bars any more'));
        };
        queue.push(go);
        signal?.addEventListener('abort', leave, { once: true });
      });
    }
    if (signal?.aborted) {
      (this.waiting.shift() ?? this.waitingBackground.shift())?.();
      throw new HttpError(499, 'Nobody is waiting for these bars any more');
    }
    this.inFlight++;
    try {
      return await this.request<T>(url, background);
    } finally {
      this.inFlight--;
      (this.waiting.shift() ?? this.waitingBackground.shift())?.();
    }
  }

  private callsLastMinute(now = Date.now()) {
    while (this.calls.length && this.calls[0].at <= now - USAGE_WINDOW) {
      this.calls.shift();
    }
    let n = 0;
    for (let i = this.calls.length - 1; i >= 0 && this.calls[i].at > now - MINUTE; i--) {
      n++;
    }
    return n;
  }

  usage(now = Date.now()) {
    const lastMinute = this.callsLastMinute(now);
    const by = new Map<string, { what: string; lastMinute: number; last10Minutes: number; refused: number }>();
    for (const c of this.calls) {
      const key = `${c.what}${c.background ? ' (background)' : ''}`;
      const row = by.get(key) ?? { what: key, lastMinute: 0, last10Minutes: 0, refused: 0 };
      row.last10Minutes++;
      row.lastMinute += c.at > now - MINUTE ? 1 : 0;
      row.refused += c.refused ? 1 : 0;
      by.set(key, row);
    }
    return { lastMinute, limit: 200, byEndpoint: [...by.values()].sort((a, b) => b.last10Minutes - a.last10Minutes) };
  }

  private async request<T>(url: string, background = false): Promise<T> {
    const u = new URL(url);
    const timeframe = u.searchParams.get('timeframe');
    const what = `${u.pathname.replace(/(\/options\/snapshots)\/.*/, '$1')}${timeframe ? ` ${timeframe}` : ''}`;
    let res: Response;
    for (let attempt = 0; ; attempt++) {
      const call = { at: Date.now(), what, background, refused: false };
      this.calls.push(call);
      res = await fetch(url, {
        headers: { 'APCA-API-KEY-ID': this.config.keyId, 'APCA-API-SECRET-KEY': this.config.secret },
      });
      call.refused = res.status === 429;
      if (res.status !== 429 || attempt === RATE_LIMIT_RETRIES) {
        break;
      }
      await res.body?.cancel();
      const after = Number(res.headers.get('retry-after'));
      await this.sleep(after > 0 ? Math.min(after, 30) * 1000 : 1000 * 2 ** attempt);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { message?: string } | null;
      throw new HttpError(res.status === 401 || res.status === 403 ? res.status : 502, `Alpaca: ${body?.message ?? res.statusText}`);
    }
    return (await res.json()) as T;
  }

  private async barsPage(ticker: string, timeframe: string, params: Record<string, string>, background = false, signal?: AbortSignal) {
    const limit = Number(params.limit);
    const out: WireBar[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_BAR_PAGES && out.length < limit; page++) {
      const query = new URLSearchParams({ symbols: ticker, timeframe, adjustment: 'split', ...params });
      if (token) {
        query.set('page_token', token);
      }
      const body = await this.get<{ bars: Record<string, RawBar[]> | null; next_page_token?: string | null }>(
        `${this.config.dataUrl}/v2/stocks/bars?${query}`,
        background,
        signal,
      );
      out.push(...(body.bars?.[ticker] ?? []).map(toWire));
      token = body.next_page_token ?? undefined;
      if (!token) {
        break;
      }
    }
    return (await this.inSessions(out, timeframe, params.feed === OVERNIGHT_FEED)).slice(0, limit);
  }

  private async inSessions(bars: WireBar[], timeframe: string, overnight = false) {
    if (!SESSION_BARS.has(timeframe) || !bars.length) {
      return bars;
    }
    const days = await Promise.all(newYorkYears(bars).map((y) => this.calendar(y))).then((d) => d.flat(), () => []);
    return sessionBars(bars, days, overnight);
  }

  bars(
    ticker: string,
    interval: string,
    end: number | undefined,
    limit: number,
    background = false,
    signal?: AbortSignal,
    overnight = true,
    adjustment: Adjustment = 'split',
  ): Promise<WireBar[]> {
    const now = Date.now();
    const series = this.series(ticker, interval, overnight, adjustment);
    if (end === undefined) {
      const widest = this.widestLatest.get(series);
      const wider = this.interests.get(`${series}||${widest}`)?.signal.aborted ? undefined : this.latestWithin(series, limit);
      if (wider) {
        this.interests.get(`${series}||${widest}`)?.join(signal);
        return wider;
      }
      this.widestLatest.set(series, limit);
    }
    const key = `${series}|${end ?? ''}|${limit}`;
    if (this.interests.get(key)?.signal.aborted) {
      this.barCache.drop(key);
      this.interests.delete(key);
    }
    const settled = end !== undefined && end < now - 60 * MINUTE;
    const bars = this.barCache.get(key, settled ? 60 * MINUTE : 10_000, () => {
      const interest = new Interest();
      this.interests.set(key, interest);
      return this.loadBars(ticker, interval, end, limit, now, background, overnight, adjustment, interest.signal).finally(() => {
        if (this.interests.get(key) === interest) {
          this.interests.delete(key);
        }
      });
    });
    this.interests.get(key)?.join(signal);
    return bars;
  }

  private latestWithin(series: string, limit: number) {
    const widest = this.widestLatest.get(series);
    if (widest === undefined || widest < limit) {
      return undefined;
    }
    return this.barCache.peek(`${series}||${widest}`)?.then((bars) => bars.slice(-limit));
  }

  private series(ticker: string, interval: string, overnight: boolean, adjustment: Adjustment) {
    const timeframe = Object.hasOwn(TIMEFRAMES, interval) ? TIMEFRAMES[interval] : undefined;
    const hours = overnight || !timeframe || !SESSION_BARS.has(timeframe) ? '' : '|day';
    return `${ticker}|${interval}${hours}${adjustment === 'split' ? '' : `|${adjustment}`}`;
  }

  backgroundBars(
    ticker: string,
    interval: string,
    end: number | undefined,
    limit: number,
    signal?: AbortSignal,
    overnight = true,
    adjustment: Adjustment = 'split',
  ): Promise<WireBar[]> | null {
    const series = this.series(ticker, interval, overnight, adjustment);
    const cached = (end === undefined ? this.latestWithin(series, limit) : undefined) ?? this.barCache.peek(`${series}|${end ?? ''}|${limit}`);
    if (cached) {
      return cached;
    }
    if (this.busy) {
      return null;
    }
    return this.bars(ticker, interval, end, limit, true, signal, overnight, adjustment);
  }

  backgroundBarsMany(tickers: string[], interval: string, limit: number, adjustment: Adjustment = 'split'): Promise<Record<string, WireBar[]>> | null {
    if (!Object.hasOwn(BATCHED, interval)) {
      throw new HttpError(400, `Unsupported interval ${interval}`);
    }
    if (this.busy) {
      return null;
    }
    return this.loadBarsMany(tickers, interval, limit, true, adjustment);
  }

  barsMany(tickers: string[], interval: string, limit: number, adjustment: Adjustment = 'split'): Promise<Record<string, WireBar[]>> {
    if (!Object.hasOwn(BATCHED, interval)) {
      throw new HttpError(400, `Unsupported interval ${interval}`);
    }
    return this.loadBarsMany(tickers, interval, limit, false, adjustment);
  }

  private loadBarsMany(tickers: string[], interval: string, limit: number, background: boolean, adjustment: Adjustment) {
    return this.batchCache.get(`${interval}|${limit}|${adjustment}|${tickers.join(',')}`, BATCH_TTL, () =>
      this.fetchBarsMany(tickers, interval, limit, background, adjustment),
    );
  }

  private async fetchBarsMany(tickers: string[], interval: string, limit: number, background: boolean, adjustment: Adjustment) {
    const timeframe = TIMEFRAMES[interval];
    const now = Date.now();
    const delayed = this.config.feed === 'iex';
    const historyEnd = delayed ? now - 16 * MINUTE : now;
    const { perBar, pad, group } = BATCHED[interval];
    const start = historyEnd - Math.ceil(limit * perBar + pad);
    const size = group ?? Math.max(1, Math.floor(BATCH_BARS / limit));
    const groups: string[][] = [];
    for (let i = 0; i < tickers.length; i += size) {
      groups.push(tickers.slice(i, i + size));
    }
    const across = (feed: string) =>
      Promise.all(groups.map((g) => this.barsAcross(g, timeframe, { start: iso(start), end: iso(historyEnd), feed, adjustment }, background))).then(
        (parts) => Object.assign({}, ...parts) as Record<string, WireBar[]>,
      );
    const [history, night, recent] = await Promise.all([
      across('sip'),
      SESSION_BARS.has(timeframe) ? across(OVERNIGHT_FEED) : null,
      delayed ? this.barsAcross(tickers, timeframe, { start: iso(historyEnd - DAY), feed: 'iex', adjustment }, background) : null,
    ]);
    const settled = this.settled(timeframe, historyEnd);
    const out: Record<string, WireBar[]> = {};
    for (const t of tickers) {
      const day = withOvernight(history[t] ?? [], night?.[t] ?? []);
      const bars = recent?.[t] ? mergeRecent(day, recent[t], settled) : day;
      out[t] = bars.slice(-limit);
    }
    return out;
  }

  private async barsAcross(tickers: string[], timeframe: string, params: Record<string, string>, background: boolean) {
    const out: Record<string, WireBar[]> = {};
    let token: string | undefined;
    for (let page = 0; page < maxBatchPages(tickers.length); page++) {
      const query = new URLSearchParams({ symbols: tickers.join(','), timeframe, adjustment: 'split', limit: '10000', sort: 'asc', ...params });
      if (token) {
        query.set('page_token', token);
      }
      const body = await this.get<{ bars: Record<string, RawBar[]> | null; next_page_token?: string | null }>(
        `${this.config.dataUrl}/v2/stocks/bars?${query}`,
        background,
      );
      for (const [s, bars] of Object.entries(body.bars ?? {})) {
        (out[s] ??= []).push(...bars.map(toWire));
      }
      token = body.next_page_token ?? undefined;
      if (!token) {
        break;
      }
    }
    for (const [s, bars] of Object.entries(out)) {
      out[s] = await this.inSessions(bars, timeframe, params.feed === OVERNIGHT_FEED);
    }
    return out;
  }

  private async loadBars(
    ticker: string,
    interval: string,
    end: number | undefined,
    limit: number,
    now: number,
    background: boolean,
    overnight: boolean,
    adjustment: Adjustment,
    signal?: AbortSignal,
  ) {
    const timeframe = Object.hasOwn(TIMEFRAMES, interval) ? TIMEFRAMES[interval] : undefined;
    if (!timeframe) {
      throw new HttpError(400, `Unsupported interval ${interval}`);
    }
    // The free plan serves full-market (SIP) history only up to 15 minutes ago; IEX fills in the rest live.
    const delayed = this.config.feed === 'iex';
    const historyEnd = delayed ? Math.min(end ?? now, now - 16 * MINUTE) : (end ?? now);
    const recent =
      delayed && end === undefined
        ? this.barsPage(
            ticker,
            timeframe,
            { start: iso(historyEnd - (WINDOWED[timeframe] ?? DAY)), limit: '10000', sort: 'asc', feed: 'iex', adjustment },
            background,
            signal,
          )
        : null;
    const night = !overnight || !SESSION_BARS.has(timeframe)
      ? null
      : WINDOWED[timeframe]
        ? this.windowed(ticker, timeframe, OVERNIGHT_FEED, historyEnd, limit, end === undefined, background, adjustment, signal)
        : this.barsPage(
            ticker,
            timeframe,
            { start: '2015-01-01T00:00:00Z', end: iso(historyEnd), limit: String(Math.min(10_000, limit)), sort: 'desc', feed: OVERNIGHT_FEED, adjustment },
            background,
            signal,
          ).then((page) => page.reverse());
    const history = WINDOWED[timeframe]
      ? this.windowed(ticker, timeframe, 'sip', historyEnd, limit, end === undefined, background, adjustment, signal).then((bars) => bars.slice(-limit))
      : this.barsPage(
          ticker,
          timeframe,
          { start: '2015-01-01T00:00:00Z', end: iso(historyEnd), limit: String(Math.min(10_000, limit)), sort: 'desc', feed: 'sip', adjustment },
          background,
          signal,
        ).then((page) => page.reverse());
    // Awaited together: a failure in one must not leave another's rejection unhandled, which ends Node.
    const [day, nightBars, latest, listed] = await Promise.all([history, night, recent, this.listing(ticker, background)]);
    const older = nightBars ? withOvernight(day, nightBars).slice(-limit) : day;
    const bars = latest ? mergeRecent(older, latest, this.settled(timeframe, historyEnd)) : older;
    return listed ? bars.filter((b) => b.t >= listed) : bars;
  }

  private settled(timeframe: string, historyEnd: number) {
    return !WINDOWED[timeframe] && !timeframe.endsWith('Min') && this.calendarDays.length > 0 && sessionPart(this.calendarDays, historyEnd) !== 'regular';
  }

  private windowed(
    ticker: string,
    timeframe: string,
    feed: string,
    end: number,
    limit: number,
    latest: boolean,
    background: boolean,
    adjustment: Adjustment,
    signal?: AbortSignal,
  ) {
    const fetch = (from: number, to: number) =>
      this.barsPage(ticker, timeframe, { start: iso(from), end: iso(to), limit: '10000', sort: 'asc', feed, adjustment }, background, signal);
    const span = feed === OVERNIGHT_FEED ? OVERNIGHT_WINDOW : WINDOW;
    const start = end - windowsFor(timeframe, limit) * WINDOW;
    return latest ? this.heldBars.range(`${ticker}|${timeframe}|${feed}|${adjustment}`, start, end, span, fetch) : inWindows(start, end, span, fetch);
  }

  // Outside trading hours IEX knows only its own last trades, which differ from the consolidated close.
  private async snapshotFeed(now: number) {
    const trading = await this.calendar(new Date(now).getUTCFullYear())
      .then((days) => inSession(days, now))
      .catch(() => true);
    if (this.config.feed === 'sip') {
      return 'sip';
    }
    return trading ? 'iex' : 'delayed_sip';
  }

  async quotes(tickers: string[], spent = { calls: 0 }): Promise<WireQuote[]> {
    const now = Date.now();
    const out: WireQuote[] = [];
    const feed = await this.snapshotFeed(now);
    // Outside the session almost no single stock trades on IEX, so its last trade is the 4 pm close.
    const extended = feed === 'iex' && this.extendedPart(now) !== undefined;
    // The free plan sees Blue Ocean's overnight venue only 15 minutes late.
    const overnight = feed === 'delayed_sip' && this.config.feed === 'iex';
    for (let i = 0; i < tickers.length; i += SNAPSHOT_BATCH) {
      const symbols = tickers.slice(i, i + SNAPSHOT_BATCH).join(',');
      if (feed === 'iex') {
        this.refreshWholeMarket(symbols, spent);
      }
      const [snapshots, delayed, night] = await Promise.all([
        this.snapshots(symbols, feed, spent),
        extended ? this.delayedSnapshots(symbols, 'delayed_sip', spent) : null,
        overnight ? this.delayedSnapshots(symbols, 'overnight', spent) : null,
      ]);
      const days = this.calendarDays;
      const closed = Object.values(snapshots).some((s) => s.latestTrade && sessionPart(days, Date.parse(s.latestTrade.t)) === null);
      const lastBars = closed ? await this.lastSessionBars(symbols, now, spent) : {};
      for (const [s, raw] of Object.entries(snapshots)) {
        const snap = marketTrade(raw, days, lastBars[s]?.[0]);
        const late = mergeDelayed(snap, delayed?.[s] && marketTrade(delayed[s], days, lastBars[s]?.[0]));
        const nightly = night?.[s]?.latestTrade;
        const nightTrade = !late && nightly && overnightOpen(this.calendarDays, Date.parse(nightly.t)) ? mergeDelayed(snap, night?.[s]) : null;
        const p = late?.p ?? nightTrade?.p ?? snap.latestTrade?.p ?? snap.dailyBar?.c;
        const t = late?.t ?? nightTrade?.t ?? (snap.latestTrade ? Date.parse(snap.latestTrade.t) : undefined);
        if (p === undefined) {
          continue;
        }
        const rc = late ? (delayed?.[s]?.dailyBar?.c ?? snap.dailyBar?.c) : snap.dailyBar?.c;
        const x = nightTrade && sessionPart(this.calendarDays, nightTrade.t) === null ? 'overnight' : quotePart(days, t, now);
        const kept = feed === 'iex' ? this.wholeMarket.get(s) : undefined;
        const whole = kept && kept.at > now - WHOLE_MARKET_KEEP ? kept.snap : undefined;
        const v = feed === 'iex' ? whole?.dailyBar?.v : snap.dailyBar?.v;
        out.push({ s, p, pc: officialPreviousClose(snap, whole, t ?? now), rc, t, x, v, ...(late || nightTrade ? { dl: 1 as const } : {}) });
      }
    }
    return out;
  }

  // Empty if it can't be had yet: the free plan keeps back the latest 15 minutes.
  private lastSessionBars(symbols: string, now: number, spent: { calls: number }) {
    const day = this.calendarDays.filter((d) => newYorkTime(d.d, d.post) <= now).sort((a, b) => a.d.localeCompare(b.d)).at(-1);
    if (!day) {
      return Promise.resolve<Record<string, RawBar[]>>({});
    }
    const load = async () => {
      spent.calls++;
      const query = new URLSearchParams({
        symbols,
        timeframe: '1Min',
        start: new Date(newYorkTime(day.d, day.c)).toISOString(),
        end: new Date(newYorkTime(day.d, day.post)).toISOString(),
        limit: '10000',
        sort: 'desc',
        feed: 'sip',
      });
      const body = await this.get<{ bars?: Record<string, RawBar[]> }>(`${this.config.dataUrl}/v2/stocks/bars?${query}`, true);
      return body.bars ?? {};
    };
    return this.lastBars.get(`${day.d}|${symbols}`, LAST_BARS_TTL, load).catch(() => ({}));
  }

  private snapshots(symbols: string, feed: string, spent: { calls: number }) {
    spent.calls++;
    return this.get<Record<string, RawSnapshot>>(`${this.config.dataUrl}/v2/stocks/snapshots?${new URLSearchParams({ symbols, feed })}`);
  }

  // IEX's own volume is a few percent of the market's, and its last trade of a day isn't the official close. Nothing waits for this: the next poll carries what it found.
  private refreshWholeMarket(symbols: string, spent: { calls: number }) {
    const load = async () => {
      for (const [s, snap] of Object.entries((await this.snapshots(symbols, 'delayed_sip', spent)) ?? {})) {
        this.wholeMarket.set(s, { at: Date.now(), snap });
      }
    };
    void this.wholeMarketCache.get(symbols, WHOLE_MARKET_TTL, load).catch(() => {});
  }

  private delayedSnapshots(symbols: string, feed: string, spent: { calls: number }) {
    return this.delayedCache.get(`${feed}|${symbols}`, DELAYED_TTL, () => this.snapshots(symbols, feed, spent).catch(() => null));
  }

  news(symbol: string): Promise<WireNews[]> {
    const query = new URLSearchParams({ symbols: symbol, limit: '40', sort: 'desc' });
    return this.newsCache.get(symbol, NEWS_TTL, async () => (await this.newsPage(query)).stories);
  }

  // The newest about any of them, up to a moment. Each batch goes back as far as its page does, so only what is newer than
  // where the shortest of them ends is whole.
  newsOf(tickers: string[], before?: number): Promise<WireNewsPage> {
    const load = async () => {
      const batches = Array.from({ length: Math.ceil(tickers.length / NEWS_BATCH) }, (_, i) => tickers.slice(i * NEWS_BATCH, (i + 1) * NEWS_BATCH));
      const pages = await Promise.all(
        batches.map((batch) => {
          const query = new URLSearchParams({ symbols: batch.join(','), limit: '50', sort: 'desc' });
          if (before !== undefined) {
            query.set('end', iso(before));
          }
          return this.newsPage(query);
        }),
      );
      return newestOf(pages);
    };
    return before === undefined ? this.newestCache.get([...tickers].sort().join(), NEWS_TTL, load) : load();
  }

  // Everything written about any of them since a moment.
  async newsSince(tickers: string[], since: number): Promise<WireNews[]> {
    const out = new Map<number, WireNews>();
    for (let i = 0; i < tickers.length; i += NEWS_BATCH) {
      const query = new URLSearchParams({ symbols: tickers.slice(i, i + NEWS_BATCH).join(','), start: iso(since), limit: '50', sort: 'asc' });
      for (let page = 0; page < MAX_NEWS_PAGES; page++) {
        const { stories, next } = await this.newsPage(query, true);
        stories.forEach((s) => out.set(s.id, s));
        if (!next) {
          break;
        }
        query.set('page_token', next);
      }
    }
    return [...out.values()];
  }

  private async newsPage(query: URLSearchParams, background = false) {
    type Raw = { id: number; created_at: string; headline?: string; summary?: string; source?: string; url?: string; symbols?: string[] };
    const body = await this.get<{ news?: Raw[]; next_page_token?: string | null }>(`${this.config.dataUrl}/v1beta1/news?${query}`, background);
    const stories = (body.news ?? []).flatMap((n): WireNews[] =>
      n.headline && /^https?:\/\//.test(n.url ?? '')
        ? [
            {
              id: n.id,
              t: Date.parse(n.created_at),
              headline: plainText(n.headline),
              summary: plainText(n.summary ?? ''),
              source: (n.source ?? '').replace(/^\w/, (c) => c.toUpperCase()),
              url: n.url!,
              symbols: n.symbols ?? [],
            },
          ]
        : [],
    );
    return { stories, next: body.next_page_token ?? null };
  }

  actions(ticker: string): Promise<WireActions> {
    return this.actionsCache.get(ticker, ACTIONS_TTL, async () => (await this.loadActions([ticker])).get(ticker)!);
  }

  // Declared ones included, up to a year ahead: without an end date Alpaca leaves out those not yet paid.
  async dividends(tickers: string[]): Promise<Record<string, WireDividend[]>> {
    const asked = new Map(tickers.map((t) => [t, this.dividendCache.peek(t)]));
    const missing = tickers.filter((t) => !asked.get(t));
    for (let i = 0; i < missing.length; i += ACTION_BATCH) {
      const batch = missing.slice(i, i + ACTION_BATCH);
      const loading = this.loadDividends(batch);
      for (const t of batch) {
        const own = this.dividendCache.get(t, DIVIDENDS_TTL, () => loading.then((found) => found[t] ?? []));
        own.catch(() => {});
        asked.set(t, own);
      }
    }
    return Object.fromEntries(await Promise.all([...asked].map(async ([t, list]) => [t, await list!] as const)));
  }

  private async loadDividends(tickers: string[]) {
    type Dividend = { symbol: string; ex_date: string; rate: number; payable_date?: string; special?: boolean };
    const day = (t: number) => new Date(t).toISOString().slice(0, 10);
    const query = new URLSearchParams({
      symbols: tickers.join(','),
      types: 'cash_dividend',
      start: day(Date.now() - 400 * DAY),
      end: day(Date.now() + 365 * DAY),
      limit: '1000',
    });
    const out: Record<string, WireDividend[]> = {};
    for (let page = 0; page < ACTION_PAGES; page++) {
      const body: { corporate_actions?: { cash_dividends?: Dividend[] }; next_page_token?: string | null } = await this.get(
        `${this.config.dataUrl}/v1/corporate-actions?${query}`,
        true,
      );
      for (const d of body.corporate_actions?.cash_dividends ?? []) {
        (out[d.symbol] ??= []).push({ d: d.ex_date, a: d.rate, pay: d.payable_date, ...(d.special ? { special: true } : {}) });
      }
      if (!body.next_page_token) {
        break;
      }
      query.set('page_token', body.next_page_token);
    }
    return out;
  }

  async actionsMany(tickers: string[]) {
    const missing = tickers.filter((t) => !this.actionsCache.peek(t));
    for (let i = 0; i < missing.length; i += ACTION_BATCH) {
      const batch = missing.slice(i, i + ACTION_BATCH);
      const loading = this.loadActions(batch);
      for (const t of batch) {
        void this.actionsCache.get(t, ACTIONS_TTL, async () => (await loading).get(t)!).catch(() => {});
      }
    }
    return Promise.allSettled(tickers.map((t) => this.actionsCache.peek(t) ?? this.actions(t)));
  }

  // Intraday bars and corporate actions go by ticker, so a reused ticker (SPCX) brings an earlier security's history.
  private listing(ticker: string, background: boolean): Promise<number> {
    const params = { start: '2015-01-01T00:00:00Z', limit: '1', sort: 'asc', feed: 'sip' };
    const first = async () => (await this.barsPage(ticker, '1Day', params, background))[0]?.t ?? 0;
    return this.listingCache.get(ticker, ACTIONS_TTL, first).catch(() => 0);
  }

  private async listings(tickers: string[]) {
    const out = new Map<string, number>();
    const query = new URLSearchParams({
      symbols: tickers.join(','),
      timeframe: '1Month',
      start: '2015-01-01T00:00:00Z',
      limit: '10000',
      sort: 'asc',
      feed: 'sip',
    });
    for (let token: string | undefined = ''; token !== undefined; ) {
      if (token) {
        query.set('page_token', token);
      }
      const body: { bars?: Record<string, RawBar[]>; next_page_token?: string | null } = await this.get(`${this.config.dataUrl}/v2/stocks/bars?${query}`, true);
      for (const [ticker, bars] of Object.entries(body.bars ?? {})) {
        if (bars[0] && !out.has(ticker)) {
          out.set(ticker, Date.parse(bars[0].t));
        }
      }
      token = body.next_page_token ?? undefined;
    }
    return out;
  }

  private async loadActions(tickers: string[]) {
    type Dividend = { symbol: string; ex_date: string; rate: number; payable_date?: string; special?: boolean };
    type Split = { symbol: string; ex_date: string; old_rate: number; new_rate: number };
    type Page = {
      corporate_actions?: { cash_dividends?: Dividend[]; forward_splits?: Split[]; reverse_splits?: Split[] };
      next_page_token?: string | null;
    };
    const start = new Date(Date.now() - 10 * 365 * DAY).toISOString().slice(0, 10);
    const listings = this.listings(tickers).catch(() => new Map<string, number>());
    const out = new Map<string, WireActions>(tickers.map((t) => [t, { dividends: [], splits: [] }]));
    let token: string | undefined;
    for (let page = 0; page < ACTION_PAGES; page++) {
      const query = new URLSearchParams({ symbols: tickers.join(','), types: 'cash_dividend,forward_split,reverse_split', start, limit: '1000' });
      if (token) {
        query.set('page_token', token);
      }
      const body = await this.get<Page>(`${this.config.dataUrl}/v1/corporate-actions?${query}`, true);
      const a = body.corporate_actions ?? {};
      for (const d of a.cash_dividends ?? []) {
        out.get(d.symbol)?.dividends.push({ d: d.ex_date, a: d.rate, pay: d.payable_date, ...(d.special ? { special: true } : {}) });
      }
      for (const s of [...(a.forward_splits ?? []), ...(a.reverse_splits ?? [])]) {
        out.get(s.symbol)?.splits.push({ d: s.ex_date, from: s.old_rate, to: s.new_rate });
      }
      token = body.next_page_token ?? undefined;
      if (!token) {
        break;
      }
    }
    const listed = await listings;
    for (const [ticker, actions] of out) {
      const from = new Date(listed.get(ticker) ?? 0).toISOString().slice(0, 10);
      const since = <T extends { d: string }>(list: T[]) => list.filter((x) => x.d >= from).sort((x, y) => x.d.localeCompare(y.d));
      out.set(ticker, { dividends: since(actions.dividends), splits: since(actions.splits) });
    }
    return out;
  }

  screener(): Promise<WireScreener> {
    return this.screenerCache.get('', SCREENER_TTL, () => this.loadScreener());
  }

  private async loadScreener(): Promise<WireScreener> {
    const assets = new Map((await this.assetList()).map((a) => [a.s, a]));
    const usual = await this.usualVolumes.get(async () => [...assets.keys()], (tickers, start) => this.marketDays(tickers, start), Date.now());
    const snapshots = await this.marketSnapshots([...usual.keys()]);
    const { rows, asOf } = buildScreener(usual, snapshots, assets, Date.now());
    return { asOf, delayedMinutes: this.delayedMinutes, rows };
  }

  get delayedMinutes(): number {
    return this.config.feed === 'sip' ? 0 : 15;
  }

  // The real-time IEX feed sees only a few percent of volume, which would make dollar volumes meaningless.
  async marketSnapshots(tickers: string[]): Promise<Record<string, RawSnapshot>> {
    const feed = this.config.feed === 'sip' ? 'sip' : 'delayed_sip';
    const batches = Array.from({ length: Math.ceil(tickers.length / MARKET_BATCH) }, (_, k) => tickers.slice(k * MARKET_BATCH, (k + 1) * MARKET_BATCH));
    const found = await Promise.all(
      batches.map((some) => this.get<Record<string, RawSnapshot>>(`${this.config.dataUrl}/v2/stocks/snapshots?${new URLSearchParams({ symbols: some.join(','), feed })}`)),
    );
    return Object.assign({}, ...found);
  }

  // The last close up to the end of a day, adjusted for the splits since.
  closesOn(tickers: string[], day: string): Promise<Map<string, number>> {
    return this.closesCache.get(`${day}|${newYorkDay(Date.now())}|${tickers.length}`, DAY, async () => {
      const start = new Date(Date.parse(day) - 10 * DAY).toISOString().slice(0, 10);
      const days = await this.marketDays(tickers, start, `${day}T23:59:59Z`);
      return new Map(Object.entries(days).flatMap(([s, bars]) => (bars.length ? [[s, bars[bars.length - 1].c]] : [])));
    });
  }

  private async marketDays(tickers: string[], start: string, end?: string) {
    const out: Record<string, RawBar[]> = {};
    const query = new URLSearchParams({ symbols: tickers.join(','), timeframe: '1Day', adjustment: 'split', feed: 'sip', limit: '10000', start, ...(end ? { end } : {}) });
    for (let token: string | null | undefined = ''; token !== null && token !== undefined; ) {
      if (token) {
        query.set('page_token', token);
      }
      const url = `${this.config.dataUrl}/v2/stocks/bars?${query}`;
      const body: { bars?: Record<string, RawBar[]>; next_page_token?: string | null } = await this.get(url, true);
      for (const [ticker, bars] of Object.entries(body.bars ?? {})) {
        (out[ticker] ??= []).push(...bars);
      }
      token = body.next_page_token;
    }
    return out;
  }

  async search(query: string): Promise<WireAsset[]> {
    const q = query.toUpperCase();
    const assets = await this.assetList();
    const rank = (a: WireAsset) =>
      a.s === q ? 0 : a.s.startsWith(q) ? 1 : a.n.toUpperCase().startsWith(q) ? 2 : a.n.toUpperCase().includes(q) ? 3 : 4;
    return assets
      .map((a) => [rank(a), a] as const)
      .filter(([r]) => r < 4)
      .sort((a, b) => a[0] - b[0] || a[1].s.length - b[1].s.length || a[1].s.localeCompare(b[1].s))
      .slice(0, 50)
      .map(([, a]) => a);
  }

  async listed(tickers: string[]): Promise<WireAsset[]> {
    const wanted = new Set(tickers);
    return (await this.assetList()).filter((a) => wanted.has(a.s));
  }

  calendar(year: number): Promise<WireSession[]> {
    return this.calendars.get(String(year), DAY, async () => {
      const raw = await this.get<RawCalendarDay[]>(`${this.config.tradingUrl}/v2/calendar?start=${year}-01-01&end=${year}-12-31`);
      const days = raw.map(toSession);
      this.calendarDays = [...this.calendarDays.filter((d) => !d.d.startsWith(`${year}-`)), ...days];
      return days;
    });
  }

  warm() {
    void this.assetList().catch(() => {});
    void this.calendar(new Date().getUTCFullYear()).catch(() => {});
  }

  extendedPart(t: number | undefined) {
    return t === undefined ? undefined : extendedOf(this.calendarDays, t);
  }

  assetList() {
    return this.assets.get('', ASSET_TTL, async () => {
      const raw = await this.get<RawAsset[]>(`${this.config.tradingUrl}/v2/assets?status=active&asset_class=us_equity`);
      return raw.filter((a) => a.tradable && SEARCHABLE_EXCHANGES.has(a.exchange)).map((a) => ({ s: a.symbol, n: a.name, x: a.exchange }));
    });
  }
}
