import { periodStart, UTC_CALENDAR } from './intervals.ts';
import { evaluate, formatFormula, parseFormula, spreadId, spreadOf, type Node, type Spread } from './spreadFormula.ts';
import { parseSymbol, SPREAD_EXCHANGE, type SymbolInfo } from './symbols.ts';
import { FeedError, type Candle, type CandleRequest, type ConnectionState, type DataFeed, type Interval, type Ticker } from './types.ts';

// The bar each leg's candle falls in. Markets stamp the same period differently (a stock's day starts at midnight New
// York time, a crypto day at midnight UTC), so legs are matched by period rather than exact time.
// Readings of an ambiguous formula listed at most.
const MAX_READINGS = 8;

const periodKey = (time: number, interval: Interval) => periodStart(time, interval, UTC_CALENDAR);

function combine(root: Node, parts: readonly Candle[], time: number): Candle | null {
  const pick = (f: (c: Candle) => number) => evaluate(root, parts.map(f));
  const open = pick((c) => c.open);
  const close = pick((c) => c.close);
  // With division or subtraction the formula's extreme needn't come from the legs' highs, so all four are tried.
  const points = [open, close, pick((c) => c.high), pick((c) => c.low)];
  if (!points.every(Number.isFinite)) {
    return null;
  }
  return { time, open, high: Math.max(...points), low: Math.min(...points), close, volume: 0 };
}

// Bars where every leg traded, as the formula's values.
export function combineSeries(spread: Spread, series: readonly Candle[][], interval: Interval): Candle[] {
  const byPeriod = series.map((list) => new Map(list.map((c) => [periodKey(c.time, interval), c])));
  const out: Candle[] = [];
  for (const first of series[0]) {
    const key = periodKey(first.time, interval);
    const parts = byPeriod.map((m) => m.get(key));
    if (parts.some((p) => !p)) {
      continue;
    }
    const bar = combine(spread.root, parts as Candle[], first.time);
    if (bar) {
      out.push(bar);
    }
  }
  return out;
}

const flat = (c: Candle, time: number): Candle => ({ time, open: c.close, high: c.close, low: c.close, close: c.close, volume: 0 });

// What a formula needs of the feed for ordinary symbols; the server's alert feed has only bars.
type LegFeed = Pick<DataFeed, 'fetchCandles' | 'subscribeCandles'> & Partial<DataFeed>;

// Charts formulas over other symbols, getting each leg from `legs`, the feed for ordinary symbols.
export class SpreadFeed implements DataFeed {
  private readonly legsFeed: () => LegFeed;

  constructor(legs: () => LegFeed) {
    this.legsFeed = legs;
  }

  private spread(symbol: string) {
    const spread = spreadOf(symbol);
    if (!spread) {
      throw new FeedError('not-found', `${symbol} isn’t a formula tickr can chart.`);
    }
    return spread;
  }

  async fetchCandles(symbol: string, interval: Interval, opts: CandleRequest = {}) {
    const spread = this.spread(symbol);
    const series = await Promise.all(spread.legs.map((leg) => this.legsFeed().fetchCandles(leg, interval, opts)));
    return combineSeries(spread, series, interval);
  }

  supportsInterval(symbol: string, interval: Interval) {
    const spread = spreadOf(symbol);
    return !!spread && spread.legs.every((leg) => this.legsFeed().supportsInterval?.(leg, interval) ?? true);
  }

  // A formula over one market keeps its sessions and clock; mixed markets go by UTC around the clock.
  private sameMarket(symbol: string) {
    const legs = spreadOf(symbol)?.legs ?? [];
    const markets = new Set(legs.map((leg) => parseSymbol(leg).market));
    return markets.size === 1 ? legs[0] : null;
  }

  exchangeZone(symbol: string) {
    const leg = this.sameMarket(symbol);
    return leg ? (this.legsFeed().exchangeZone?.(leg) ?? 'utc') : 'utc';
  }

  sessions(symbol: string, from: number, to: number) {
    const leg = this.sameMarket(symbol);
    const feed = this.legsFeed();
    return leg && feed.sessions ? feed.sessions(leg, from, to) : Promise.resolve(null);
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    _seed?: Candle,
    request?: Pick<CandleRequest, 'regularHours'>,
  ) {
    const spread = this.spread(symbol);
    const feed = this.legsFeed();
    const latest: (Candle | undefined)[] = spread.legs.map(() => undefined);
    const states: ConnectionState[] = spread.legs.map(() => 'connecting');
    let stopped = false;
    const emit = () => {
      if (latest.some((c) => !c)) {
        return;
      }
      const keys = latest.map((c) => periodKey(c!.time, interval));
      const newest = keys.indexOf(Math.max(...keys));
      // A leg that hasn't traded in the newest bar yet counts at its last price.
      const parts = latest.map((c, i) => (keys[i] === keys[newest] ? c! : flat(c!, c!.time)));
      const bar = combine(spread.root, parts, latest[newest]!.time);
      if (bar) {
        onCandle(bar);
      }
    };
    const stops = spread.legs.map((leg, i) =>
      feed.subscribeCandles(
        leg,
        interval,
        (c) => {
          latest[i] = c;
          emit();
        },
        (s) => {
          states[i] = s;
          onState?.(states.includes('closed') ? 'closed' : states.includes('connecting') ? 'connecting' : 'open');
        },
        undefined,
        request,
      ),
    );
    // A leg whose market is shut sends nothing live, so each starts from its latest bar.
    for (const [i, leg] of spread.legs.entries()) {
      void feed
        .fetchCandles(leg, interval, { limit: 1, regularHours: request?.regularHours })
        .then((rows) => {
          if (stopped || latest[i] || !rows.length) {
            return;
          }
          latest[i] = rows[rows.length - 1];
          emit();
        })
        .catch(() => {});
    }
    return () => {
      stopped = true;
      stops.forEach((stop) => stop());
    };
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    const spreads = symbols.flatMap((id) => {
      const spread = spreadOf(id);
      return spread ? [{ id, spread }] : [];
    });
    const legs = [...new Set(spreads.flatMap((s) => s.spread.legs))];
    const feed = this.legsFeed();
    if (!legs.length || !feed.subscribeTickers) {
      return () => {};
    }
    const last = new Map<string, Ticker>();
    return feed.subscribeTickers(legs, (t) => {
      last.set(t.symbol, t);
      for (const { id, spread } of spreads) {
        if (!spread.legs.includes(t.symbol)) {
          continue;
        }
        const ticks = spread.legs.map((leg) => last.get(leg));
        if (ticks.some((x) => !x)) {
          continue;
        }
        const price = evaluate(spread.root, ticks.map((x) => x!.price));
        const before = evaluate(spread.root, ticks.map((x) => x!.price - x!.change));
        if (!Number.isFinite(price) || !Number.isFinite(before)) {
          continue;
        }
        const change = price - before;
        onTick({ symbol: id, price, change, changePct: before ? (change / Math.abs(before)) * 100 : 0 });
      }
    });
  }

  // A query with an operator becomes a formula. A bare ticker more than one market lists (GOLD: the metal, and Barrick
  // Gold's stock) gives one result per reading, those keeping to one kind of market first, so the choice is the user's.
  async searchSymbols(query: string): Promise<SymbolInfo[]> {
    if (!/[-+*/()]/.test(query)) {
      return [];
    }
    const spread = parseFormula(query);
    if (!spread) {
      return [];
    }
    const readings = await Promise.all(
      spread.legs.map(async (leg): Promise<SymbolInfo[]> => {
        if (leg.includes(':')) {
          return [{ id: leg, ...parseSymbol(leg) }];
        }
        const found = (await this.legsFeed().searchSymbols?.(leg).catch(() => [])) ?? [];
        const plain = found.filter((s) => s.market !== 'spread');
        const exact = plain.filter((s) => s.ticker === leg || s.alias === leg);
        return exact.length ? exact : plain.slice(0, 1);
      }),
    );
    if (readings.some((r) => r.length === 0)) {
      return [];
    }
    let combos: SymbolInfo[][] = [[]];
    for (const options of readings) {
      combos = combos.flatMap((c) => options.map((o) => [...c, o])).slice(0, MAX_READINGS);
    }
    const mixed = (c: SymbolInfo[]) => new Set(c.map((l) => l.market)).size;
    combos.sort((a, b) => mixed(a) - mixed(b));
    const many = combos.length > 1;
    return combos.map((legs) => {
      const id = spreadId({ legs: legs.map((l) => l.id), root: spread.root });
      const describe = (leg: string) => {
        const info = legs.find((l) => l.id === leg)!;
        return `${info.name?.split(' · ')[0] ?? info.ticker} (${info.exchange})`;
      };
      const name = many ? formatFormula({ legs: legs.map((l) => l.id), root: spread.root }, describe) : 'Formula of symbols';
      return { id, ticker: parseSymbol(id).ticker, exchange: SPREAD_EXCHANGE, market: 'spread', name };
    });
  }
}
