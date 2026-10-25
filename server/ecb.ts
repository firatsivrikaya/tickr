import type { WireBar } from '../shared/stocks.ts';
import { HttpError } from './http.ts';
import { unzip } from './zip.ts';

// The European Central Bank's daily reference rates since 1999, each currency per euro, fixed at 14:15 Frankfurt
// time on business days. Dollar pairs are crossed through the euro.
const HISTORY_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip';
const FILE = 'eurofxref-hist.csv';
// The rates change once a business day; the series built from them share one download an hour.
const TTL = 60 * 60_000;

type Rates = Record<string, number>;

// ICE's published formula for the US Dollar Index. Built from one fixing a day, it tracks ICE's own close closely
// but isn't it.
const DXY_WEIGHTS: Record<string, number> = { EUR: -0.576, JPY: 0.136, GBP: -0.119, CAD: 0.091, SEK: 0.042, CHF: 0.036 };
const DXY_CONSTANT = 50.14348112;

// Each pair as the market quotes it: EUR/USD and GBP/USD in dollars, the others per dollar.
const quoted = (r: Rates, ccy: string) => (ccy === 'EUR' ? r.USD : ccy === 'GBP' ? r.USD / r.GBP : r[ccy] / r.USD);

export function dxy(r: Rates) {
  let v = DXY_CONSTANT;
  for (const [ccy, w] of Object.entries(DXY_WEIGHTS)) {
    v *= quoted(r, ccy) ** w;
  }
  return v;
}

const SERIES: Record<string, (r: Rates) => number> = {
  DXY: dxy,
  USDKRW: (r) => r.KRW / r.USD,
};

// "Date,USD,JPY,…" with the newest day first; "N/A" where a currency wasn't fixed.
export function parseRates(csv: string): { t: number; rates: Rates }[] {
  const [head, ...lines] = csv.split(/\r?\n/);
  const names = head.split(',').map((s) => s.trim());
  const out: { t: number; rates: Rates }[] = [];
  for (const line of lines) {
    const f = line.split(',');
    const t = Date.parse(`${f[0]}T00:00:00Z`);
    if (!Number.isFinite(t)) {
      continue;
    }
    const rates: Rates = {};
    names.forEach((name, i) => {
      const v = Number(f[i]);
      if (i > 0 && name && v > 0) {
        rates[name] = v;
      }
    });
    out.push({ t, rates });
  }
  return out.sort((a, b) => a.t - b.t);
}

// One series from the rates, oldest first. Each day opens at the previous close, as with FRED's daily values.
export function seriesBars(days: { t: number; rates: Rates }[], series: string): WireBar[] {
  const value = SERIES[series];
  const out: WireBar[] = [];
  let prev = NaN;
  for (const { t, rates } of days) {
    const c = value(rates);
    if (!Number.isFinite(c) || c <= 0) {
      continue;
    }
    const o = Number.isNaN(prev) ? c : prev;
    out.push({ t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 0 });
    prev = c;
  }
  return out;
}

export class EcbRates {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private loading: { at: number; days: Promise<{ t: number; rates: Rates }[]> } | null = null;

  constructor(fetchFn: typeof fetch = (u, i) => fetch(u, i), now = () => Date.now()) {
    this.fetchFn = fetchFn;
    this.now = now;
  }

  async bars(series: string): Promise<WireBar[]> {
    if (!Object.hasOwn(SERIES, series)) {
      throw new HttpError(404, 'Unknown series');
    }
    const bars = seriesBars(await this.days(), series);
    if (bars.length === 0) {
      throw new HttpError(502, 'ECB returned no data');
    }
    return bars;
  }

  private days() {
    if (!this.loading || this.now() - this.loading.at >= TTL) {
      const days = this.load();
      days.catch(() => {
        if (this.loading?.days === days) {
          this.loading = null;
        }
      });
      this.loading = { at: this.now(), days };
    }
    return this.loading.days;
  }

  private async load() {
    const res = await this.fetchFn(HISTORY_URL, { headers: { 'User-Agent': 'Mozilla/5.0 tickr' } });
    if (!res.ok) {
      throw new HttpError(502, `ECB: ${res.status}`);
    }
    const csv = unzip(Buffer.from(await res.arrayBuffer())).get(FILE);
    return csv ? parseRates(csv.toString('latin1')) : [];
  }
}
