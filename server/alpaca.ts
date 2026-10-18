import { TIMEFRAMES, type WireAsset, type WireBar, type WireQuote, type WireSession } from '../shared/stocks.ts';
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

interface RawBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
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

export class AlpacaClient {
  private readonly config: StockConfig;
  private assets: { at: number; list: WireAsset[] } | null = null;
  private assetsRequest: Promise<WireAsset[]> | null = null;
  private readonly calendars = new Map<number, { at: number; days: Promise<WireSession[]> }>();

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

  async quotes(tickers: string[]): Promise<WireQuote[]> {
    const now = Date.now();
    const out: WireQuote[] = [];
    for (let i = 0; i < tickers.length; i += SNAPSHOT_BATCH) {
      const query = new URLSearchParams({ symbols: tickers.slice(i, i + SNAPSHOT_BATCH).join(','), feed: this.config.feed });
      const snapshots = await this.get<Record<string, RawSnapshot>>(`${this.config.dataUrl}/v2/stocks/snapshots?${query}`);
      for (const [s, snap] of Object.entries(snapshots)) {
        const p = snap.latestTrade?.p ?? snap.dailyBar?.c;
        if (p !== undefined) out.push({ s, p, pc: previousClose(snap, now) });
      }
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
