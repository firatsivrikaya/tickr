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
import { newYorkDay } from '../src/data/sessions.ts';
import type { StockConfig } from './config.ts';
import { HttpError } from './http.ts';

const MINUTE = 60_000;
const SNAPSHOT_BATCH = 200;
// Alpaca cuts bar responses into pages that each span a fixed stretch of time, so coarse intraday timeframes
// arrive a couple of weeks per page. A few pages per request keeps loads fast and within the free plan's rate
// limit; the chart asks for older pages as you scroll.
const MAX_BAR_PAGES = 4;
const ASSET_TTL = 12 * 60 * MINUTE;
const DAY = 24 * 60 * MINUTE;
// Timeframes whose pages cover only a couple of weeks each. They are requested as date windows in parallel, each
// small enough for one page, so a chart costs one round trip instead of several in a row.
const WINDOWED: Record<string, number> = { '15Min': 15 * MINUTE, '30Min': 30 * MINUTE, '1Hour': 60 * MINUTE, '4Hour': 240 * MINUTE };
const WINDOW = 14 * DAY;
const MAX_WINDOWS = 16;
// Extended sessions trade 16 hours on five days a week: about 11.4 hours per calendar day.
const TRADING_MS_PER_DAY = (16 * 5 * 60 * MINUTE) / 7;
const BAR_CACHE_SIZE = 300;
// The free plan allows 200 requests a minute. Requests beyond a few at a time queue here, and a rate-limited one
// waits and tries again, so a burst (a cold watchlist, several tabs) slows down instead of failing.
const MAX_IN_FLIGHT = 6;
const RATE_LIMIT_RETRIES = 3;
// Background prefetches start only while fewer Alpaca calls than this went out in the last minute, leaving the rest
// of the plan's 200 for charts people are opening.
const BACKGROUND_BUDGET = 100;
const SEARCHABLE_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'ARCA', 'AMEX', 'BATS']);
// Every browser tab shares one screener refresh: 3 list calls plus a snapshot call per 200 symbols.
const SCREENER_TTL = 30_000;
const ACTIONS_TTL = 24 * 60 * MINUTE;
// Stories arrive a few an hour per symbol, so every tab watching one shares a fetch for a couple of minutes.
const NEWS_TTL = 2 * MINUTE;
// The delayed feeds are 15 minutes behind, so asking every few seconds as for live prices would only spend budget.
const DELAYED_TTL = 10_000;
// Calendar time per bar of the intervals fetched in batches, with room for weekends and holidays.
const BATCHED: Record<string, number> = { '1d': 1.5 * DAY, '1w': 7.2 * DAY, '1M': 31 * DAY };
// Bars asked for per batched request, a few 10,000-bar pages; MAX_BATCH_PAGES only guards against a runaway.
const BATCH_BARS = 30_000;
const MAX_BATCH_PAGES = 10;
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

// Whether any US session (pre-market through after-hours) is trading at `t`. The delayed full-market feed lags
// 15 minutes, so the window stays open that much past the close for it to catch up.
function newYorkClock(t: number) {
  const p = Object.fromEntries(NEW_YORK.formatToParts(t).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}

export function inSession(days: WireSession[], t: number) {
  const { date, minute } = newYorkClock(t);
  const day = days.find((d) => d.d === date);
  return !!day && minutes(day.pre) <= minute && minute < minutes(day.post) + 15;
}

// Which part of a trading day a trade at `t` belongs to, so extended-hours prices can be labelled.
export function sessionPart(days: WireSession[], t: number): 'pre' | 'regular' | 'post' | null {
  const { date, minute } = newYorkClock(t);
  const day = days.find((d) => d.d === date);
  if (!day || minute < minutes(day.pre) || minute >= minutes(day.post)) {
    return null;
  }
  return minute < minutes(day.o) ? 'pre' : minute < minutes(day.c) ? 'regular' : 'post';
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

export function mergeRecent(history: WireBar[], recent: WireBar[]): WireBar[] {
  const out = history.slice();
  const last = out[out.length - 1];
  for (const bar of recent) {
    if (last && bar.t < last.t) {
      continue;
    }
    if (last && bar.t === last.t) {
      out[out.length - 1] = { ...last, h: Math.max(last.h, bar.h), l: Math.min(last.l, bar.l), c: bar.c };
    } else {
      out.push(bar);
    }
  }
  return out;
}

// Change is measured for the session of the latest trade, as traders expect: over a weekend Friday's move stays
// on screen, and only a trade on a new day (pre-market included) starts measuring from the last close.
// The delayed full-market trade, when it is newer than the live IEX one.
export function mergeDelayed(live: RawSnapshot, delayed: RawSnapshot | undefined) {
  const trade = delayed?.latestTrade;
  if (!trade) {
    return null;
  }
  const t = Date.parse(trade.t);
  const liveT = live.latestTrade ? Date.parse(live.latestTrade.t) : -Infinity;
  return t > liveT ? { p: trade.p, t } : null;
}

export function previousClose(snapshot: RawSnapshot, now: number) {
  const daily = snapshot.dailyBar;
  if (!daily) {
    return snapshot.prevDailyBar?.c ?? NaN;
  }
  const lastTrade = snapshot.latestTrade ? Date.parse(snapshot.latestTrade.t) : now;
  const sameSession = newYorkDay(Date.parse(daily.t)) === newYorkDay(lastTrade);
  return sameSession ? (snapshot.prevDailyBar?.c ?? daily.o) : daily.c;
}

export interface ScreenerLists {
  active: string[];
  gainers: string[];
  losers: string[];
}

// Joins Alpaca's screener lists with snapshots. Symbols outside the tradable asset list (and so not chartable here)
// are dropped. Dollar volume uses the day's volume-weighted price when Alpaca provides it.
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
      pc: previousClose(snap, now),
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
  private assets: { at: number; list: WireAsset[] } | null = null;
  private assetsRequest: Promise<WireAsset[]> | null = null;
  private readonly calendars = new Map<number, { at: number; days: Promise<WireSession[]> }>();
  private calendarDays: WireSession[] = [];
  private readonly barCache = new Map<string, { until: number; bars: Promise<WireBar[]> }>();
  private screenerCache: { at: number; data: Promise<WireScreener> } | null = null;
  private readonly newsCache = new Map<string, { at: number; data: Promise<WireNews[]> }>();
  private readonly actionsCache = new Map<string, { at: number; data: Promise<WireActions> }>();
  private readonly listingCache = new Map<string, { at: number; data: Promise<number> }>();
  private readonly delayedCache = new Map<string, { at: number; data: Promise<Record<string, RawSnapshot> | null> }>();
  private inFlight = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly waitingBackground: (() => void)[] = [];
  private readonly calls: number[] = [];
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(config: StockConfig, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))) {
    this.config = config;
    this.sleep = sleep;
  }

  private async get<T>(url: string, background = false): Promise<T> {
    if (this.inFlight >= MAX_IN_FLIGHT) {
      await new Promise<void>((r) => (background ? this.waitingBackground : this.waiting).push(r));
    }
    this.inFlight++;
    try {
      return await this.request<T>(url);
    } finally {
      this.inFlight--;
      (this.waiting.shift() ?? this.waitingBackground.shift())?.();
    }
  }

  private callsLastMinute(now = Date.now()) {
    while (this.calls.length && this.calls[0] <= now - MINUTE) {
      this.calls.shift();
    }
    return this.calls.length;
  }

  private async request<T>(url: string): Promise<T> {
    let res: Response;
    for (let attempt = 0; ; attempt++) {
      this.calls.push(Date.now());
      res = await fetch(url, {
        headers: { 'APCA-API-KEY-ID': this.config.keyId, 'APCA-API-SECRET-KEY': this.config.secret },
      });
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

  private async barsPage(ticker: string, timeframe: string, params: Record<string, string>, background = false) {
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
      );
      out.push(...(body.bars?.[ticker] ?? []).map(toWire));
      token = body.next_page_token ?? undefined;
      if (!token) {
        break;
      }
    }
    return out.slice(0, limit);
  }

  // Settled history never changes, so it is kept for an hour; the latest page only briefly, so switching back to a
  // chart is instant while live bars stay fresh.
  bars(ticker: string, interval: string, end: number | undefined, limit: number, background = false): Promise<WireBar[]> {
    const now = Date.now();
    const key = `${ticker}|${interval}|${end ?? ''}|${limit}`;
    const cached = this.barCache.get(key);
    if (cached && cached.until > now) {
      return cached.bars;
    }
    const bars = this.loadBars(ticker, interval, end, limit, now, background);
    const settled = end !== undefined && end < now - 60 * MINUTE;
    this.barCache.delete(key);
    this.barCache.set(key, { until: now + (settled ? 60 * MINUTE : 10_000), bars });
    bars.catch(() => this.barCache.get(key)?.bars === bars && this.barCache.delete(key));
    while (this.barCache.size > BAR_CACHE_SIZE) {
      this.barCache.delete(this.barCache.keys().next().value!);
    }
    return bars;
  }

  // A prefetch nobody is waiting for: served from cache, or loaded while Alpaca has spare budget and no chart is
  // queued; otherwise declined (null) so it never delays a chart someone is opening.
  backgroundBars(ticker: string, interval: string, end: number | undefined, limit: number): Promise<WireBar[]> | null {
    const cached = this.barCache.get(`${ticker}|${interval}|${end ?? ''}|${limit}`);
    if (cached && cached.until > Date.now()) {
      return cached.bars;
    }
    if (this.waiting.length > 0 || this.callsLastMinute() >= BACKGROUND_BUDGET) {
      return null;
    }
    return this.bars(ticker, interval, end, limit, true);
  }

  // Daily and longer bars for many stocks in one request: Alpaca fills each 10,000-bar page across all the symbols,
  // so a screener checking 50 stocks costs two calls instead of a hundred. Intraday pages span a fixed stretch of
  // time instead, so batching them would cost more calls than it saves.
  backgroundBarsMany(tickers: string[], interval: string, limit: number): Promise<Record<string, WireBar[]>> | null {
    if (!BATCHED[interval]) {
      throw new HttpError(400, `Unsupported interval ${interval}`);
    }
    if (this.waiting.length > 0 || this.callsLastMinute() >= BACKGROUND_BUDGET) {
      return null;
    }
    return this.loadBarsMany(tickers, interval, limit);
  }

  private async loadBarsMany(tickers: string[], interval: string, limit: number) {
    const timeframe = TIMEFRAMES[interval];
    const now = Date.now();
    const delayed = this.config.feed === 'iex';
    const historyEnd = delayed ? now - 16 * MINUTE : now;
    const start = historyEnd - Math.ceil(limit * BATCHED[interval] + 10 * DAY);
    const out: Record<string, WireBar[]> = {};
    const size = Math.max(1, Math.floor(BATCH_BARS / limit));
    for (let i = 0; i < tickers.length; i += size) {
      const group = tickers.slice(i, i + size);
      const [history, recent] = await Promise.all([
        this.barsAcross(group, timeframe, { start: iso(start), end: iso(historyEnd), feed: 'sip' }),
        delayed ? this.barsAcross(group, timeframe, { start: iso(historyEnd - DAY), feed: 'iex' }) : null,
      ]);
      for (const t of group) {
        const bars = recent?.[t] ? mergeRecent(history[t] ?? [], recent[t]) : (history[t] ?? []);
        out[t] = bars.slice(-limit);
      }
    }
    return out;
  }

  private async barsAcross(tickers: string[], timeframe: string, params: Record<string, string>) {
    const out: Record<string, WireBar[]> = {};
    let token: string | undefined;
    for (let page = 0; page < MAX_BATCH_PAGES; page++) {
      const query = new URLSearchParams({ symbols: tickers.join(','), timeframe, adjustment: 'split', limit: '10000', sort: 'asc', ...params });
      if (token) {
        query.set('page_token', token);
      }
      const body = await this.get<{ bars: Record<string, RawBar[]> | null; next_page_token?: string | null }>(
        `${this.config.dataUrl}/v2/stocks/bars?${query}`,
        true,
      );
      for (const [s, bars] of Object.entries(body.bars ?? {})) {
        (out[s] ??= []).push(...bars.map(toWire));
      }
      token = body.next_page_token ?? undefined;
      if (!token) {
        break;
      }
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
  ) {
    const timeframe = TIMEFRAMES[interval];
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
          )
        : null;
    const history = WINDOWED[timeframe]
      ? this.windowedHistory(ticker, timeframe, historyEnd, limit, background)
      : this.barsPage(
          ticker,
          timeframe,
          { start: '2015-01-01T00:00:00Z', end: iso(historyEnd), limit: String(Math.min(10_000, limit)), sort: 'desc', feed: 'sip' },
          background,
        ).then((page) => page.reverse());
    // All are awaited together: a failure in one must not leave another's failure unhandled, which ends Node.
    const [older, latest, listed] = await Promise.all([history, recent, this.listing(ticker, background)]);
    const bars = latest ? mergeRecent(older, latest) : older;
    return listed ? bars.filter((b) => b.t >= listed) : bars;
  }

  private async windowedHistory(ticker: string, timeframe: string, end: number, limit: number, background: boolean) {
    const perWindow = (WINDOW / DAY) * (TRADING_MS_PER_DAY / WINDOWED[timeframe]);
    const count = Math.max(1, Math.min(MAX_WINDOWS, Math.ceil(limit / perWindow)));
    const windows = await Promise.all(
      Array.from({ length: count }, (_, k) =>
        this.barsPage(
          ticker,
          timeframe,
          { start: iso(end - (k + 1) * WINDOW), end: iso(end - k * WINDOW), limit: '10000', sort: 'asc', feed: 'sip' },
          background,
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
    if (this.config.feed === 'sip') {
      return 'sip';
    }
    const trading = await this.calendar(new Date(now).getUTCFullYear())
      .then((days) => inSession(days, now))
      .catch(() => true);
    return trading ? 'iex' : 'delayed_sip';
  }

  async quotes(tickers: string[]): Promise<WireQuote[]> {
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
        this.snapshots(symbols, feed),
        extended ? this.delayedSnapshots(symbols, 'delayed_sip') : null,
        overnight ? this.delayedSnapshots(symbols, 'overnight') : null,
      ]);
      for (const [s, snap] of Object.entries(snapshots)) {
        const late = mergeDelayed(snap, delayed?.[s]);
        const nightTrade = !late ? mergeDelayed(snap, night?.[s]) : null;
        const p = late?.p ?? nightTrade?.p ?? snap.latestTrade?.p ?? snap.dailyBar?.c;
        const t = late?.t ?? nightTrade?.t ?? (snap.latestTrade ? Date.parse(snap.latestTrade.t) : undefined);
        if (p === undefined) {
          continue;
        }
        const rc = late ? (delayed?.[s]?.dailyBar?.c ?? snap.dailyBar?.c) : snap.dailyBar?.c;
        const x = nightTrade && sessionPart(this.calendarDays, nightTrade.t) === null ? 'overnight' : this.extendedPart(t);
        out.push({ s, p, pc: previousClose(snap, now), rc, t, x, ...(late || nightTrade ? { dl: 1 as const } : {}) });
      }
    }
    return out;
  }

  private snapshots(symbols: string, feed: string) {
    return this.get<Record<string, RawSnapshot>>(`${this.config.dataUrl}/v2/stocks/snapshots?${new URLSearchParams({ symbols, feed })}`);
  }

  private delayedSnapshots(symbols: string, feed: string) {
    const key = `${feed}|${symbols}`;
    const cached = this.delayedCache.get(key);
    if (cached && Date.now() - cached.at < DELAYED_TTL) {
      return cached.data;
    }
    const data = this.snapshots(symbols, feed).catch(() => null);
    this.delayedCache.set(key, { at: Date.now(), data });
    for (const [k, v] of this.delayedCache) {
      if (Date.now() - v.at >= DELAYED_TTL) {
        this.delayedCache.delete(k);
      }
    }
    return data;
  }

  // The latest stories about a stock or a crypto pair (BTCUSD), newest first.
  news(symbol: string): Promise<WireNews[]> {
    const cached = this.newsCache.get(symbol);
    if (cached && Date.now() - cached.at < NEWS_TTL) {
      return cached.data;
    }
    type Raw = { id: number; created_at: string; headline?: string; summary?: string; source?: string; url?: string; symbols?: string[] };
    const query = new URLSearchParams({ symbols: symbol, limit: '40', sort: 'desc' });
    const data = this.get<{ news?: Raw[] }>(`${this.config.dataUrl}/v1beta1/news?${query}`).then((body) =>
      (body.news ?? []).flatMap((n): WireNews[] =>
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
      ),
    );
    this.newsCache.set(symbol, { at: Date.now(), data });
    data.catch(() => this.newsCache.get(symbol)?.data === data && this.newsCache.delete(symbol));
    while (this.newsCache.size > BAR_CACHE_SIZE) {
      this.newsCache.delete(this.newsCache.keys().next().value!);
    }
    return data;
  }

  // Ten years of dividends and splits, kept for a day: they're announced well ahead and seldom change.
  actions(ticker: string): Promise<WireActions> {
    const cached = this.actionsCache.get(ticker);
    if (cached && Date.now() - cached.at < ACTIONS_TTL) {
      return cached.data;
    }
    const data = this.loadActions(ticker);
    this.actionsCache.set(ticker, { at: Date.now(), data });
    data.catch(() => this.actionsCache.get(ticker)?.data === data && this.actionsCache.delete(ticker));
    while (this.actionsCache.size > BAR_CACHE_SIZE) {
      this.actionsCache.delete(this.actionsCache.keys().next().value!);
    }
    return data;
  }

  // When the company now trading under the ticker listed (0 if unknown). Intraday bars and corporate actions go by
  // ticker, so a reused one (SPCX was a SPAC ETF until SpaceX listed) brings the earlier security's history with it;
  // daily bars follow the listing, so whatever precedes the first of them isn't this company's.
  private listing(ticker: string, background: boolean): Promise<number> {
    const cached = this.listingCache.get(ticker);
    if (cached && Date.now() - cached.at < ACTIONS_TTL) {
      return cached.data;
    }
    const data = this.barsPage(ticker, '1Day', { start: '2015-01-01T00:00:00Z', limit: '1', sort: 'asc', feed: 'sip' }, background).then(
      ([first]) => first?.t ?? 0,
      () => {
        this.listingCache.delete(ticker);
        return 0;
      },
    );
    this.listingCache.set(ticker, { at: Date.now(), data });
    while (this.listingCache.size > BAR_CACHE_SIZE) {
      this.listingCache.delete(this.listingCache.keys().next().value!);
    }
    return data;
  }

  private async loadActions(ticker: string): Promise<WireActions> {
    type Dividend = { ex_date: string; rate: number; payable_date?: string; special?: boolean };
    type Split = { ex_date: string; old_rate: number; new_rate: number };
    type Page = {
      corporate_actions?: { cash_dividends?: Dividend[]; forward_splits?: Split[]; reverse_splits?: Split[] };
      next_page_token?: string | null;
    };
    const start = new Date(Date.now() - 10 * 365 * DAY).toISOString().slice(0, 10);
    const listing = this.listing(ticker, true);
    const out: WireActions = { dividends: [], splits: [] };
    let token: string | undefined;
    for (let page = 0; page < 5; page++) {
      const query = new URLSearchParams({ symbols: ticker, types: 'cash_dividend,forward_split,reverse_split', start, limit: '1000' });
      if (token) {
        query.set('page_token', token);
      }
      const body = await this.get<Page>(`${this.config.dataUrl}/v1/corporate-actions?${query}`, true);
      const a = body.corporate_actions ?? {};
      for (const d of a.cash_dividends ?? []) {
        out.dividends.push({ d: d.ex_date, a: d.rate, pay: d.payable_date, ...(d.special ? { special: true } : {}) });
      }
      for (const s of [...(a.forward_splits ?? []), ...(a.reverse_splits ?? [])]) {
        out.splits.push({ d: s.ex_date, from: s.old_rate, to: s.new_rate });
      }
      token = body.next_page_token ?? undefined;
      if (!token) {
        break;
      }
    }
    const listed = new Date(await listing).toISOString().slice(0, 10);
    const since = <T extends { d: string }>(list: T[]) => list.filter((x) => x.d >= listed).sort((x, y) => x.d.localeCompare(y.d));
    return { dividends: since(out.dividends), splits: since(out.splits) };
  }

  screener(): Promise<WireScreener> {
    const cached = this.screenerCache;
    if (cached && Date.now() - cached.at < SCREENER_TTL) {
      return cached.data;
    }
    const data = this.loadScreener();
    this.screenerCache = { at: Date.now(), data };
    data.catch(() => {
      if (this.screenerCache?.data === data) {
        this.screenerCache = null;
      }
    });
    return data;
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
    const cached = this.calendars.get(year);
    if (cached && Date.now() - cached.at < 24 * 60 * MINUTE) {
      return cached.days;
    }
    const days = this.get<RawCalendarDay[]>(`${this.config.tradingUrl}/v2/calendar?start=${year}-01-01&end=${year}-12-31`).then(
      (raw) => raw.map(toSession),
    );
    void days.then((list) => (this.calendarDays = [...this.calendarDays.filter((d) => !d.d.startsWith(`${year}-`)), ...list]));
    days.catch(() => this.calendars.delete(year));
    this.calendars.set(year, { at: Date.now(), days });
    return days;
  }

  // Loads the asset list ahead of the first search, which would otherwise wait over a second for it.
  warm() {
    void this.assetList().catch(() => {});
    void this.calendar(new Date().getUTCFullYear()).catch(() => {});
  }

  // Pre-market or after-hours for a trade at `t`, from the calendar loaded so far.
  extendedPart(t: number | undefined): 'pre' | 'post' | undefined {
    if (t === undefined) {
      return undefined;
    }
    const part = sessionPart(this.calendarDays, t);
    return part === 'pre' || part === 'post' ? part : undefined;
  }

  private async assetList() {
    if (this.assets && Date.now() - this.assets.at < ASSET_TTL) {
      return this.assets.list;
    }
    this.assetsRequest ??= this.get<RawAsset[]>(`${this.config.tradingUrl}/v2/assets?status=active&asset_class=us_equity`)
      .then((raw) => {
        const list = raw
          .filter((a) => a.tradable && SEARCHABLE_EXCHANGES.has(a.exchange))
          .map((a) => ({ s: a.symbol, n: a.name, x: a.exchange }));
        this.assets = { at: Date.now(), list };
        return list;
      })
      .finally(() => {
        this.assetsRequest = null;
      });
    return this.assetsRequest;
  }
}
