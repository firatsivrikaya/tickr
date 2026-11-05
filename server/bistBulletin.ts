import { join } from 'node:path';
import type { WireBar } from '../shared/stocks.ts';
import { HttpError } from './http.ts';
import { JsonFile } from './jsonFile.ts';
import { unzip } from './zip.ts';

// Daily bars of funds traded on Borsa Istanbul, from the exchange's free equity market bulletin: one file for each
// trading day. Each day read is saved, and a day missing is read again on the next request, so a lost file fills
// itself back in.
const FUNDS: Record<string, { code: string; listed: number }> = {
  ZPX30: { code: 'ZPX30.F', listed: Date.UTC(2020, 2, 2) },
};
const COLUMNS = ['TRADE DATE', 'INSTRUMENT SERIES CODE', 'OPENING PRICE', 'HIGHEST PRICE', 'LOWEST PRICE', 'CLOSING PRICE', 'TOTAL TRADED VOLUME'];
const DAY = 86_400_000;
const ISTANBUL = 3 * 60 * 60_000;
// A weekday without a bulletin is a holiday once this old; a newer one's file may not be out yet.
const SETTLED = 3 * DAY;
const PARALLEL = 8;
const SAVE_EVERY = 50;
const TTL = 60 * 60_000;

// A day's bar, or null when the exchange published no row for the fund that day.
interface Saved {
  days: Record<string, WireBar | null>;
}

interface Series {
  file: JsonFile<Saved>;
  saved: Saved;
  loading: { at: number; done: Promise<void> } | null;
}

function bulletinUrl(t: number) {
  const [y, m, d] = new Date(t).toISOString().slice(0, 10).split('-');
  return `https://www.borsaistanbul.com/data/thb/${y}/${m}/thb${y}${m}${d}1.zip`;
}

// The fund's row of a bulletin, found by the English header's column names, which have moved over the years.
export function parseBulletin(csv: string, code: string): WireBar | null {
  const lines = csv.split(/\r?\n/);
  const header = lines.find((l) => l.startsWith('TRADE DATE;'))?.split(';') ?? [];
  const cols = COLUMNS.map((name) => header.indexOf(name));
  if (cols.some((i) => i < 0)) {
    throw new Error('Unknown bulletin layout');
  }
  const [date, series, open, high, low, close, volume] = cols;
  for (const line of lines) {
    const f = line.split(';');
    if (f[series] !== code) {
      continue;
    }
    const t = Date.parse(`${f[date]}T00:00:00Z`);
    const c = Number(f[close]);
    if (!Number.isFinite(t) || !(c > 0)) {
      return null;
    }
    const o = Number(f[open]) > 0 ? Number(f[open]) : c;
    const l = Number(f[low]) > 0 ? Number(f[low]) : Math.min(o, c);
    return { t, o, h: Math.max(Number(f[high]) || 0, o, c), l: Math.min(l, o, c), c, v: Number(f[volume]) || 0 };
  }
  return null;
}

export class BistBulletin {
  private readonly dir: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly series = new Map<string, Series>();

  constructor(dataDir: string, fetchFn: typeof fetch = (u, i) => fetch(u, i), now = () => Date.now()) {
    this.dir = dataDir;
    this.fetchFn = fetchFn;
    this.now = now;
  }

  async bars(ticker: string): Promise<WireBar[]> {
    if (!Object.hasOwn(FUNDS, ticker)) {
      throw new HttpError(404, 'Unknown series');
    }
    const s = this.seriesOf(ticker);
    if (!s.loading || this.now() - s.loading.at >= TTL) {
      s.loading = { at: this.now(), done: this.load(s, FUNDS[ticker]) };
    }
    await s.loading.done;
    const bars = Object.values(s.saved.days)
      .filter((b) => b !== null)
      .sort((a, b) => a.t - b.t);
    if (bars.length === 0) {
      throw new HttpError(502, 'No Borsa Istanbul data yet');
    }
    return bars;
  }

  private seriesOf(ticker: string) {
    let s = this.series.get(ticker);
    if (!s) {
      const file = new JsonFile<Saved>(join(this.dir, `bist-${ticker}.json`));
      const saved = file.read({ days: {} });
      s = { file, saved: saved && typeof saved.days === 'object' && saved.days ? saved : { days: {} }, loading: null };
      this.series.set(ticker, s);
    }
    return s;
  }

  private async load(s: Series, fund: { code: string; listed: number }) {
    const today = Math.floor((this.now() + ISTANBUL) / DAY) * DAY;
    const missing: number[] = [];
    for (let t = fund.listed; t <= today; t += DAY) {
      const weekday = new Date(t).getUTCDay();
      if (weekday !== 0 && weekday !== 6 && !Object.hasOwn(s.saved.days, String(t))) {
        missing.push(t);
      }
    }
    let next = 0;
    let unsaved = 0;
    const work = async () => {
      while (next < missing.length) {
        const t = missing[next++];
        const day = await this.day(t, fund.code, today).catch(() => undefined);
        if (day === undefined) {
          continue;
        }
        s.saved.days[String(t)] = day;
        if (++unsaved >= SAVE_EVERY) {
          unsaved = 0;
          void s.file.write(s.saved);
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, work));
    if (unsaved > 0) {
      void s.file.write(s.saved);
    }
  }

  // undefined when the day can't be known yet, so it is asked for again.
  private async day(t: number, code: string, today: number): Promise<WireBar | null | undefined> {
    const res = await this.fetchFn(bulletinUrl(t), { headers: { 'User-Agent': 'Mozilla/5.0 tickr' } });
    if (res.status === 404) {
      return today - t >= SETTLED ? null : undefined;
    }
    if (!res.ok) {
      return undefined;
    }
    const csv = [...unzip(Buffer.from(await res.arrayBuffer())).values()][0];
    return csv ? parseBulletin(csv.toString('latin1'), code) : undefined;
  }
}
