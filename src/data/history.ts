import { intervalMs, type Interval } from './intervals.ts';
import { isIntraday } from './regularHours.ts';
import { parseSymbol } from './symbols.ts';
import { feedErrorKind, type Candle, type DataFeed } from './types.ts';

const PAGE = 5000;
const BUSY_WAIT_MS = 5000;
const RETRIES = 4;
const LANES = 32;
const LANE_BARS = 1000;
const DAY = 86_400_000;

export interface RangeRequest {
  from: number;
  to: number;
  regularHours: boolean;
  dividends?: boolean;
  signal?: AbortSignal;
  // The newest this many, when the range holds more.
  max?: number;
  onProgress?: (done: number) => void;
  onBusy?: () => void;
}

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal!.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });

// Every page is background work: where the source's request budget is spent it waits for it rather than failing. A market
// that never closes has a bar for every interval, so its range is split into up to LANES parts of about one Binance page
// each, loaded side by side. Binance serves HTTP/2, so the browser doesn't queue them six at a time. Stocks load in one
// go: their pages already cost Alpaca up to 17 calls each.
export async function fetchRange(feed: Pick<DataFeed, 'fetchCandles'>, symbol: string, interval: Interval, r: RangeRequest) {
  if (parseSymbol(symbol).market !== 'crypto' || !isIntraday(interval)) {
    return walk(feed, symbol, interval, r);
  }
  const ms = intervalMs(interval);
  const from = Math.max(r.from, r.to - (r.max ?? Infinity) * ms + 1);
  const lanes = Math.min(LANES, Math.max(1, Math.ceil((r.to - from) / (LANE_BARS * ms))));
  // Every intraday bar starts and ends within a UTC day, so a split at midnight never cuts one in two.
  const splits = Array.from({ length: lanes - 1 }, (_, k) => Math.floor((from + ((k + 1) * (r.to - from)) / lanes) / DAY) * DAY);
  const starts = [from, ...new Set(splits.filter((t) => t > from))];
  const done = starts.map(() => 0);
  const parts = await Promise.all(
    starts.map((start, k) =>
      walk(feed, symbol, interval, {
        ...r,
        from: start,
        to: k + 1 < starts.length ? starts[k + 1] - 1 : r.to,
        onProgress: (part) => {
          done[k] = part;
          r.onProgress?.(done.reduce((s, v) => s + v, 0) / done.length);
        },
      }),
    ),
  );
  return parts.flat();
}

async function walk(feed: Pick<DataFeed, 'fetchCandles'>, symbol: string, interval: Interval, r: RangeRequest) {
  const { from, regularHours, dividends, signal, max = Infinity } = r;
  const ms = intervalMs(interval);
  const pages: Candle[][] = [];
  let end = r.to;
  let count = 0;
  let failures = 0;
  while (end >= from && count < max) {
    signal?.throwIfAborted();
    const limit = Math.min(PAGE, max - count, Math.ceil((end - from) / ms) + 1);
    let page: Candle[];
    try {
      page = await feed.fetchCandles(symbol, interval, { endTime: end, limit, regularHours, dividends, background: true, signal });
      failures = 0;
    } catch (e) {
      signal?.throwIfAborted();
      const kind = feedErrorKind(e);
      if (kind === 'not-found' || (kind !== 'busy' && ++failures > RETRIES)) {
        throw e;
      }
      if (kind === 'busy') {
        r.onBusy?.();
      }
      await pause(kind === 'busy' ? BUSY_WAIT_MS : 1000 * 2 ** (failures - 1), signal);
      continue;
    }
    signal?.throwIfAborted();
    const older = page.filter((c) => c.time <= end);
    if (!older.length) {
      break;
    }
    const kept = older.filter((c) => c.time >= from);
    pages.push(kept);
    count += kept.length;
    end = older[0].time - 1;
    r.onProgress?.(Math.min(1, (r.to - end) / Math.max(1, r.to - from)));
  }
  return pages.reverse().flat();
}
