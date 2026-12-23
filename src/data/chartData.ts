import { CandleCache, type CachedCandles } from './candleCache';
import { intervalMs, isTicks, type Interval } from './intervals';
import { readChart, saveChart } from './savedCharts';
import { feedErrorKind, type Candle, type DataFeed } from './types';

export interface ChartRequest {
  symbol: string;
  interval: Interval;
  regularHours: boolean;
  dividends?: boolean;
}

export interface ChartStorage {
  read(key: string): Promise<CachedCandles | null>;
  save(key: string, chart: CachedCandles): Promise<void>;
}

export const PAGE_SIZE = 1000;
const DAY_MS = 86_400_000;
const JUST_FETCHED_MS = 10_000;
// Shown until the newest bars arrive, so a long weekend or a holiday still opens at once.
const SHOWN_FOR_MS = 10 * DAY_MS;

export const servedInterval = (feed: Pick<DataFeed, 'supportsInterval'>, symbol: string, interval: Interval) =>
  (feed.supportsInterval?.(symbol, interval) ?? true) ? interval : (['1d', '1M'] as const).find((i) => feed.supportsInterval?.(symbol, i));

export const chartKey = (r: ChartRequest) => `${r.symbol}|${r.interval}|${r.regularHours ? 'regular' : 'extended'}${r.dividends ? '|dividends' : ''}`;

export const rescaled = (held: Candle[], fresh: Candle[]) =>
  !!fresh[0] && held.some((c) => c.time === fresh[0].time && Math.abs(c.close / fresh[0].close - 1) > 1e-5);

const maxAge = (interval: Interval) => Math.min(intervalMs(interval) * 100, DAY_MS);

export class ChartData {
  private readonly memory: CandleCache;
  private readonly confirmed = new Set<string>();

  constructor(
    private readonly feed: Pick<DataFeed, 'fetchCandles' | 'supportsInterval' | 'sourceNote'>,
    private readonly storage: ChartStorage = { read: readChart, save: saveChart },
    private readonly now = () => Date.now(),
  ) {
    this.memory = new CandleCache(undefined, now);
  }

  open(req: ChartRequest, signal?: AbortSignal): { early: Promise<Candle[] | null>; latest: Promise<Candle[]> } {
    const key = chartKey(req);
    const held = this.memory.get(key, SHOWN_FOR_MS);
    if (held) {
      const fresh = this.now() - held.at < JUST_FETCHED_MS;
      const latest = fresh ? Promise.resolve(held.candles) : this.topUp(req, held.candles, signal);
      return { early: Promise.resolve(held.candles), latest };
    }
    const latest = this.fetchOpened(req, signal);
    return { early: Promise.race([this.saved(key, SHOWN_FOR_MS), latest.then(() => null, () => null)]), latest };
  }

  keep(req: ChartRequest, candles: Candle[]) {
    const key = chartKey(req);
    if (this.confirmed.has(key) && !this.standIn(req)) {
      this.memory.put(key, candles);
    }
  }

  // False when the source had no room for background work, so the caller can try again later.
  async prefetch(req: ChartRequest): Promise<boolean> {
    if (isTicks(req.interval) || this.memory.has(chartKey(req), maxAge(req.interval)) || !(this.feed.supportsInterval?.(req.symbol, req.interval) ?? true)) {
      return true;
    }
    return this.fetch(req, true).then(
      () => true,
      (e) => feedErrorKind(e) !== 'busy',
    );
  }

  save(req: ChartRequest, candles: Candle[]) {
    const key = chartKey(req);
    if (candles.length && this.confirmed.has(key) && !this.standIn(req)) {
      void this.storage.save(key, { candles: candles.slice(-PAGE_SIZE), at: this.now() });
    }
  }

  private async saved(key: string, age: number) {
    const chart = await this.storage.read(key).catch(() => null);
    return chart && this.now() - chart.at <= age ? chart.candles : null;
  }

  forget(symbol: string) {
    const prefix = `${symbol}|`;
    this.memory.forget((key) => key.startsWith(prefix));
    for (const key of [...this.confirmed]) {
      if (key.startsWith(prefix)) {
        this.confirmed.delete(key);
      }
    }
  }

  private standIn(req: ChartRequest) {
    return !!this.feed.sourceNote?.(req.symbol);
  }

  private async fetch(req: ChartRequest, background = false, signal?: AbortSignal) {
    const key = chartKey(req);
    const request = { limit: PAGE_SIZE, regularHours: req.regularHours, dividends: req.dividends, background };
    if (this.standIn(req)) {
      return this.feed.fetchCandles(req.symbol, req.interval, { ...request, signal });
    }
    const candles = await this.memory.fetch(
      key,
      (shared) => this.feed.fetchCandles(req.symbol, req.interval, { ...request, signal: shared }),
      signal,
    );
    this.confirmed.add(key);
    this.save(req, candles);
    return candles;
  }

  private async topUp(req: ChartRequest, held: Candle[], signal?: AbortSignal) {
    const last = held[held.length - 1];
    const limit = Math.ceil((this.now() - last.time) / intervalMs(req.interval)) + 2;
    if (this.standIn(req) || isTicks(req.interval) || limit >= PAGE_SIZE) {
      return this.fetchOpened(req, signal);
    }
    const fresh = await this.feed.fetchCandles(req.symbol, req.interval, { limit, regularHours: req.regularHours, dividends: req.dividends, signal });
    const first = fresh[0];
    const key = chartKey(req);
    const stale = (!!req.dividends || this.now() - last.time > DAY_MS) && rescaled(held, fresh);
    if (stale) {
      this.memory.forget((k) => k === key);
    }
    if (stale || !first || first.time > last.time) {
      return this.fetchOpened(req, signal);
    }
    const joined = held.filter((c) => c.time < first.time).concat(fresh);
    this.memory.put(key, joined);
    this.confirmed.add(key);
    return joined;
  }

  private async fetchOpened(req: ChartRequest, signal?: AbortSignal) {
    try {
      return await this.fetch(req, false, signal);
    } catch (e) {
      if (feedErrorKind(e) !== 'busy') {
        throw e;
      }
      return this.fetch(req, false, signal);
    }
  }
}
