import { perpCandles } from '../src/data/hyperliquid.ts';
import { intervalMs } from '../src/data/intervals.ts';
import { FeedError, type Candle, type CandleRequest, type Interval } from '../src/data/types.ts';

const MINUTE = 60_000;
// Hyperliquid allows 1,200 request weight a minute per IP. Candle requests weigh 20 plus 1 per 60 candles returned.
// Staying under 1,000 leaves room for the estimate being off and for anything else on this IP.
const WEIGHT_PER_MINUTE = 1000;
// Background requests (screener rules, warm-ups nobody is waiting on) are declined once this much is spent.
const BACKGROUND_WEIGHT = 500;
const RATE_LIMIT_RETRIES = 3;
// The latest bars are shared briefly, so charts, tabs and alerts opening together cost one request; live candles
// come over the WebSocket after that. Settled history doesn't change and is kept for an hour.
const LATEST_TTL = 15_000;
const SETTLED_TTL = 60 * MINUTE;
const CACHE_SIZE = 300;

export const candleWeight = (limit: number) => 20 + Math.ceil(limit / 60);

interface Entry {
  until: number;
  limit: number;
  bars: Promise<Candle[]>;
}

// Index perp history for every tab and for alerts, cached and paced to stay inside Hyperliquid's rate limit.
export class PerpHistory {
  private readonly cache = new Map<string, Entry>();
  private readonly spent: { at: number; weight: number }[] = [];
  private queue: Promise<void> = Promise.resolve();
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    fetchFn: typeof fetch = (u, i) => fetch(u, i),
    now = () => Date.now(),
    sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  ) {
    this.fetchFn = fetchFn;
    this.now = now;
    this.sleep = sleep;
  }

  // Resolves to null when a background request is declined because the budget is busy.
  candles(ticker: string, interval: Interval, opts: CandleRequest = {}): Promise<Candle[]> | null {
    const now = this.now();
    const limit = opts.limit ?? 1000;
    const latest = opts.endTime === undefined;
    const key = latest ? `${ticker}|${interval}` : `${ticker}|${interval}|${opts.endTime}|${limit}`;
    const cached = this.cache.get(key);
    if (cached && cached.until > now && cached.limit >= limit) {
      return latest && cached.limit > limit ? cached.bars.then((b) => b.slice(-limit)) : cached.bars;
    }
    if (opts.background && this.used(now) >= BACKGROUND_WEIGHT) {
      return null;
    }
    const bars = perpCandles(ticker, interval, { endTime: opts.endTime, limit }, this.budgeted(candleWeight(limit)));
    const settled = !latest && opts.endTime! < now - intervalMs(interval);
    this.cache.delete(key);
    this.cache.set(key, { until: now + (settled ? SETTLED_TTL : LATEST_TTL), limit, bars });
    bars.catch(() => this.cache.get(key)?.bars === bars && this.cache.delete(key));
    while (this.cache.size > CACHE_SIZE) {
      this.cache.delete(this.cache.keys().next().value!);
    }
    return bars;
  }

  private used(now: number) {
    while (this.spent.length && this.spent[0].at <= now - MINUTE) {
      this.spent.shift();
    }
    return this.spent.reduce((sum, s) => sum + s.weight, 0);
  }

  // A fetch that waits its turn until the last minute's weight leaves room, and retries when rate-limited anyway.
  private budgeted(weight: number): typeof fetch {
    return async (url, init) => {
      for (let attempt = 0; ; attempt++) {
        await this.reserve(weight);
        const res = await this.fetchFn(url, init);
        if (res.status !== 429 || attempt === RATE_LIMIT_RETRIES) {
          return res;
        }
        await res.body?.cancel();
        await this.sleep(1000 * 2 ** attempt);
      }
    };
  }

  private reserve(weight: number) {
    const turn = this.queue.then(async () => {
      while (this.used(this.now()) + weight > WEIGHT_PER_MINUTE && this.spent.length) {
        await this.sleep(this.spent[0].at + MINUTE - this.now() + 10);
      }
      this.spent.push({ at: this.now(), weight });
    });
    this.queue = turn;
    return turn;
  }
}

export const busy = () => new FeedError('busy', 'Skipped while index data is busy.');
