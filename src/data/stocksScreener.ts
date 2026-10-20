import type { WireScreener, WireScreenerRow } from '../../shared/stocks';
import { rangePosition, type ScreenerListener, type ScreenerRow } from './screener';
import { symbolId } from './symbols';
import type { ConnectionState } from './types';

const FRESH_POLL_MS = 30_000;
const STALE_POLL_MS = 5 * 60_000;
// Newest trade older than this (beyond the feed's own delay) means the market is shut, so polling slows down.
export const STALE_AFTER_MS = 20 * 60_000;
const RETRY_MIN_MS = 2000;
const RETRY_MAX_MS = 60_000;

export function usScreenerRow(w: WireScreenerRow): ScreenerRow {
  const change = w.pc > 0 ? w.p - w.pc : 0;
  return {
    id: symbolId(w.x, w.s),
    ticker: w.s,
    base: w.s,
    quote: w.x,
    price: w.p,
    change,
    changePct: w.pc > 0 ? (change / w.pc) * 100 : 0,
    high: w.h,
    low: w.l,
    quoteVolume: w.dv,
    volumeUsd: w.dv,
    range: rangePosition(w.p, w.l, w.h),
    name: w.n,
    lists: w.lists,
  };
}

export interface StocksScreenerDeps {
  fetch: (url: string) => Promise<Response>;
  url: string;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
}

// Polls the server's screener snapshot: every 30 seconds while trades are recent, every five minutes once the
// market has closed, backing off after failures. The free plan streams too few symbols for a live screener.
export function startStocksScreener(deps: StocksScreenerDeps, onRows: ScreenerListener, onState?: (s: ConnectionState) => void) {
  const now = deps.now ?? Date.now;
  const later = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = deps.clearTimeout ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let stopped = false;
  let timer: unknown;
  let retry = RETRY_MIN_MS;

  const poll = async () => {
    try {
      const res = await deps.fetch(deps.url);
      if (!res.ok) {
        throw new Error(`Screener request failed (${res.status})`);
      }
      const data = (await res.json()) as WireScreener;
      if (stopped) {
        return;
      }
      retry = RETRY_MIN_MS;
      onRows(data.rows.map(usScreenerRow), null, {
        asOf: data.asOf,
        delayedMinutes: data.delayedMinutes,
        timeZone: 'America/New_York',
      });
      onState?.('open');
      const stale = now() - data.asOf > STALE_AFTER_MS + data.delayedMinutes * 60_000;
      timer = later(() => void poll(), stale ? STALE_POLL_MS : FRESH_POLL_MS);
    } catch {
      if (stopped) {
        return;
      }
      onState?.('closed');
      timer = later(() => void poll(), retry);
      retry = Math.min(retry * 2, RETRY_MAX_MS);
    }
  };

  onState?.('connecting');
  void poll();
  return () => {
    stopped = true;
    cancel(timer);
  };
}
