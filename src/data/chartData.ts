import { CandleCache, type CachedCandles } from './candleCache';
import { intervalMs, isTicks, type Interval } from './intervals';
import { readCharts, saveCharts } from './savedCharts';
import { feedErrorKind, type Candle, type DataFeed } from './types';

export interface ChartRequest {
  symbol: string;
  interval: Interval;
  regularHours: boolean;
  dividends?: boolean;
}

export interface ChartStorage {
  read(): Promise<Map<string, CachedCandles>>;
  save(charts: Map<string, CachedCandles>): Promise<void>;
}

export const PAGE_SIZE = 1000;
const DAY_MS = 86_400_000;
const JUST_FETCHED_MS = 10_000;

// A daily or monthly series (FRED's) asked for at an interval it doesn't have is read at one it has instead of not at all.
export const servedInterval = (feed: Pick<DataFeed, 'supportsInterval'>, symbol: string, interval: Interval) =>
  (feed.supportsInterval?.(symbol, interval) ?? true) ? interval : (['1d', '1M'] as const).find((i) => feed.supportsInterval?.(symbol, i));

export const chartKey = (r: ChartRequest) => `${r.symbol}|${r.interval}|${r.regularHours ? 'regular' : 'extended'}${r.dividends ? '|dividends' : ''}`;

// A dividend going ex since the bars were loaded lowers every price before it, which a bar both hold shows.
export const rescaled = (held: Candle[], fresh: Candle[]) =>
  !!fresh[0] && held.some((c) => c.time === fresh[0].time && Math.abs(c.close / fresh[0].close - 1) > 1e-5);

const maxAge = (interval: Interval) => Math.min(intervalMs(interval) * 100, DAY_MS);

// Only bars the source confirmed on this visit are held or saved as current, so nothing it has since dropped
// outlives one more visit. Bars from a stand-in source are shown but neither held nor saved.
export class ChartData {
  private readonly memory: CandleCache;
  private readonly confirmed = new Set<string>();
  private readonly stored: Promise<Map<string, CachedCandles>>;

  constructor(
    private readonly feed: Pick<DataFeed, 'fetchCandles' | 'supportsInterval' | 'sourceNote'>,
    private readonly storage: ChartStorage = { read: readCharts, save: saveCharts },
    private readonly now = () => Date.now(),
  ) {
    this.memory = new CandleCache(undefined, now);
    this.stored = storage.read().catch(() => new Map());
  }

  // Storage is quick but not guaranteed to be, so the chart saved on the last visit is early only if it comes before
  // the source.
  open(req: ChartRequest, signal?: AbortSignal): { early: Promise<Candle[] | null>; latest: Promise<Candle[]> } {
    const key = chartKey(req);
    const held = this.memory.get(key, maxAge(req.interval));
    if (held) {
      const fresh = this.now() - held.at < JUST_FETCHED_MS;
      const latest = fresh ? Promise.resolve(held.candles) : this.topUp(req, held.candles, signal);
      return { early: Promise.resolve(held.candles), latest };
    }
    const latest = this.fetchOpened(req, signal);
    return { early: Promise.race([this.saved(key, maxAge(req.interval)), latest.then(() => null, () => null)]), latest };
  }

  keep(req: ChartRequest, candles: Candle[]) {
    const key = chartKey(req);
    if (this.confirmed.has(key) && !this.standIn(req)) {
      this.memory.put(key, candles);
    }
  }

  async prefetch(req: ChartRequest) {
    if (isTicks(req.interval) || this.memory.has(chartKey(req), maxAge(req.interval)) || !(this.feed.supportsInterval?.(req.symbol, req.interval) ?? true)) {
      return;
    }
    await this.fetch(req, true).catch(() => {});
  }

  async save(charts: [ChartRequest, Candle[]][]) {
    const stored = await this.stored;
    const at = this.now();
    const saved = new Map<string, CachedCandles>();
    for (const [req, candles] of charts) {
      const key = chartKey(req);
      const kept = this.confirmed.has(key) && !this.standIn(req) ? { candles: candles.slice(-PAGE_SIZE), at } : stored.get(key);
      if (kept) {
        saved.set(key, kept);
      }
    }
    await this.storage.save(saved);
  }

  private async saved(key: string, age: number) {
    const chart = (await this.stored).get(key);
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
    return candles;
  }

  // Bars already held only need the ones after them: a short page reaching back past the last held bar, where a full
  // one cost US stocks nine upstream calls a switch. A page that falls short of it means a gap, so a full one follows.
  private async topUp(req: ChartRequest, held: Candle[], signal?: AbortSignal) {
    const last = held[held.length - 1];
    const limit = Math.ceil((this.now() - last.time) / intervalMs(req.interval)) + 2;
    if (this.standIn(req) || isTicks(req.interval) || limit >= PAGE_SIZE) {
      return this.fetchOpened(req, signal);
    }
    const fresh = await this.feed.fetchCandles(req.symbol, req.interval, { limit, regularHours: req.regularHours, dividends: req.dividends, signal });
    const first = fresh[0];
    const key = chartKey(req);
    const stale = !!req.dividends && rescaled(held, fresh);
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

  // Opening a chart can join a prefetch already on its way; if the source declined that one, ask again for real.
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
