import {
  TIMEFRAMES,
  type ScreenerList,
  type WireAsset,
  type WireBar,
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
const SEARCHABLE_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'ARCA', 'AMEX', 'BATS']);
// Every browser tab shares one screener refresh: 3 list calls plus a snapshot call per 200 symbols.
const SCREENER_TTL = 30_000;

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
export function inSession(days: WireSession[], t: number) {
  const p = Object.fromEntries(NEW_YORK.formatToParts(t).map((x) => [x.type, x.value]));
  const day = days.find((d) => d.d === `${p.year}-${p.month}-${p.day}`);
  const now = Number(p.hour) * 60 + Number(p.minute);
  return !!day && minutes(day.pre) <= now && now < minutes(day.post) + 15;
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

export function mergeRecent(history: WireBar[], recent: WireBar[]): WireBar[] {
  const out = history.slice();
  const last = out[out.length - 1];
  for (const bar of recent) {
    if (last && bar.t < last.t) continue;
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
export function previousClose(snapshot: RawSnapshot, now: number) {
  const daily = snapshot.dailyBar;
  if (!daily) return snapshot.prevDailyBar?.c ?? NaN;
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
      if (!list.includes(name)) list.push(name);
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
    if (!asset || !daily || p === undefined) continue;
    const traded = snap.latestTrade ? Date.parse(snap.latestTrade.t) : Date.parse(daily.t);
    if (traded > asOf) asOf = traded;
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
  private screenerCache: { at: number; data: Promise<WireScreener> } | null = null;

  constructor(config: StockConfig) {
    this.config = config;
  }

  private async get<T>(url: string): Promise<T> {
    const res = await fetch(url, {
      headers: { 'APCA-API-KEY-ID': this.config.keyId, 'APCA-API-SECRET-KEY': this.config.secret },
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { message?: string } | null;
      throw new HttpError(res.status === 401 || res.status === 403 ? res.status : 502, `Alpaca: ${body?.message ?? res.statusText}`);
    }
    return (await res.json()) as T;
  }

  private async barsPage(ticker: string, timeframe: string, params: Record<string, string>) {
    const limit = Number(params.limit);
    const out: WireBar[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_BAR_PAGES && out.length < limit; page++) {
      const query = new URLSearchParams({ symbols: ticker, timeframe, adjustment: 'split', ...params });
      if (token) query.set('page_token', token);
      const body = await this.get<{ bars: Record<string, RawBar[]> | null; next_page_token?: string | null }>(
        `${this.config.dataUrl}/v2/stocks/bars?${query}`,
      );
      out.push(...(body.bars?.[ticker] ?? []).map(toWire));
      token = body.next_page_token ?? undefined;
      if (!token) break;
    }
    return out.slice(0, limit);
  }

  async bars(ticker: string, interval: string, end: number | undefined, limit: number): Promise<WireBar[]> {
    const timeframe = TIMEFRAMES[interval];
    if (!timeframe) throw new HttpError(400, `Unsupported interval ${interval}`);
    const now = Date.now();
    // The free plan serves full-market (SIP) history only up to 15 minutes ago.
    const delayed = this.config.feed === 'iex';
    const historyEnd = delayed ? Math.min(end ?? now, now - 16 * MINUTE) : (end ?? now);
    const history = (
      await this.barsPage(ticker, timeframe, {
        start: '2015-01-01T00:00:00Z',
        end: iso(historyEnd),
        limit: String(Math.min(10_000, limit)),
        sort: 'desc',
        feed: 'sip',
      })
    ).reverse();
    if (!delayed || end !== undefined) return history;

    const from = history.length ? history[history.length - 1].t : now - 24 * 60 * MINUTE;
    const recent = await this.barsPage(ticker, timeframe, { start: iso(from), limit: '10000', sort: 'asc', feed: 'iex' });
    return mergeRecent(history, recent);
  }

  // Outside trading hours the free plan's real-time IEX feed only knows IEX's own last trades, which can differ
  // from the consolidated close everyone else shows, so snapshots switch to the complete (delayed) feed then.
  private async snapshotFeed(now: number) {
    if (this.config.feed === 'sip') return 'sip';
    const trading = await this.calendar(new Date(now).getUTCFullYear())
      .then((days) => inSession(days, now))
      .catch(() => true);
    return trading ? 'iex' : 'delayed_sip';
  }

  async quotes(tickers: string[]): Promise<WireQuote[]> {
    const now = Date.now();
    const out: WireQuote[] = [];
    const feed = await this.snapshotFeed(now);
    for (let i = 0; i < tickers.length; i += SNAPSHOT_BATCH) {
      const query = new URLSearchParams({ symbols: tickers.slice(i, i + SNAPSHOT_BATCH).join(','), feed });
      const snapshots = await this.get<Record<string, RawSnapshot>>(`${this.config.dataUrl}/v2/stocks/snapshots?${query}`);
      for (const [s, snap] of Object.entries(snapshots)) {
        const p = snap.latestTrade?.p ?? snap.dailyBar?.c;
        if (p !== undefined) out.push({ s, p, pc: previousClose(snap, now) });
      }
    }
    return out;
  }

  screener(): Promise<WireScreener> {
    const cached = this.screenerCache;
    if (cached && Date.now() - cached.at < SCREENER_TTL) return cached.data;
    const data = this.loadScreener();
    this.screenerCache = { at: Date.now(), data };
    data.catch(() => {
      if (this.screenerCache?.data === data) this.screenerCache = null;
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
    if (cached && Date.now() - cached.at < 24 * 60 * MINUTE) return cached.days;
    const days = this.get<RawCalendarDay[]>(`${this.config.tradingUrl}/v2/calendar?start=${year}-01-01&end=${year}-12-31`).then(
      (raw) => raw.map(toSession),
    );
    days.catch(() => this.calendars.delete(year));
    this.calendars.set(year, { at: Date.now(), days });
    return days;
  }

  // Loads the asset list ahead of the first search, which would otherwise wait over a second for it.
  warm() {
    void this.assetList().catch(() => {});
  }

  private async assetList() {
    if (this.assets && Date.now() - this.assets.at < ASSET_TTL) return this.assets.list;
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
