import type { EarningsRelease, Period } from '../../shared/fundamentals';
import type { WireDividend } from '../../shared/stocks';
import { newYorkTime } from './sessions';
import { stocksConnected } from './stocksConnected';
import { tickerOf } from './symbols';

export type Dividends = Record<string, WireDividend[]>;
export type Earnings = Record<string, EarningsRelease[]>;

export interface StockEvent {
  symbol: string;
  // The trading day in New York, as YYYY-MM-DD: a dividend's ex-date, or the day earnings were reported.
  day: string;
  dividend?: WireDividend;
  // `early` when a later release carries the quarter's results: Tesla files its delivery counts weeks before them.
  earnings?: { when: 'before' | 'during' | 'after'; quarter: Period | null; early: boolean };
}

export const PAST_DAYS = 92;
const DAY = 86_400_000;
// Later than this, a release is more likely about the next quarter, whose figures aren't filed yet.
const RESULTS_WITHIN = 75 * DAY;
const DIVIDEND_BATCH = 500;
const EARNINGS_BATCH = 12;

const newYork = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
export const newYorkDate = (t: number) => newYork.format(t);

export function stockEvents(symbols: string[], dividends: Dividends, earnings: Earnings, now: number) {
  const today = newYorkDate(now);
  const first = newYorkDate(now - PAST_DAYS * DAY);
  const events: StockEvent[] = [];
  for (const symbol of symbols) {
    for (const dividend of dividends[symbol] ?? []) {
      events.push({ symbol, day: dividend.d, dividend });
    }
    const releases = (earnings[symbol] ?? []).map(({ t, quarter }) => ({
      t,
      quarter: quarter && t - Date.parse(quarter.end) <= RESULTS_WITHIN ? quarter : null,
    }));
    for (const { t, quarter } of releases) {
      const day = newYorkDate(t);
      const when = t < newYorkTime(day, '09:30') ? 'before' : t < newYorkTime(day, '16:00') ? 'during' : 'after';
      const early = !!quarter && releases.some((r) => r.t > t && r.quarter?.end === quarter.end);
      events.push({ symbol, day, earnings: { when, quarter: early ? null : quarter, early } });
    }
  }
  const bySymbol = (a: StockEvent, b: StockEvent) => tickerOf(a.symbol).localeCompare(tickerOf(b.symbol));
  return {
    upcoming: events.filter((e) => e.day >= today).sort((a, b) => a.day.localeCompare(b.day) || bySymbol(a, b)),
    past: events.filter((e) => e.day < today && e.day >= first).sort((a, b) => b.day.localeCompare(a.day) || bySymbol(a, b)),
  };
}

// The regular dividends of the last twelve months over the price, in %.
export function dividendYield(list: WireDividend[], price: number, now: number) {
  const [from, to] = [newYorkDate(now - 365 * DAY), newYorkDate(now)];
  const paid = list.filter((d) => !d.special && d.d > from && d.d <= to).reduce((sum, d) => sum + d.a, 0);
  return paid > 0 && price > 0 ? (paid / price) * 100 : NaN;
}

async function inBatches<T>(symbols: string[], size: number, url: (batch: string[]) => string, onFound: (found: Record<string, T>, batch: string[]) => void) {
  let whole = true;
  for (let i = 0; i < symbols.length; i += size) {
    const batch = symbols.slice(i, i + size);
    const res = await fetch(url(batch)).catch(() => null);
    const found = res?.ok ? ((await res.json().catch(() => null)) as Record<string, T> | null) : null;
    if (found) {
      onFound(found, batch);
    }
    whole &&= !!found;
  }
  return whole;
}

// Each answers whether everything could be read; null means stocks aren't connected.
export async function loadDividends(symbols: string[], onFound: (found: Dividends) => void): Promise<boolean | null> {
  if (!(await stocksConnected())) {
    return null;
  }
  const url = (batch: string[]) => `/api/us/dividends?symbols=${encodeURIComponent(batch.map(tickerOf).join(','))}`;
  return inBatches<WireDividend[]>(symbols, DIVIDEND_BATCH, url, (found, batch) =>
    onFound(Object.fromEntries(batch.flatMap((s) => (found[tickerOf(s)] ? [[s, found[tickerOf(s)]]] : [])))),
  );
}

export const loadEarnings = (symbols: string[], onFound: (found: Earnings) => void) =>
  inBatches<EarningsRelease[]>(symbols, EARNINGS_BATCH, (batch) => `/api/fundamentals/earnings?symbols=${encodeURIComponent(batch.join(','))}`, onFound);
