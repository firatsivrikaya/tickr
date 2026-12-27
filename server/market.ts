import { join } from 'node:path';
import type { ScreenerList, WireAsset, WireScreenerRow } from '../shared/stocks.ts';
import { newYorkDay } from '../src/data/sessions.ts';
import { previousClose, type RawBar, type RawSnapshot } from './alpaca.ts';
import { JsonFile } from './jsonFile.ts';

const DAY = 86_400_000;
const LIST_SIZE = 100;
const USUAL_DAYS = 20;
const LEAST_DAYS = 5;
const LEAST_TRADED = 1e6;
const LEAST_GAP = 0.5;
const LEAST_VOLUME = 1.5;
// Nasdaq and NYSE delist what stays below a dollar, and those swing by half on nothing.
const LEAST_PRICE = 1;
// Bars and snapshots both answer for this many symbols at once (measured 2026-12-27).
export const MARKET_BATCH = 2000;

// The latest day known of a stock and what came before it: a snapshot can be of that day or of the next.
export interface Usual {
  day: number;
  close: number;
  volume: number;
  closeBefore: number;
  // Shares a day, over the days before the latest.
  usual: number;
}

export function usualOf(bars: Pick<RawBar, 't' | 'c' | 'v'>[]): Usual | null {
  if (bars.length <= LEAST_DAYS) {
    return null;
  }
  const last = bars[bars.length - 1];
  const before = bars.slice(-USUAL_DAYS - 1, -1);
  return {
    day: newYorkDay(Date.parse(last.t)),
    close: last.c,
    volume: last.v,
    closeBefore: before[before.length - 1].c,
    usual: Math.round(before.reduce((sum, b) => sum + b.v, 0) / before.length),
  };
}

// Warrants, rights and units have a fifth letter of their own.
export const isShare = (ticker: string) => /^[A-Z]{1,5}(\.[AB])?$/.test(ticker) && !/^[A-Z]{4}[WRU]$/.test(ticker);

export const isTraded = (u: Usual) => u.close * Math.max(u.usual, u.volume) >= LEAST_TRADED;

type LoadDays = (tickers: string[], start: string) => Promise<Record<string, RawBar[]>>;

// What every stock usually trades, loaded once a day and only when somebody looks.
export class UsualVolumes {
  private readonly file: JsonFile<{ day: number; stocks: Record<string, Usual> }> | null;
  private known: { day: number; stocks: Map<string, Usual> } | null = null;
  private loading: Promise<Map<string, Usual>> | null = null;

  constructor(dataDir: string | null) {
    this.file = dataDir ? new JsonFile(join(dataDir, 'usual-volumes.json')) : null;
    const saved = this.file?.read({ day: 0, stocks: {} });
    if (saved && saved.day > 0 && saved.stocks) {
      this.known = { day: saved.day, stocks: new Map(Object.entries(saved.stocks)) };
    }
  }

  // Yesterday's will do while today's load.
  async get(tickers: () => Promise<string[]>, load: LoadDays, now: number) {
    const day = newYorkDay(now);
    if (this.known?.day !== day) {
      this.loading ??= this.load(tickers, load, now, day).finally(() => (this.loading = null));
      if (this.known) {
        this.loading.catch(() => {});
        return this.known.stocks;
      }
      return this.loading;
    }
    return this.known.stocks;
  }

  private async load(tickers: () => Promise<string[]>, load: LoadDays, now: number, day: number) {
    const all = (await tickers()).filter(isShare);
    const start = new Date(now - 2 * USUAL_DAYS * DAY).toISOString().slice(0, 10);
    const stocks = new Map<string, Usual>();
    for (let i = 0; i < all.length; i += MARKET_BATCH) {
      for (const [ticker, bars] of Object.entries(await load(all.slice(i, i + MARKET_BATCH), start))) {
        const usual = usualOf(bars);
        if (usual && isTraded(usual)) {
          stocks.set(ticker, usual);
        }
      }
    }
    this.known = { day, stocks };
    void this.file?.write({ day, stocks: Object.fromEntries(stocks) });
    return stocks;
  }
}

function measure(snap: RawSnapshot, known: Usual, now: number) {
  const daily = snap.dailyBar!;
  const day = newYorkDay(Date.parse(daily.t));
  const before = snap.prevDailyBar && newYorkDay(Date.parse(snap.prevDailyBar.t));
  const traded = snap.latestTrade ? Date.parse(snap.latestTrade.t) : now;
  // The days loaded are adjusted for a split that the snapshot's last day may not know of.
  const pc = day === known.day ? known.closeBefore : before === known.day ? known.close : previousClose(snap, traded);
  const usual = day === known.day ? known.usual : (known.usual * (USUAL_DAYS - 1) + known.volume) / USUAL_DAYS;
  return { pc, gap: pc > 0 ? (daily.o / pc - 1) * 100 : 0, volume: usual > 0 ? daily.v / usual : 0 };
}

export function buildScreener(
  usual: Map<string, Usual>,
  snapshots: Record<string, RawSnapshot>,
  assets: Map<string, WireAsset>,
  now: number,
): { rows: WireScreenerRow[]; asOf: number } {
  const rows: WireScreenerRow[] = [];
  let asOf = 0;
  for (const [s, known] of usual) {
    const snap = snapshots[s];
    const asset = assets.get(s);
    const daily = snap?.dailyBar;
    const p = snap?.latestTrade?.p ?? daily?.c;
    if (!asset || !daily || p === undefined) {
      continue;
    }
    asOf = Math.max(asOf, Date.parse(snap.latestTrade?.t ?? daily.t));
    const { pc, gap, volume } = measure(snap, known, now);
    const dv = daily.v * (daily.vw ?? daily.c);
    if (dv >= LEAST_TRADED) {
      rows.push({ s, x: asset.x, n: asset.n, p, pc, h: daily.h, l: daily.l, dv, gap, rv: volume, lists: [] });
    }
  }
  const change = (r: WireScreenerRow) => (r.pc > 0 ? r.p / r.pc - 1 : 0);
  const isMover = (r: WireScreenerRow) => r.p >= LEAST_PRICE;
  const list = (name: ScreenerList, by: (r: WireScreenerRow) => number, least: number, fit = isMover) => {
    const fits = rows.filter((r) => fit(r) && by(r) > least).sort((a, b) => by(b) - by(a));
    fits.slice(0, LIST_SIZE).forEach((r) => r.lists.push(name));
  };
  list('active', (r) => r.dv, 0, () => true);
  list('gainers', change, 0);
  list('losers', (r) => -change(r), 0);
  list('gaps', (r) => Math.abs(r.gap), LEAST_GAP);
  // Many times next to nothing is still nothing, so it has to be a stock that is traded on any day.
  list('volume', (r) => r.rv, LEAST_VOLUME, (r) => isMover(r) && r.dv / r.rv >= LEAST_TRADED);
  return { rows: rows.filter((r) => r.lists.length), asOf };
}
