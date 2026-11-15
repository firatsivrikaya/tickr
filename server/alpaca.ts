import { Interest } from '../shared/interest.ts';
import {
  TIMEFRAMES,
  type ScreenerList,
  type WireAsset,
  type WireBar,
  type WireActions,
  type WireNews,
  type WireQuote,
  type WireScreener,
  type WireScreenerRow,
  type WireSession,
} from '../shared/stocks.ts';
import { newYorkDay, newYorkOffset, newYorkTime } from '../src/data/sessions.ts';
import type { StockConfig } from './config.ts';
import { PromiseCache } from './cache.ts';
import { HttpError } from './http.ts';

const MINUTE = 60_000;
const USAGE_WINDOW = 10 * MINUTE;
const SNAPSHOT_BATCH = 200;
// Alpaca pages bars by a fixed stretch of time, not by count. A few pages per request keeps loads fast and within
// the free plan's rate limit; the chart asks for older pages as you scroll.
const MAX_BAR_PAGES = 4;
const ASSET_TTL = 12 * 60 * MINUTE;
const DAY = 24 * 60 * MINUTE;
// Timeframes whose pages cover only a couple of weeks each. They are requested as date windows in parallel, each
// small enough for one page, so a chart costs one round trip instead of several in a row.
const WINDOWED: Record<string, number> = { '15Min': 15 * MINUTE, '30Min': 30 * MINUTE, '1Hour': 60 * MINUTE };
const WINDOW = 14 * DAY;
const MAX_WINDOWS = 16;
// Extended hours run 4 am to 8 pm, five days a week.
const TRADING_MS_PER_DAY = (16 * 5 * 60 * MINUTE) / 7;
const windowsFor = (timeframe: string, limit: number) =>
  Math.max(1, Math.min(MAX_WINDOWS, Math.ceil(limit / ((WINDOW / DAY) * (TRADING_MS_PER_DAY / WINDOWED[timeframe])))));
const BAR_CACHE_SIZE = 300;
// The free plan allows 200 requests a minute. Requests beyond a few at a time queue here, and a rate-limited one
// waits and tries again, so a burst (a cold watchlist, several tabs) slows down instead of failing.
const MAX_IN_FLIGHT = 6;
const RATE_LIMIT_RETRIES = 3;
// Background prefetches start only while fewer Alpaca calls than this went out in the last minute, leaving 60 of the
// plan's 200 for charts people are opening. Price polling stays under 80 (see hub.ts), so prefetches always get some.
const BACKGROUND_BUDGET = 140;
const SEARCHABLE_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'ARCA', 'AMEX', 'BATS']);
// Every browser tab shares one screener refresh: 3 list calls plus a snapshot call per 200 symbols.
const SCREENER_TTL = 30_000;
const ACTIONS_TTL = 24 * 60 * MINUTE;
// Stories arrive a few an hour per symbol, so every tab watching one shares a fetch for a couple of minutes.
const NEWS_TTL = 2 * MINUTE;
// The delayed feeds are 15 minutes behind, so asking every few seconds as for live prices would only spend budget.
const DELAYED_TTL = 10_000;
const LAST_BARS_TTL = 10 * 60_000;
const DELAY_MS = 15 * 60_000;
const SESSION_BARS = new Set(['1Min', '5Min', '15Min', '30Min', '1Hour']);
// Blue Ocean, where stocks trade from 8 pm to 4 am New York time. The free plan serves its bars.
const OVERNIGHT_FEED = 'boats';
// Calendar time per bar of the intervals fetched in batches, and room for weekends and holidays. Intraday ones are
// batched for the short recent stretches the portfolio charts: a day of 5-minute or a week of hourly bars for every
// holding fits one 10,000-bar page, where asking per stock costs a history and a live page each.
const INTRADAY_PER_BAR = DAY / TRADING_MS_PER_DAY;
// Alpaca pages intraday bars by a stretch of time for each stock in turn, about a page per stock, and a page waits for
// the one before it: 37 stocks of hourly bars in one chain took 10.4-11.3 s, in chains of 4 stocks side by side 1.6-1.7 s.
const INTRADAY_GROUP = 4;
const BATCHED: Record<string, { perBar: number; pad: number; group?: number }> = {
  '5m': { perBar: 5 * MINUTE * INTRADAY_PER_BAR, pad: 4 * DAY, group: INTRADAY_GROUP },
  '1h': { perBar: 60 * MINUTE * INTRADAY_PER_BAR, pad: 4 * DAY, group: INTRADAY_GROUP },
  '1d': { perBar: 1.5 * DAY, pad: 10 * DAY },
  '1w': { perBar: 7.2 * DAY, pad: 10 * DAY },
  '1M': { perBar: 31 * DAY, pad: 10 * DAY },
};
// Bars asked for per batched request. Daily ones fill a few 10,000-bar pages; the page cap only guards against a
// runaway.
const BATCH_BARS = 10_000;
const maxBatchPages = (stocks: number) => 2 * stocks + 5;
// Every tab, and each refresh, asks for the same batch; they share one answer for this long.
const BATCH_TTL = 30_000;
export const MAX_BATCH_SYMBOLS = 100;

interface RawBar {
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

// The overnight session leads into a trading day: the evening before it, then its early morning. A trade stamped any
// other time, such as Friday night, is another late report.
export function overnightOpen(days: WireSession[], t: number) {
  const { date, minute } = newYorkClock(t);
  const leadsInto = minute >= OVERNIGHT_OPEN ? newYorkClock(t + 12 * 3_600_000).date : minute < OVERNIGHT_CLOSE ? date : null;
  return leadsInto !== null && (!days.length || days.some((d) => d.d === leadsInto));
}

// Off-exchange trades are reported late, some hours after the market shut and at prices from whenever they were made,
// and a snapshot's latest trade and quote are simply the latest reported. Nothing outside a session is a market price,
// so the last minute bar of the session stands in, or the close. The overnight feed is a session of its own.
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

// A quote is pre-market or after-hours while that session runs. Once it's over the price is simply the last one, up to
// 15 minutes more on the delayed feed, which is still showing it.
export function quotePart(days: WireSession[], t: number | undefined, now: number) {
  return t !== undefined && (extendedOf(days, now) ?? extendedOf(days, now - DELAY_MS)) ? extendedOf(days, t) : undefined;
}

export const newYorkYears = (bars: WireBar[]) => [...new Set(bars.map((b) => new Date(b.t + newYorkOffset(b.t)).getUTCFullYear()))];

// Overnight trades reach the consolidated feed stamped up to a day late, at that night's prices, so its bars are kept
// only within the sessions. Overnight bars come from Blue Ocean's own feed instead.
export function sessionBars(bars: WireBar[], days: WireSession[], overnight = false) {
  if (overnight) {
    return bars.filter((b) => overnightOpen(days, b.t));
  }
  return days.length ? bars.filter((b) => sessionPart(days, b.t) !== null) : bars;
}

// Overnight bars slotted between the day's, from the first day bar on: the overnight feed reaches further back.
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

// News text arrives as HTML fragments; the browser shows it as text, so tags go and entities become characters.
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

// `settled`: history already runs past the regular session, so its close is the official one and IEX's last trade isn't.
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

// Change is measured for the session of the price shown, as traders expect: over a weekend Friday's move stays on
// screen, and only a trade on a new day (pre-market included) starts measuring from the last close. That trade can be
// the delayed feed's, newer than any in the snapshot.
export function previousClose(snapshot: RawSnapshot, traded: number) {
  const daily = snapshot.dailyBar;
  if (!daily) {
    return snapshot.prevDailyBar?.c ?? NaN;
  }
  const sameSession = newYorkDay(Date.parse(daily.t)) === newYorkDay(traded);
  return sameSession ? (snapshot.prevDailyBar?.c ?? daily.o) : daily.c;
}

export interface ScreenerLists {
  active: string[];
  gainers: string[];
  losers: string[];
}

export function buildScreener(
  lists: ScreenerLists,
  snapshots: Record<string, RawSnapshot>,
  assets: Map<string, WireAsset>,
  now: number,
): { rows: WireScreenerRow[]; asOf: number } {
  const tags = new Map<string, ScreenerList[]>();
  for (const name of ['active', 'gainers', 'losers'] as const) {
    for (const s of lists[name]) {
      const list = tags.get(s) ?? [];
      if (!list.includes(name)) {
        list.push(name);
      }
      tags.set(s, list);
    }
  }
  const rows: WireScreenerRow[] = [];
  let asOf = 0;
  for (const [s, listed] of tags) {
    const snap = snapshots[s];
    const asset = assets.get(s);
    const daily = snap?.dailyBar;
    const p = snap?.latestTrade?.p ?? daily?.c;
    if (!asset || !daily || p === undefined) {
      continue;
    }
    const traded = snap.latestTrade ? Date.parse(snap.latestTrade.t) : Date.parse(daily.t);
    if (traded > asOf) {
      asOf = traded;
    }
    rows.push({
      s,
      x: asset.x,
      n: asset.n,
      p,
      pc: previousClose(snap, snap.latestTrade ? traded : now),
      h: daily.h,
      l: daily.l,
      dv: daily.v * (daily.vw ?? daily.c),
      lists: listed,
    });
  }
  return { rows, asOf };
}

export class AlpacaClient {
  private readonly config: StockConfig;
  private readonly assets = new PromiseCache<WireAsset[]>(1);
  private readonly calendars = new PromiseCache<WireSession[]>(BAR_CACHE_SIZE);
  private readonly lastBars = new PromiseCache<Record<string, RawBar[]>>(BAR_CACHE_SIZE);
  private calendarDays: WireSession[] = [];
  private readonly barCache = new PromiseCache<WireBar[]>(BAR_CACHE_SIZE);
  // Who still waits for each bar load on its way, so one every browser has hung up on stops queueing calls.
  private readonly interests = new Map<string, Interest>();
  private readonly widestLatest = new Map<string, number>();
  private readonly screenerCache = new PromiseCache<WireScreener>(1);
  private readonly batchCache = new PromiseCache<Record<string, WireBar[]>>(BAR_CACHE_SIZE);
  private readonly newsCache = new PromiseCache<WireNews[]>(BAR_CACHE_SIZE);
  private readonly actionsCache = new PromiseCache<WireActions>(BAR_CACHE_SIZE);
  private readonly listingCache = new PromiseCache<number>(BAR_CACHE_SIZE);
  private readonly delayedCache = new PromiseCache<Record<string, RawSnapshot> | null>(BAR_CACHE_SIZE);
  private inFlight = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly waitingBackground: (() => void)[] = [];
  private readonly calls: { at: number; what: string; background: boolean; refused: boolean }[] = [];
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(config: StockConfig, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))) {
    this.config = config;
    this.sleep = sleep;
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

  // The calls made to Alpaca in the last minute and the last ten, by endpoint, most used first; `refused` counts the
  // ones Alpaca answered with 429 for going over its per-minute limit.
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
    const what = `${u.pathname}${timeframe ? ` ${timeframe}` : ''}`;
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

  // Bars of an hour or less; a longer one can straddle a session's edge, and its trades can't be told apart here.
  private async inSessions(bars: WireBar[], timeframe: string, overnight = false) {
    if (!SESSION_BARS.has(timeframe) || !bars.length) {
      return bars;
    }
    const days = await Promise.all(newYorkYears(bars).map((y) => this.calendar(y))).then((d) => d.flat(), () => []);
    return sessionBars(bars, days, overnight);
  }

  // Settled history never changes, so it is kept for an hour; the latest page only briefly, so switching back to a
  // chart is instant while live bars stay fresh.
  // `signal` is the asking request's: once it and every other request waiting for the same load have gone, the load
  // makes none of the calls it still has queued. A caller without one keeps the load going.
  bars(
    ticker: string,
    interval: string,
    end: number | undefined,
    limit: number,
    background = false,
    signal?: AbortSignal,
    overnight = true,
  ): Promise<WireBar[]> {
    const now = Date.now();
    const series = this.series(ticker, interval, overnight);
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
    // A load just given up is about to fail; asking again starts a new one rather than joining it.
    if (this.interests.get(key)?.signal.aborted) {
      this.barCache.drop(key);
      this.interests.delete(key);
    }
    const settled = end !== undefined && end < now - 60 * MINUTE;
    const bars = this.barCache.get(key, settled ? 60 * MINUTE : 10_000, () => {
      const interest = new Interest();
      this.interests.set(key, interest);
      return this.loadBars(ticker, interval, end, limit, now, background, overnight, interest.signal).finally(() => {
        if (this.interests.get(key) === interest) {
          this.interests.delete(key);
        }
      });
    });
    this.interests.get(key)?.join(signal);
    return bars;
  }

  // The newest bars, cut from a longer answer still fresh: a chart's 1h and 4h both build on 30m bars, and asking
  // for them separately would cost every window again.
  private latestWithin(series: string, limit: number) {
    const widest = this.widestLatest.get(series);
    if (widest === undefined || widest < limit) {
      return undefined;
    }
    return this.barCache.peek(`${series}||${widest}`)?.then((bars) => bars.slice(-limit));
  }

  // Bars without the overnight session are a series of their own; daily and longer bars never hold it, so share one.
  private series(ticker: string, interval: string, overnight: boolean) {
    const timeframe = Object.hasOwn(TIMEFRAMES, interval) ? TIMEFRAMES[interval] : undefined;
    return overnight || !timeframe || !SESSION_BARS.has(timeframe) ? `${ticker}|${interval}` : `${ticker}|${interval}|day`;
  }

  // A prefetch nobody is waiting for: served from cache, or loaded while Alpaca has spare budget and no chart is
  // queued; otherwise declined (null) so it never delays a chart someone is opening.
  backgroundBars(
    ticker: string,
    interval: string,
    end: number | undefined,
    limit: number,
    signal?: AbortSignal,
    overnight = true,
  ): Promise<WireBar[]> | null {
    const series = this.series(ticker, interval, overnight);
    const cached = (end === undefined ? this.latestWithin(series, limit) : undefined) ?? this.barCache.peek(`${series}|${end ?? ''}|${limit}`);
    if (cached) {
      return cached;
    }
    if (this.waiting.length > 0 || this.callsLastMinute() >= BACKGROUND_BUDGET) {
      return null;
    }
    return this.bars(ticker, interval, end, limit, true, signal, overnight);
  }

  // Bars for many stocks in one request: Alpaca fills each 10,000-bar page across all the symbols, so a screener
  // checking 50 stocks costs two calls instead of a hundred.
  backgroundBarsMany(tickers: string[], interval: string, limit: number): Promise<Record<string, WireBar[]>> | null {
    if (!Object.hasOwn(BATCHED, interval)) {
      throw new HttpError(400, `Unsupported interval ${interval}`);
    }
    if (this.waiting.length > 0 || this.callsLastMinute() >= BACKGROUND_BUDGET) {
      return null;
    }
    return this.loadBarsMany(tickers, interval, limit, true);
  }

  barsMany(tickers: string[], interval: string, limit: number): Promise<Record<string, WireBar[]>> {
    if (!Object.hasOwn(BATCHED, interval)) {
      throw new HttpError(400, `Unsupported interval ${interval}`);
    }
    return this.loadBarsMany(tickers, interval, limit, false);
  }

  private loadBarsMany(tickers: string[], interval: string, limit: number, background: boolean) {
    return this.batchCache.get(`${interval}|${limit}|${tickers.join(',')}`, BATCH_TTL, () =>
      this.fetchBarsMany(tickers, interval, limit, background),
    );
  }

  private async fetchBarsMany(tickers: string[], interval: string, limit: number, background: boolean) {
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
      Promise.all(groups.map((g) => this.barsAcross(g, timeframe, { start: iso(start), end: iso(historyEnd), feed }, background))).then(
        (parts) => Object.assign({}, ...parts) as Record<string, WireBar[]>,
      );
    const [history, night, recent] = await Promise.all([
      across('sip'),
      SESSION_BARS.has(timeframe) ? across(OVERNIGHT_FEED) : null,
      delayed ? this.barsAcross(tickers, timeframe, { start: iso(historyEnd - DAY), feed: 'iex' }, background) : null,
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
            { start: iso(historyEnd - (WINDOWED[timeframe] ?? DAY)), limit: '10000', sort: 'asc', feed: 'iex' },
            background,
            signal,
          )
        : null;
    const night = !overnight || !SESSION_BARS.has(timeframe)
      ? null
      : WINDOWED[timeframe]
        ? this.barsPage(
            ticker,
            timeframe,
            { start: iso(historyEnd - windowsFor(timeframe, limit) * WINDOW), end: iso(historyEnd), limit: '10000', sort: 'asc', feed: OVERNIGHT_FEED },
            background,
            signal,
          )
        : this.barsPage(
            ticker,
            timeframe,
            { start: '2015-01-01T00:00:00Z', end: iso(historyEnd), limit: String(Math.min(10_000, limit)), sort: 'desc', feed: OVERNIGHT_FEED },
            background,
            signal,
          ).then((page) => page.reverse());
    const history = WINDOWED[timeframe]
      ? this.windowedHistory(ticker, timeframe, historyEnd, limit, background, signal)
      : this.barsPage(
          ticker,
          timeframe,
          { start: '2015-01-01T00:00:00Z', end: iso(historyEnd), limit: String(Math.min(10_000, limit)), sort: 'desc', feed: 'sip' },
          background,
          signal,
        ).then((page) => page.reverse());
    // All are awaited together: a failure in one must not leave another's failure unhandled, which ends Node.
    const [day, nightBars, latest, listed] = await Promise.all([history, night, recent, this.listing(ticker, background)]);
    const older = nightBars ? withOvernight(day, nightBars).slice(-limit) : day;
    const bars = latest ? mergeRecent(older, latest, this.settled(timeframe, historyEnd)) : older;
    return listed ? bars.filter((b) => b.t >= listed) : bars;
  }

  // A day's bar and longer hold the regular session, which full-market history has finished once it's past the close.
  private settled(timeframe: string, historyEnd: number) {
    return !WINDOWED[timeframe] && !timeframe.endsWith('Min') && this.calendarDays.length > 0 && sessionPart(this.calendarDays, historyEnd) !== 'regular';
  }

  private async windowedHistory(
    ticker: string,
    timeframe: string,
    end: number,
    limit: number,
    background: boolean,
    signal?: AbortSignal,
  ) {
    const count = windowsFor(timeframe, limit);
    const windows = await Promise.all(
      Array.from({ length: count }, (_, k) =>
        this.barsPage(
          ticker,
          timeframe,
          { start: iso(end - (k + 1) * WINDOW), end: iso(end - k * WINDOW), limit: '10000', sort: 'asc', feed: 'sip' },
          background,
          signal,
        ),
      ),
    );
    const all = windows.reverse().flat();
    const unique = all.filter((b, i) => i === 0 || b.t > all[i - 1].t);
    return unique.slice(-limit);
  }

  // Outside trading hours the free plan's real-time IEX feed only knows IEX's own last trades, which can differ
  // from the consolidated close everyone else shows, so snapshots switch to the complete (delayed) feed then.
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
    // Before the open and after the close almost no single stock trades on IEX (big ETFs do), so its last trade is
    // the 4 pm close while the stock trades on elsewhere. The full market, 15 minutes late, fills that in.
    const extended = feed === 'iex' && this.extendedPart(now) !== undefined;
    // From 8 pm to 4 am stocks trade on Blue Ocean's overnight venue, which the free plan sees 15 minutes late.
    const overnight = feed === 'delayed_sip' && this.config.feed === 'iex';
    for (let i = 0; i < tickers.length; i += SNAPSHOT_BATCH) {
      const symbols = tickers.slice(i, i + SNAPSHOT_BATCH).join(',');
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
        out.push({ s, p, pc: previousClose(snap, t ?? now), rc, t, x, ...(late || nightTrade ? { dl: 1 as const } : {}) });
      }
    }
    return out;
  }

  // The last real minute of the latest finished session, for when the market has shut. Empty if it can't be had yet:
  // the free plan keeps back the latest 15 minutes.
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

  private delayedSnapshots(symbols: string, feed: string, spent: { calls: number }) {
    return this.delayedCache.get(`${feed}|${symbols}`, DELAYED_TTL, () => this.snapshots(symbols, feed, spent).catch(() => null));
  }

  news(symbol: string): Promise<WireNews[]> {
    type Raw = { id: number; created_at: string; headline?: string; summary?: string; source?: string; url?: string; symbols?: string[] };
    const query = new URLSearchParams({ symbols: symbol, limit: '40', sort: 'desc' });
    const load = async () => {
      const body = await this.get<{ news?: Raw[] }>(`${this.config.dataUrl}/v1beta1/news?${query}`);
      return (body.news ?? []).flatMap((n): WireNews[] =>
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
    };
    return this.newsCache.get(symbol, NEWS_TTL, load);
  }

  // Ten years of dividends and splits, kept for a day: they're announced well ahead and seldom change.
  actions(ticker: string): Promise<WireActions> {
    return this.actionsCache.get(ticker, ACTIONS_TTL, async () => (await this.loadActions([ticker])).get(ticker)!);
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

  // When the company now trading under the ticker listed (0 if unknown). Intraday bars and corporate actions go by
  // ticker, so a reused one (SPCX was a SPAC ETF until SpaceX listed) brings the earlier security's history with it;
  // daily bars follow the listing, so whatever precedes the first of them isn't this company's.
  private listing(ticker: string, background: boolean): Promise<number> {
    const params = { start: '2015-01-01T00:00:00Z', limit: '1', sort: 'asc', feed: 'sip' };
    const first = async () => (await this.barsPage(ticker, '1Day', params, background))[0]?.t ?? 0;
    return this.listingCache.get(ticker, ACTIONS_TTL, first).catch(() => 0);
  }

  // The same for many at once, to the month, which multi-symbol bars can answer in one request.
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
    // A ticker's first bars only tidy the answer, so failing to get them mustn't lose it.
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
    const base = `${this.config.dataUrl}/v1beta1/screener/stocks`;
    type Actives = { most_actives: { symbol: string }[] };
    type Movers = { gainers: { symbol: string }[]; losers: { symbol: string }[] };
    const [byVolume, byTrades, movers, assetList] = await Promise.all([
      this.get<Actives>(`${base}/most-actives?by=volume&top=100`),
      this.get<Actives>(`${base}/most-actives?by=trades&top=100`),
      this.get<Movers>(`${base}/movers?top=50`),
      this.assetList(),
    ]);
    const lists: ScreenerLists = {
      active: [...byVolume.most_actives, ...byTrades.most_actives].map((a) => a.symbol),
      gainers: movers.gainers.map((m) => m.symbol),
      losers: movers.losers.map((m) => m.symbol),
    };
    const assets = new Map(assetList.map((a) => [a.s, a]));
    const symbols = [...new Set([...lists.active, ...lists.gainers, ...lists.losers])].filter((s) => assets.has(s));
    // The free plan's consolidated feed is 15 minutes behind, but its volume covers every exchange; the free
    // real-time feed (IEX) sees only a few percent of it, which would make dollar volumes meaningless.
    const feed = this.config.feed === 'sip' ? 'sip' : 'delayed_sip';
    const snapshots: Record<string, RawSnapshot> = {};
    for (let i = 0; i < symbols.length; i += SNAPSHOT_BATCH) {
      const query = new URLSearchParams({ symbols: symbols.slice(i, i + SNAPSHOT_BATCH).join(','), feed });
      Object.assign(snapshots, await this.get<Record<string, RawSnapshot>>(`${this.config.dataUrl}/v2/stocks/snapshots?${query}`));
    }
    const { rows, asOf } = buildScreener(lists, snapshots, assets, Date.now());
    return { asOf, delayedMinutes: feed === 'sip' ? 0 : 15, rows };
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

  // A whole year per request: the calendar only changes when exchanges announce holidays, so a day-old copy is fine.
  calendar(year: number): Promise<WireSession[]> {
    return this.calendars.get(String(year), DAY, async () => {
      const raw = await this.get<RawCalendarDay[]>(`${this.config.tradingUrl}/v2/calendar?start=${year}-01-01&end=${year}-12-31`);
      const days = raw.map(toSession);
      this.calendarDays = [...this.calendarDays.filter((d) => !d.d.startsWith(`${year}-`)), ...days];
      return days;
    });
  }

  // The first search would otherwise wait over a second for the asset list.
  warm() {
    void this.assetList().catch(() => {});
    void this.calendar(new Date().getUTCFullYear()).catch(() => {});
  }

  // Only as good as the calendar loaded so far.
  extendedPart(t: number | undefined) {
    return t === undefined ? undefined : extendedOf(this.calendarDays, t);
  }

  private assetList() {
    return this.assets.get('', ASSET_TTL, async () => {
      const raw = await this.get<RawAsset[]>(`${this.config.tradingUrl}/v2/assets?status=active&asset_class=us_equity`);
      return raw.filter((a) => a.tradable && SEARCHABLE_EXCHANGES.has(a.exchange)).map((a) => ({ s: a.symbol, n: a.name, x: a.exchange }));
    });
  }
}
