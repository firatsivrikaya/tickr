import type { AggTrade, FootprintDeps } from './binanceFootprint';
import { intervalCount } from './intervals';
import { FeedError, type Candle, type CandleRequest, type ConnectionState, type DataFeed, type Interval } from './types';

// Binance's aggregate trade also names the first and last of the trades it stands for, all at one price and moment.
export type CountedTrade = AggTrade & { f: number; l: number };

export interface TradeSource extends Pick<FootprintDeps, 'fetch' | 'rest'> {
  pair: string;
  stream: (name: string, onMessage: (t: CountedTrade) => void, onState?: (s: ConnectionState) => void) => () => void;
}

export interface TickBar {
  // The bar's trades are numbers index * count up to the next bar's.
  index: number;
  candle: Candle;
}

interface Edge {
  // The aggregate holding the bar's first trade.
  agg: number;
  bar: TickBar;
}

const PAGE = 1000;
const PARALLEL = 8;
// What one request for bars may spend: 9 on opening shows a chart in well under a second, and scrolling asks for more.
const MAX_PAGES = 9;
const MAX_GAP_PAGES = 40;

// Bars are cut at trade numbers divisible by `count`, so the same trades always make the same bars. An aggregate across
// a cut gives each bar its share of the quantity, as Binance doesn't say how it was split between the trades.
export function addTrade(bars: TickBar[], t: CountedTrade, count: number) {
  const price = +t.p;
  const perTrade = +t.q / (t.l - t.f + 1);
  for (let index = Math.floor(t.f / count); index * count <= t.l; index++) {
    const trades = Math.min(t.l, (index + 1) * count - 1) - Math.max(t.f, index * count) + 1;
    const quantity = perTrade * trades;
    const bought = t.m ? 0 : quantity;
    const last = bars[bars.length - 1];
    if (last?.index === index) {
      const c = last.candle;
      c.high = Math.max(c.high, price);
      c.low = Math.min(c.low, price);
      c.close = price;
      c.volume += quantity;
      c.buyVolume! += bought;
      continue;
    }
    // Several bars can start within a millisecond, and the chart tells bars apart by their time.
    const time = Math.max(t.T, (last?.candle.time ?? 0) + 1);
    bars.push({ index, candle: { time, open: price, high: price, low: price, close: price, volume: quantity, buyVolume: bought } });
  }
}

export class TickFeed implements DataFeed {
  // Where the bars before each one handed out carry on, by that bar's time.
  private readonly starts = new Map<string, Map<number, Edge>>();
  private readonly tails = new Map<string, Edge>();

  constructor(private readonly sourceOf: (symbol: string) => TradeSource) {}

  async fetchCandles(symbol: string, interval: Interval, { endTime, limit = PAGE, signal }: CandleRequest = {}) {
    const count = intervalCount(interval);
    const key = `${symbol}|${interval}`;
    const source = this.sourceOf(symbol);
    const starts = this.starts.get(key) ?? new Map<number, Edge>();
    this.starts.set(key, starts);
    const before = endTime === undefined ? undefined : starts.get(endTime + 1);
    if (endTime !== undefined && !before) {
      return [];
    }
    let trades = before ? await aggregates(source, Math.max(0, before.agg + 1 - PAGE), before.agg + 1, signal) : await newest(source, signal);
    const end = before ? before.bar.index : Infinity;
    let pages = 1;
    while (trades.length && trades[0].a > 0 && pages < MAX_PAGES) {
      const reached = Math.min(end * count, trades[trades.length - 1].l);
      const missing = limit * count - (reached - trades[0].f);
      if (missing <= 0) {
        break;
      }
      const perPage = Math.max(1, ((trades[trades.length - 1].l - trades[0].f) / trades.length) * PAGE);
      const wanted = Math.min(Math.ceil(missing / perPage), PARALLEL, MAX_PAGES - pages);
      const from = trades[0].a;
      const older = await Promise.all(
        Array.from({ length: wanted }, (_, k) => [Math.max(0, from - (wanted - k) * PAGE), from - (wanted - k - 1) * PAGE])
          .filter(([lo, hi]) => hi > lo)
          .map(([lo, hi]) => aggregates(source, lo, hi, signal)),
      );
      trades = older.flat().concat(trades);
      pages += wanted;
    }
    const bars: TickBar[] = [];
    for (const t of trades) {
      addTrade(bars, t, count);
    }
    if (bars.length && trades[0].a > 0 && trades[0].f % count !== 0) {
      bars.shift();
    }
    while (bars.length && bars[bars.length - 1].index >= end) {
      bars.pop();
    }
    for (let i = bars.length - 1, next = before?.bar.candle.time ?? Infinity; i >= 0; i--) {
      next = bars[i].candle.time = Math.min(bars[i].candle.time, next - 1);
    }
    const shown = bars.slice(-limit);
    const first = shown[0];
    const last = trades[trades.length - 1];
    if (first) {
      starts.set(first.candle.time, { agg: trades.find((t) => t.l >= first.index * count)!.a, bar: first });
      if (!before) {
        this.tails.set(key, { agg: last.a, bar: structuredClone(shown[shown.length - 1]) });
      }
    }
    return shown.map((b) => b.candle);
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
    request?: { onGap?(): void },
  ) {
    const count = intervalCount(interval);
    const source = this.sourceOf(symbol);
    const tail = this.tails.get(`${symbol}|${interval}`);
    let bar = tail && (!seed || seed.time === tail.bar.candle.time) ? structuredClone(tail.bar) : null;
    let next = bar ? tail!.agg + 1 : -1;
    let closed = false;
    let waiting: CountedTrade[] | null = null;

    const lost = () => {
      if (!closed) {
        closed = true;
        unsubscribe();
        request?.onGap?.();
      }
    };
    const add = (trades: CountedTrade[]) => {
      const bars = bar ? [bar] : [];
      for (const t of trades) {
        if (t.a >= next) {
          addTrade(bars, t, count);
          next = t.a + 1;
        }
      }
      bars.forEach((b) => onCandle({ ...b.candle }));
      bar = bars[bars.length - 1] ?? null;
    };
    const catchUp = async (to: number) => {
      for (let pages = 0; next < to; pages++) {
        const page = pages < MAX_GAP_PAGES ? await aggregates(source, next, Math.min(to, next + PAGE)).catch(() => []) : [];
        if (closed) {
          return;
        }
        if (!page.length) {
          return lost();
        }
        add(page);
      }
      const held = waiting ?? [];
      waiting = null;
      held.forEach(live);
    };
    const live = (t: CountedTrade) => {
      if (closed || t.a < next) {
        return;
      }
      if (waiting) {
        waiting.push(t);
      } else if (!bar) {
        lost();
      } else if (t.a > next) {
        waiting = [t];
        void catchUp(t.a);
      } else {
        add([t]);
      }
    };
    const unsubscribe = source.stream(`${source.pair.toLowerCase()}@aggTrade`, live, onState);
    return () => {
      closed = true;
      unsubscribe();
    };
  }

  subscribeTickers() {
    return () => {};
  }

  async searchSymbols() {
    return [];
  }
}

async function get(source: TradeSource, params: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const res = await source.fetch(`${source.rest}/aggTrades?symbol=${source.pair}&${params}`);
  if (!res.ok) {
    throw new FeedError(res.status === 429 || res.status === 418 ? 'busy' : res.status === 400 ? 'not-found' : 'unavailable', `Binance: HTTP ${res.status}`);
  }
  return (await res.json()) as CountedTrade[];
}

const newest = (source: TradeSource, signal?: AbortSignal) => get(source, `limit=${PAGE}`, signal);
const aggregates = (source: TradeSource, from: number, to: number, signal?: AbortSignal) =>
  get(source, `fromId=${from}&limit=${to - from}`, signal);
