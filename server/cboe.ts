import type { WireBar } from '../shared/stocks.ts';
import { HttpError } from './http.ts';

// Cboe's own VIX: the official daily open, high, low and close since 1990, published after each session.
const HISTORY_URL = 'https://cdn-api.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv';
const HEADERS = { 'User-Agent': 'Mozilla/5.0 tickr' };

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

export class CboeDaily {
  private readonly fetchFn: typeof fetch;

  constructor(fetchFn: typeof fetch = (u, i) => fetch(u, i)) {
    this.fetchFn = fetchFn;
  }

  async bars(series: string): Promise<WireBar[]> {
    if (series !== 'VIX') {
      throw new HttpError(404, 'Unknown series');
    }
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
}
