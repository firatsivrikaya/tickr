import { periodStart, UTC_CALENDAR } from './intervals.ts';
import { FeedError, type ConnectionState, type Footprint, type Interval } from './types.ts';

export interface AggTrade {
  // Aggregate trade id, consecutive per pair.
  a: number;
  p: string;
  q: string;
  T: number;
  // The buyer was the maker, so the seller took liquidity.
  m: boolean;
}

export interface FootprintDeps {
  fetch: (url: string) => Promise<Response>;
  stream: (name: string, onMessage: (t: AggTrade) => void, onState?: (s: ConnectionState) => void) => () => void;
  rest: string;
  // Pages of trades to fetch going back from now; the venue's request budget sets it.
  pages?: number;
  maxBars?: number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
}

const PAGE = 1000;
const MAX_PAGES = 150;
// Every level of a bar costs memory, so a chart left open for days keeps only the newest bars; older ones draw as
// candles. Far more than a footprint shows at once, since its cells need wide bars.
const MAX_BARS = 5000;
// Pages fetched at once while going back; a full backfill still spends a fraction of the venue's weight budget.
const PARALLEL = 8;
// A longer gap in the live stream, after a long disconnect, starts the footprint over instead.
const MAX_GAP_PAGES = 20;
const EMIT_MS = 250;
const RETRY_MS = 5000;

// The decimal places of the finest price in a page: the pair's tick size, near enough.
export function tickOf(trades: AggTrade[]) {
  let places = 0;
  for (const t of trades) {
    const dot = t.p.indexOf('.');
    if (dot < 0) {
      continue;
    }
    let end = t.p.length;
    while (end > dot + 1 && t.p[end - 1] === '0') {
      end--;
    }
    places = Math.max(places, end - dot - 1);
  }
  return 10 ** -places;
}

// About a hundred-thousandth of the price, rounded down to 1, 2 or 5 times a power of ten, and never finer than a tick.
export function levelStep(price: number, tick: number) {
  const target = price * 1e-5;
  const power = 10 ** Math.floor(Math.log10(target));
  const nice = target / power >= 5 ? 5 * power : target / power >= 2 ? 2 * power : power;
  return Math.max(tick, Number(nice.toPrecision(1)));
}

// Every trade of a pair summed into price levels per bar: pages of recent trades back to `since` (or as many pages as
// the budget allows), then the live trade stream. Trades are counted once each by their consecutive ids, and a gap in
// the stream after a reconnect is fetched.
export function startFootprint(
  deps: FootprintDeps,
  pair: string,
  interval: Interval,
  since: number,
  onChange: (f: Footprint) => void,
  onState?: (s: ConnectionState) => void,
) {
  const later = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = deps.clearTimeout ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const fp: Footprint = { step: 0, bars: new Map(), from: Infinity, start: Infinity, loading: true };
  let closed = false;
  let ready = false;
  let buffered: AggTrade[] = [];
  let newest = -1;
  let oldest = Infinity;
  let oldestTime = Infinity;
  let emitTimer: unknown = null;
  let retryTimer: unknown = null;
  let generation = 0;
  const maxBars = deps.maxBars ?? MAX_BARS;

  const get = async (params: Record<string, number>) => {
    const query = new URLSearchParams({ symbol: pair });
    for (const [k, v] of Object.entries(params)) {
      query.set(k, String(v));
    }
    const res = await deps.fetch(`${deps.rest}/aggTrades?${query}`);
    if (!res.ok) {
      throw new FeedError(res.status === 429 || res.status === 418 ? 'busy' : 'unavailable', `Binance: HTTP ${res.status}`);
    }
    return (await res.json()) as AggTrade[];
  };

  const add = (t: AggTrade) => {
    const bar = periodStart(t.T, interval, UTC_CALENDAR);
    let levels = fp.bars.get(bar);
    if (!levels) {
      levels = new Map();
      fp.bars.set(bar, levels);
      if (fp.bars.size > maxBars * 1.1) {
        prune();
      }
    }
    const level = Math.round(+t.p / fp.step);
    let cell = levels.get(level);
    if (!cell) {
      cell = [0, 0];
      levels.set(level, cell);
    }
    cell[t.m ? 1 : 0] += +t.q;
  };

  const prune = () => {
    const times = [...fp.bars.keys()].sort((a, b) => a - b);
    const dropped = times.slice(0, times.length - maxBars);
    for (const time of dropped) {
      fp.bars.delete(time);
    }
    fp.from = Math.max(fp.from, dropped[dropped.length - 1]);
  };

  const emit = () => {
    if (emitTimer === null) {
      emitTimer = later(() => {
        emitTimer = null;
        if (!closed) {
          onChange(fp);
        }
      }, EMIT_MS);
    }
  };

  const reachedBack = (trades: AggTrade[]) => {
    if (trades.length === 0) {
      return;
    }
    oldest = trades[0].a;
    oldestTime = trades[0].T;
    fp.from = oldest === 0 ? -Infinity : periodStart(oldestTime, interval, UTC_CALENDAR);
    fp.start = oldest === 0 ? -Infinity : oldestTime;
  };

  const fillGap = async (from: number, to: number, gen: number) => {
    let next = from;
    for (let pages = 0; next < to; pages++) {
      if (pages === MAX_GAP_PAGES) {
        return restart();
      }
      const page = await get({ fromId: next, limit: Math.min(PAGE, to - next) }).catch(() => null);
      if (closed || gen !== generation) {
        return;
      }
      if (!page?.length) {
        return restart();
      }
      for (const t of page) {
        if (t.a < to) {
          add(t);
        }
      }
      next = page[page.length - 1].a + 1;
      emit();
    }
  };

  const live = (t: AggTrade) => {
    if (t.a <= newest) {
      return;
    }
    if (t.a > newest + 1) {
      void fillGap(newest + 1, t.a, generation);
    }
    add(t);
    newest = t.a;
    emit();
  };

  const budget = deps.pages ?? MAX_PAGES;
  const backfill = async (gen: number) => {
    let pages = 0;
    while (oldest > 0 && pages < budget && oldestTime >= since && fp.bars.size < maxBars) {
      const requests: Promise<AggTrade[]>[] = [];
      let hi = oldest;
      for (let k = 0; k < PARALLEL && pages < budget && hi > 0; k++, pages++) {
        const lo = Math.max(0, hi - PAGE);
        requests.push(get({ fromId: lo, limit: hi - lo }));
        hi = lo;
      }
      const results = await Promise.all(requests).catch(() => null);
      if (closed || gen !== generation) {
        return;
      }
      if (!results) {
        break;
      }
      for (const page of results) {
        page.forEach(add);
      }
      reachedBack(results[results.length - 1]);
      emit();
    }
    fp.loading = false;
    emit();
  };

  const init = async () => {
    const gen = generation;
    try {
      const page = await get({ limit: PAGE });
      if (closed || gen !== generation) {
        return;
      }
      const last = page[page.length - 1];
      fp.step = levelStep(last ? +last.p : 1, tickOf(page));
      page.forEach(add);
      newest = last ? last.a : -1;
      reachedBack(page);
      if (!last) {
        fp.from = -Infinity;
        fp.start = -Infinity;
      }
      ready = true;
      const waiting = buffered;
      buffered = [];
      waiting.forEach(live);
      onChange(fp);
      await backfill(gen);
    } catch {
      if (closed || gen !== generation) {
        return;
      }
      onState?.('closed');
      retryTimer = later(() => void init(), RETRY_MS);
    }
  };

  const restart = () => {
    generation++;
    fp.bars = new Map();
    fp.from = Infinity;
    fp.start = Infinity;
    fp.loading = true;
    ready = false;
    buffered = [];
    newest = -1;
    oldest = Infinity;
    oldestTime = Infinity;
    onChange(fp);
    void init();
  };

  const unsubscribe = deps.stream(
    `${pair.toLowerCase()}@aggTrade`,
    (t) => {
      if (ready) {
        live(t);
      } else {
        buffered.push(t);
      }
    },
    onState,
  );
  void init();

  return () => {
    closed = true;
    cancel(emitTimer);
    cancel(retryTimer);
    unsubscribe();
  };
}
