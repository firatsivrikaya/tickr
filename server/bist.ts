import { join } from 'node:path';
import type { WireBar } from '../shared/stocks.ts';
import { HttpError } from './http.ts';
import { JsonFile } from './jsonFile.ts';
import { unzip } from './zip.ts';

// BIST 100 by day, in lira and in dollars (the index over the dollar's rate that day, as Turkish traders quote it).
// History comes from İş Yatırım's public data page: each day of a liquid stock carries BIST 100's close and the
// dollar's rate. Each trading day's official open, high, low and close come from Borsa Istanbul's index file, which
// holds only the latest day. Every day seen is kept on disk, so the series outlives either source going away.
const HISTORY_URL = 'https://www.isyatirim.com.tr/_layouts/15/Isyatirim.Website/Common/Data.aspx/HisseTekil';
const CARRIER = 'THYAO';
const HISTORY_FROM = '01-01-2016';
const INDICES_URL = 'https://www.borsaistanbul.com/datum/PayEndeksleri.zip';
const INDICES_FILE = 'FiyatEndeksleri_PriceIndices.csv';
const TTL = 60 * 60_000;
const DAY = 86_400_000;

// A trading day: BIST 100's close, the dollar's rate, and the official open, high and low once seen.
interface Day {
  c: number;
  r?: number;
  o?: number;
  h?: number;
  l?: number;
}

interface Saved {
  days: Record<string, Day>;
}

interface HistoryRow {
  HGDG_TARIH?: string;
  END_DEGER?: number | null;
  DD_DEGER?: number | null;
}

// "23-10-2026" or "23/10/2026" as that day's UTC midnight.
function dayOf(text: string) {
  const m = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(text.trim());
  return m ? Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : NaN;
}

const ddmmyyyy = (t: number) => {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()}`;
};

export function parseHistory(body: unknown): Map<number, { c: number; r?: number }> {
  const out = new Map<number, { c: number; r?: number }>();
  const rows = (body as { value?: HistoryRow[] } | null)?.value;
  for (const row of Array.isArray(rows) ? rows : []) {
    const t = dayOf(row.HGDG_TARIH ?? '');
    const c = row.END_DEGER;
    if (Number.isFinite(t) && typeof c === 'number' && c > 0) {
      out.set(t, { c, ...(typeof row.DD_DEGER === 'number' && row.DD_DEGER > 0 ? { r: row.DD_DEGER } : {}) });
    }
  }
  return out;
}

// BIST 100's row of Borsa Istanbul's price index file: date, close, open, low, high.
export function parseOfficial(csv: string): { t: number; o: number; h: number; l: number; c: number } | null {
  for (const line of csv.split(/\r?\n/)) {
    const f = line.split(';');
    if (f[1] !== 'XU100') {
      continue;
    }
    const [c, o, l, h] = f.slice(6, 10).map(Number);
    const t = dayOf(f[5] ?? '');
    return Number.isFinite(t) && [o, h, l, c].every((v) => v > 0) ? { t, o, h, l, c } : null;
  }
  return null;
}

export class BistDaily {
  private readonly file: JsonFile<Saved>;
  private readonly saved: Saved;
  private loading: { at: number; done: Promise<void> } | null = null;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;

  constructor(dataDir: string, fetchFn: typeof fetch = (u, i) => fetch(u, i), now = () => Date.now()) {
    this.file = new JsonFile(join(dataDir, 'bist.json'));
    const saved = this.file.read({ days: {} });
    this.saved = saved && typeof saved.days === 'object' && saved.days ? saved : { days: {} };
    this.fetchFn = fetchFn;
    this.now = now;
  }

  // "XU100" in lira or "XU100USD" in dollars, oldest first.
  async bars(series: string): Promise<WireBar[]> {
    if (series !== 'XU100' && series !== 'XU100USD') {
      throw new HttpError(404, 'Unknown series');
    }
    await this.refresh();
    const days = Object.entries(this.saved.days)
      .map(([t, d]) => ({ t: Number(t), ...d }))
      .sort((a, b) => a.t - b.t);
    if (days.length === 0) {
      throw new HttpError(502, 'No BIST data yet');
    }
    const out: WireBar[] = [];
    let prev = NaN;
    let rate: number | undefined;
    for (const d of days) {
      rate = d.r ?? rate;
      const scale = series === 'XU100' ? 1 : rate ? 1 / rate : NaN;
      if (!Number.isFinite(scale)) {
        continue;
      }
      // A day known only by its close opens where the last one closed.
      const o = d.o ?? (Number.isNaN(prev) ? d.c : prev);
      const h = d.h ?? Math.max(o, d.c);
      const l = d.l ?? Math.min(o, d.c);
      out.push({ t: d.t, o: o * scale, h: h * scale, l: l * scale, c: d.c * scale, v: 0 });
      prev = d.c;
    }
    return out;
  }

  private refresh() {
    if (this.loading && this.now() - this.loading.at < TTL) {
      return this.loading.done;
    }
    const done = this.load();
    this.loading = { at: this.now(), done };
    return done;
  }

  private async load() {
    const [history, official] = await Promise.allSettled([this.history(), this.official()]);
    let changed = false;
    const put = (t: number, day: Partial<Day>) => {
      const key = String(t);
      const before = this.saved.days[key];
      const next = { ...before, ...day } as Day;
      if (JSON.stringify(before) !== JSON.stringify(next)) {
        this.saved.days[key] = next;
        changed = true;
      }
    };
    if (history.status === 'fulfilled') {
      for (const [t, day] of history.value) {
        // The official file's close stands once seen; the history's may be rounded differently.
        put(t, this.saved.days[String(t)]?.o !== undefined ? { r: day.r } : day);
      }
    }
    if (official.status === 'fulfilled' && official.value) {
      const { t, ...ohlc } = official.value;
      put(t, ohlc);
    }
    if (changed) {
      void this.file.write(this.saved);
    }
  }

  private async history() {
    const params = `?hisse=${CARRIER}&startdate=${HISTORY_FROM}&enddate=${ddmmyyyy(this.now() + DAY)}`;
    const res = await this.fetchFn(HISTORY_URL + params, { headers: { 'User-Agent': 'Mozilla/5.0 tickr' } });
    if (!res.ok) {
      throw new HttpError(502, `İş Yatırım: ${res.status}`);
    }
    return parseHistory(await res.json());
  }

  private async official() {
    const res = await this.fetchFn(INDICES_URL, { headers: { 'User-Agent': 'Mozilla/5.0 tickr' } });
    if (!res.ok) {
      throw new HttpError(502, `Borsa Istanbul: ${res.status}`);
    }
    const csv = unzip(Buffer.from(await res.arrayBuffer())).get(INDICES_FILE);
    return csv ? parseOfficial(csv.toString('latin1')) : null;
  }
}
