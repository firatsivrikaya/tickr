import { join } from 'node:path';
import type { WireBar } from '../shared/stocks.ts';
import { newYorkTime } from '../src/data/sessions.ts';
import { HttpError } from './http.ts';
import { JsonFile } from './jsonFile.ts';

// Cboe's own VIX: the official daily open, high, low and close since 1990, published after each session, a 15-minute
// delayed quote that stands in for the session under way, and that session's minute bars, delayed as much.
const HISTORY_URL = 'https://cdn-api.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv';
const QUOTE_URL = 'https://cdn-api.cboe.com/api/global/delayed_quotes/quotes/_VIX.json';
const INTRADAY_URL = 'https://cdn-api.cboe.com/api/global/delayed_quotes/charts/intraday/_VIX.json';
const HEADERS = { 'User-Agent': 'Mozilla/5.0 tickr' };
const MINUTE = 60_000;
// The delayed quote and minute bars move on every minute; the daily file only once a session.
export const CBOE_TTL = MINUTE;
const HISTORY_TTL = 60 * MINUTE;
// Cboe's minute file holds only the latest session, so it is read this often even with nobody watching.
const KEEP_EVERY = 15 * MINUTE;

interface Quote {
  current_price?: number;
  open?: number;
  high?: number;
  low?: number;
  last_trade_time?: string;
}

// "10/23/2026,18.29,20.31,17.71,19.03", oldest first.
export function parseVixHistory(csv: string): WireBar[] {
  const out: WireBar[] = [];
  for (const line of csv.split(/\r?\n/).slice(1)) {
    const m = /^(\d{2})\/(\d{2})\/(\d{4}),([^,]+),([^,]+),([^,]+),([^,]+)$/.exec(line.trim());
    if (!m) {
      continue;
    }
    const [o, h, l, c] = m.slice(4).map(Number);
    if ([o, h, l, c].every((v) => v > 0)) {
      out.push({ t: Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2])), o, h, l, c, v: 0 });
    }
  }
  return out;
}

interface IntradayRow {
  datetime?: string;
  price?: { open?: number; high?: number; low?: number; close?: number };
}

// Each row is stamped with the New York time its minute ends ("2026-11-05T11:50:00"); before VIX has a value they are
// all zeros.
export function parseIntraday(rows: IntradayRow[]): { day: string; bars: WireBar[] } | null {
  const bars: WireBar[] = [];
  let day = '';
  for (const r of rows) {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(r.datetime ?? '');
    const { open: o, high: h, low: l, close: c } = r.price ?? {};
    if (!m || !(o! > 0 && h! > 0 && l! > 0 && c! > 0)) {
      continue;
    }
    day = m[1];
    bars.push({ t: newYorkTime(m[1], m[2]) - MINUTE, o: o!, h: h!, l: l!, c: c!, v: 0 });
  }
  return bars.length ? { day, bars } : null;
}

interface Minutes {
  days: Record<string, WireBar[]>;
}

export function sessionBar(quote: Quote, after: number): WireBar | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T/.exec(quote.last_trade_time ?? '');
  const { open: o, high: h, low: l, current_price: c } = quote;
  if (!m || ![o, h, l, c].every((v) => typeof v === 'number' && v > 0)) {
    return null;
  }
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return t > after ? { t, o: o!, h: Math.max(h!, c!), l: Math.min(l!, c!), c: c!, v: 0 } : null;
}

export class CboeDaily {
  readonly ttl = CBOE_TTL;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly file: JsonFile<Minutes> | null;
  private readonly saved: Minutes;
  private daily: { at: number; bars: Promise<WireBar[]> } | null = null;
  private fresh: { at: number; done: Promise<void> } | null = null;

  // `dataDir` keeps each session's minute bars, day by day.
  constructor(fetchFn: typeof fetch = (u, i) => fetch(u, i), dataDir?: string, now = () => Date.now()) {
    this.fetchFn = fetchFn;
    this.now = now;
    this.file = dataDir ? new JsonFile<Minutes>(join(dataDir, 'cboe-VIX.json')) : null;
    const read = this.file?.read({ days: {} });
    this.saved = read && typeof read.days === 'object' && read.days ? read : { days: {} };
  }

  // Reads the session's minute bars on a schedule, so a day nobody watched is kept too.
  watch() {
    void this.refresh();
    const timer = setInterval(() => void this.refresh(), KEEP_EVERY);
    timer.unref();
    return () => clearInterval(timer);
  }

  async bars(series: string): Promise<WireBar[]> {
    if (series !== 'VIX') {
      throw new HttpError(404, 'Unknown series');
    }
    const [history, quote] = await Promise.all([this.dailyHistory(), this.quote().catch(() => null)]);
    const last = history[history.length - 1]?.t ?? -Infinity;
    const today = quote && sessionBar(quote, last);
    return today ? [...history, today] : history;
  }

  async minutes(series: string): Promise<WireBar[]> {
    if (series !== 'VIX') {
      throw new HttpError(404, 'Unknown series');
    }
    await this.refresh();
    return Object.keys(this.saved.days)
      .sort()
      .flatMap((day) => this.saved.days[day]);
  }

  private refresh() {
    if (!this.fresh || this.now() - this.fresh.at >= CBOE_TTL) {
      this.fresh = { at: this.now(), done: this.readSession().catch(() => {}) };
    }
    return this.fresh.done;
  }

  // The whole session is in each read, so it replaces what was kept for its day.
  private async readSession() {
    const res = await this.fetchFn(INTRADAY_URL, { headers: HEADERS });
    if (!res.ok) {
      throw new HttpError(502, `Cboe: ${res.status}`);
    }
    const session = parseIntraday(((await res.json()) as { data?: IntradayRow[] }).data ?? []);
    const had = session && this.saved.days[session.day];
    if (!session || (had && had.length === session.bars.length && had.at(-1)?.c === session.bars.at(-1)?.c)) {
      return;
    }
    this.saved.days[session.day] = session.bars;
    void this.file?.write(this.saved);
  }

  private dailyHistory() {
    if (!this.daily || this.now() - this.daily.at >= HISTORY_TTL) {
      const bars = this.history();
      this.daily = { at: this.now(), bars };
      bars.catch(() => {
        if (this.daily?.bars === bars) {
          this.daily = null;
        }
      });
    }
    return this.daily.bars;
  }

  private async history() {
    const res = await this.fetchFn(HISTORY_URL, { headers: HEADERS });
    if (!res.ok) {
      throw new HttpError(502, `Cboe: ${res.status}`);
    }
    const bars = parseVixHistory(await res.text());
    if (bars.length === 0) {
      throw new HttpError(502, 'Cboe returned no data');
    }
    return bars;
  }

  private async quote() {
    const res = await this.fetchFn(QUOTE_URL, { headers: HEADERS });
    if (!res.ok) {
      throw new HttpError(502, `Cboe: ${res.status}`);
    }
    return ((await res.json()) as { data?: Quote }).data ?? null;
  }
}
