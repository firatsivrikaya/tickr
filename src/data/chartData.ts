import { CandleCache, type CachedCandles } from './candleCache';
import { intervalMs, type Interval } from './intervals';
import { readCharts, saveCharts } from './savedCharts';
import { feedErrorKind, type Candle, type DataFeed } from './types';

export interface ChartRequest {
  symbol: string;
  interval: Interval;
  regularHours: boolean;
}

export interface ChartStorage {
  read(): Promise<Map<string, CachedCandles>>;
  save(charts: Map<string, CachedCandles>): Promise<void>;
}

export const PAGE_SIZE = 1000;
const DAY_MS = 86_400_000;
// A chart fetched this recently, by a prefetch most likely, is used as it is rather than fetched again.
const JUST_FETCHED_MS = 10_000;

export const chartKey = (r: ChartRequest) => `${r.symbol}|${r.interval}|${r.regularHours ? 'regular' : 'extended'}`;

// How long a chart's bars are worth showing while its newest ones load: a hundred bars, a day at most.
const maxAge = (interval: Interval) => Math.min(intervalMs(interval) * 100, DAY_MS);

// Where a chart's bars come from: memory for charts seen or prefetched on this visit, the browser's storage for the
// ones open on the last visit, and the source for the newest bars. Only bars the source confirmed on this visit are
// held in memory or saved again as current, so nothing the source has since dropped outlives one more visit. Bars
// from a stand-in source (a backup while the usual one is down) are shown but neither held nor saved.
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

  // `early` is a chart to show at once, if there is one, and `latest` the newest page from the source. Storage is quick
  // but not guaranteed to be, so the chart saved on the last visit is early only if it comes before the source.
  // `signal` gives the chart up, such as when it switches to another symbol before its bars arrive.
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

  // The chart as it was left, so going back to it paints at once.
  keep(req: ChartRequest, candles: Candle[]) {
    const key = chartKey(req);
    if (this.confirmed.has(key) && !this.standIn(req)) {
      this.memory.put(key, candles);
    }
  }

  async prefetch(req: ChartRequest) {
    if (this.memory.has(chartKey(req), maxAge(req.interval)) || !(this.feed.supportsInterval?.(req.symbol, req.interval) ?? true)) {
      return;
    }
    await this.fetch(req, true).catch(() => {});
  }

  // The open charts, for the next visit to start with. One the source hasn't confirmed yet keeps what was stored for
  // it, with its age.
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

  // A symbol's source changed: what is held for it came from the other one.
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
    const request = { limit: PAGE_SIZE, regularHours: req.regularHours, background };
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
    if (this.standIn(req) || limit >= PAGE_SIZE) {
      return this.fetchOpened(req, signal);
    }
    const fresh = await this.feed.fetchCandles(req.symbol, req.interval, { limit, regularHours: req.regularHours, signal });
    const first = fresh[0];
    if (!first || first.time > last.time) {
      return this.fetchOpened(req, signal);
    }
    const key = chartKey(req);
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
