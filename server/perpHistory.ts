import { perpCandles } from '../src/data/hyperliquid.ts';
import { intervalMs } from '../src/data/intervals.ts';
import { FeedError, type Candle, type CandleRequest, type Interval } from '../src/data/types.ts';

const MINUTE = 60_000;
// Hyperliquid allows 1,200 request weight a minute per IP. Candle requests weigh 20 plus 1 per 60 candles returned.
// Staying under 1,000 leaves room for the estimate being off and for anything else on this IP.
const WEIGHT_PER_MINUTE = 1000;
const BACKGROUND_WEIGHT = 500;
const RATE_LIMIT_RETRIES = 3;
const LATEST_TTL = 15_000;
const SETTLED_TTL = 60 * MINUTE;
const CACHE_SIZE = 300;

export const candleWeight = (limit: number) => 20 + Math.ceil(limit / 60);

const UNWANTED_MS = 15_000;
const MAX_RETRY_MS = 4000;

interface Spent {
  at: number;
  weight: number;
}

interface Entry {
  until: number;
  limit: number;
  bars: Promise<Candle[]>;
  askedAt: number;
  awaited: boolean;
}

export class PerpHistory {
  private readonly cache = new Map<string, Entry>();
  private readonly spent: Spent[] = [];
  private queue: Promise<void> = Promise.resolve();
  private stalledUntil = 0;
  private readonly onStall = new Set<() => void>();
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

  candles(ticker: string, interval: Interval, opts: CandleRequest = {}): Promise<Candle[]> | null {
    const entry = this.entry(ticker, interval, opts);
    if (!entry) {
      return null;
    }
    entry.awaited = true;
    return this.latest(entry, opts);
  }

  // For a page, which must not wait on an open connection: a browser has six for a whole site, and a few charts queued
  // for the budget would leave none for anything else. While the queue stands still this answers when to ask again, and
  // a request no page has asked about lately gives up its turn.
  async ask(ticker: string, interval: Interval, opts: CandleRequest = {}): Promise<Candle[] | { retryMs: number } | null> {
    const entry = this.entry(ticker, interval, opts);
    if (!entry) {
      return null;
    }
    entry.askedAt = this.now();
    let stalled = () => {};
    const stall = new Promise<{ retryMs: number }>((resolve) => {
      stalled = () => resolve({ retryMs: Math.min(MAX_RETRY_MS, Math.max(500, this.stalledUntil - this.now())) });
    });
    if (this.stalledUntil > this.now()) {
      stalled();
    }
    this.onStall.add(stalled);
    try {
      return await Promise.race([this.latest(entry, opts), stall]);
    } finally {
      this.onStall.delete(stalled);
    }
  }

  private latest(entry: Entry, { limit = 1000 }: CandleRequest) {
    return entry.limit > limit ? entry.bars.then((b) => b.slice(-limit)) : entry.bars;
  }

  private entry(ticker: string, interval: Interval, opts: CandleRequest): Entry | null {
    const now = this.now();
    const limit = opts.limit ?? 1000;
    const latest = opts.endTime === undefined;
    const key = latest ? `${ticker}|${interval}` : `${ticker}|${interval}|${opts.endTime}`;
    const cached = this.cache.get(key);
    if (cached && cached.until > now && cached.limit >= limit) {
      return cached;
    }
    if (opts.background && this.used(now) >= BACKGROUND_WEIGHT) {
      return null;
    }
    const entry: Entry = { until: Infinity, limit, bars: Promise.resolve([]), askedAt: now, awaited: false };
    const wanted = () => entry.awaited || this.now() - entry.askedAt <= UNWANTED_MS;
    let spent: Spent | undefined;
    entry.bars = perpCandles(ticker, interval, { endTime: opts.endTime, limit }, this.budgeted(candleWeight(limit), wanted, (s) => (spent = s)));
    const settled = !latest && opts.endTime! < now - intervalMs(interval);
    this.cache.delete(key);
    this.cache.set(key, entry);
    entry.bars.then(
      (bars) => {
        entry.until = this.now() + (settled ? SETTLED_TTL : LATEST_TTL);
        // Only what came back is charged for, and a coin's older pages come back short.
        if (spent) {
          spent.weight = candleWeight(bars.length);
        }
      },
      () => this.cache.get(key) === entry && this.cache.delete(key),
    );
    while (this.cache.size > CACHE_SIZE) {
      this.cache.delete(this.cache.keys().next().value!);
    }
    return entry;
  }

  private used(now: number) {
    while (this.spent.length && this.spent[0].at <= now - MINUTE) {
      this.spent.shift();
    }
    return this.spent.reduce((sum, s) => sum + s.weight, 0);
  }

  private budgeted(weight: number, wanted: () => boolean, onSpent: (s: Spent) => void): typeof fetch {
    return async (url, init) => {
      for (let attempt = 0; ; attempt++) {
        onSpent(await this.reserve(weight, wanted));
        const res = await this.fetchFn(url, init);
        if (res.status !== 429 || attempt === RATE_LIMIT_RETRIES) {
          return res;
        }
        await res.body?.cancel();
        await this.sleep(1000 * 2 ** attempt);
      }
    };
  }

  private reserve(weight: number, wanted: () => boolean): Promise<Spent> {
    const turn = this.queue.then(async () => {
      while (wanted() && this.used(this.now()) + weight > WEIGHT_PER_MINUTE && this.spent.length) {
        const wait = this.spent[0].at + MINUTE - this.now() + 10;
        this.stalledUntil = this.now() + wait;
        this.onStall.forEach((stalled) => stalled());
        await this.sleep(wait);
      }
      if (!wanted()) {
        throw busy();
      }
      const spent = { at: this.now(), weight };
      this.spent.push(spent);
      return spent;
    });
    this.queue = turn.then(() => {}, () => {});
    return turn;
  }
}

export const busy = () => new FeedError('busy', 'Skipped while index data is busy.');
