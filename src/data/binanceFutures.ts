import { intervalMs } from './intervals.ts';
import { FeedError, type DerivativeKind, type DerivativePoint, type Interval } from './types.ts';

const FAPI = 'https://fapi.binance.com';
const HOUR = 3_600_000;
// Binance keeps open interest and long/short statistics for the last 30 days only, and rejects older start times.
const STATS_HISTORY_MS = 30 * 24 * HOUR - HOUR;
const STATS_PERIODS = ['5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d'];
const STATS_PAGE = 500;
const FUNDING_PAGE = 1000;
const MAX_PAGES = 20;

const STATS: Record<Exclude<DerivativeKind, 'funding'>, { path: string; field: string }> = {
  openInterest: { path: '/futures/data/openInterestHist', field: 'sumOpenInterest' },
  longShort: { path: '/futures/data/globalLongShortAccountRatio', field: 'longShortRatio' },
};

async function get<T>(path: string, params: Record<string, string | number>): Promise<T | null> {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const res = await fetch(`${FAPI}${path}?${query}`);
  // An unknown symbol: the pair has no perpetual on Binance.
  if (res.status === 400) {
    return null;
  }
  if (!res.ok) {
    const kind = res.status === 429 || res.status === 418 ? 'busy' : 'unavailable';
    throw new FeedError(kind, `Binance futures: HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

// The coarsest statistics period no longer than the chart's bars, so each bar gets its own value.
export function statsPeriod(interval: Interval) {
  const ms = intervalMs(interval);
  return STATS_PERIODS.filter((p) => intervalMs(p) <= ms).pop() ?? STATS_PERIODS[0];
}

async function funding(pair: string, from: number, to: number, now: number): Promise<DerivativePoint[]> {
  const out: DerivativePoint[] = [];
  let start = from;
  for (let page = 0; page < MAX_PAGES; page++) {
    const rows = await get<{ fundingTime: number; fundingRate: string }[]>('/fapi/v1/fundingRate', {
      symbol: pair,
      startTime: start,
      endTime: to,
      limit: FUNDING_PAGE,
    });
    if (!rows?.length) {
      break;
    }
    for (const r of rows) {
      out.push({ time: r.fundingTime, value: Number(r.fundingRate) * 100 });
    }
    if (rows.length < FUNDING_PAGE) {
      break;
    }
    start = rows[rows.length - 1].fundingTime + 1;
  }
  // The rate the next settlement will charge, as it stands now, for the bar that is still forming.
  if (to >= now - HOUR) {
    const next = await get<{ lastFundingRate: string; time: number }>('/fapi/v1/premiumIndex', { symbol: pair });
    const settled = out[out.length - 1]?.time ?? 0;
    if (next && next.time > settled) {
      out.push({ time: next.time, value: Number(next.lastFundingRate) * 100 });
    }
  }
  return out;
}

// The statistics endpoints return the newest points in a range, so pages walk backwards from the end.
async function stats(
  kind: keyof typeof STATS,
  pair: string,
  interval: Interval,
  from: number,
  to: number,
  now: number,
): Promise<DerivativePoint[]> {
  const { path, field } = STATS[kind];
  const oldest = Math.max(from, now - STATS_HISTORY_MS);
  const pages: DerivativePoint[][] = [];
  let end = to;
  for (let page = 0; page < MAX_PAGES && end > oldest; page++) {
    const rows = await get<({ timestamp: number } & Record<string, string | number>)[]>(path, {
      symbol: pair,
      period: statsPeriod(interval),
      startTime: oldest,
      endTime: end,
      limit: STATS_PAGE,
    });
    if (!rows?.length) {
      break;
    }
    pages.unshift(rows.map((r) => ({ time: r.timestamp, value: Number(r[field]) })));
    if (rows.length < STATS_PAGE) {
      break;
    }
    end = rows[0].timestamp - 1;
  }
  return pages.flat();
}

export function fetchFutures(
  pair: string,
  kind: DerivativeKind,
  interval: Interval,
  from: number,
  to: number,
  now = Date.now(),
) {
  return kind === 'funding' ? funding(pair, from, to, now) : stats(kind, pair, interval, from, to, now);
}
