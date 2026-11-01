import { indexEtf, indexFred, indexMonthly, indexPerp, indexSource, marketZone, searchIndices } from './indices.ts';
import { intervalUnit } from './intervals.ts';
import { isIntraday } from './regularHours.ts';
import type { SymbolInfo } from './symbols.ts';
import {
  FeedError,
  type Candle,
  type CandleRequest,
  type ConnectionState,
  type DataFeed,
  type Interval,
  type SourceChange,
  type Ticker,
} from './types.ts';

export const scaleCandle = (c: Candle, k: number): Candle => ({
  time: c.time,
  open: c.open * k,
  high: c.high * k,
  low: c.low * k,
  close: c.close * k,
  volume: c.volume,
});

const scaleTicker = (t: Ticker, symbol: string, k: number): Ticker => ({
  ...t,
  symbol,
  price: t.price * k,
  change: t.change * k,
  regularClose: t.regularClose === undefined ? undefined : t.regularClose * k,
});

// ETF-based indices are the ETF's bars and quotes scaled up to index points. On daily and longer bars, a symbol with
// both a perp and a daily series shows the perp's bars and reaches back into the series before the perp listed.
export class IndexFeed implements DataFeed {
  private readonly perps: DataFeed;
  private readonly stocks: DataFeed | null;
  private readonly rates: DataFeed | null;

  constructor(perps: DataFeed, stocks: DataFeed | null, rates: DataFeed | null = null) {
    this.perps = perps;
    this.stocks = stocks;
    this.rates = rates;
  }

  private direct(symbol: string) {
    if (indexPerp(symbol) || !indexFred(symbol)) {
      return this.perps;
    }
    return this.ratesFeed();
  }

  private ratesFeed() {
    if (!this.rates) {
      throw new FeedError('unavailable', 'Daily rates need tickr’s server.');
    }
    return this.rates;
  }

  // Where the perp's bars start, once they have a daily series before them. The two are different instruments, so their
  // prices can differ there, and a chart says so rather than adjusting either.
  async sourceChange(symbol: string): Promise<SourceChange | null> {
    if (!indexPerp(symbol) || !indexFred(symbol) || !this.rates) {
      return null;
    }
    const [perp, daily] = await Promise.all([this.perps.fetchCandles(symbol, '1d', { limit: 1000 }), this.rates.fetchCandles(symbol, '1d', { limit: 1 }).catch(() => null)]);
    const time = perp[0]?.time;
    if (time === undefined || daily?.length === 0) {
      return null;
    }
    if (!daily) {
      return { time, lines: ['Older history is missing', `${indexSource(symbol)} isn’t answering, so this chart starts here for now.`] };
    }
    return { time, lines: ['The data source changes here', `${indexSource(symbol)} closes before, perp prices after. The two can differ.`] };
  }

  private async withHistory(symbol: string, interval: Interval, opts: CandleRequest = {}) {
    const [perpBars, older] = await Promise.allSettled([
      this.perps.fetchCandles(symbol, interval, opts),
      this.rates ? this.rates.fetchCandles(symbol, interval, opts) : [],
    ]);
    if (perpBars.status === 'rejected') {
      throw perpBars.reason;
    }
    const perp = perpBars.value;
    // The perp's own bars are worth showing without the older series; sourceChange marks where they begin.
    if (older.status === 'rejected' && !perp.length) {
      throw older.reason;
    }
    const daily = older.status === 'fulfilled' ? older.value : [];
    const first = perp[0]?.time ?? Infinity;
    const rows = [...daily.filter((c) => c.time < first), ...perp];
    return opts.limit === undefined ? rows : rows.slice(-opts.limit);
  }

  private stocksFeed() {
    if (!this.stocks) {
      throw new FeedError('unavailable', 'This index is built from an ETF and needs US stock data.');
    }
    return this.stocks;
  }

  async fetchCandles(symbol: string, interval: Interval, opts?: CandleRequest) {
    const etf = indexEtf(symbol);
    if (indexPerp(symbol) && indexFred(symbol) && !isIntraday(interval)) {
      return this.withHistory(symbol, interval, opts);
    }
    if (!etf) {
      return this.direct(symbol).fetchCandles(symbol, interval, opts);
    }
    const rows = await this.stocksFeed().fetchCandles(etf.symbol, interval, opts);
    return rows.map((c) => scaleCandle(c, etf.scale));
  }

  supportsInterval(symbol: string, interval: Interval) {
    if (indexMonthly(symbol) && intervalUnit(interval) !== 'M') {
      return false;
    }
    const etf = indexEtf(symbol);
    const feed = etf ? this.stocks : indexPerp(symbol) || !indexFred(symbol) ? this.perps : this.rates;
    return feed?.supportsInterval?.(etf?.symbol ?? symbol, interval) ?? true;
  }

  sessions(symbol: string, from: number, to: number) {
    const etf = indexEtf(symbol);
    if (etf) {
      return this.stocks?.sessions?.(etf.symbol, from, to) ?? Promise.resolve(null);
    }
    return this.perps.sessions?.(symbol, from, to) ?? Promise.resolve(null);
  }

  exchangeZone(symbol: string) {
    return marketZone(symbol);
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
    request?: Pick<CandleRequest, 'regularHours'>,
  ) {
    const etf = indexEtf(symbol);
    if (!etf) {
      return this.direct(symbol).subscribeCandles(symbol, interval, onCandle, onState, seed, request);
    }
    if (!this.stocks) {
      return () => {};
    }
    return this.stocks.subscribeCandles(
      etf.symbol,
      interval,
      (c) => onCandle(scaleCandle(c, etf.scale)),
      onState,
      seed && scaleCandle(seed, 1 / etf.scale),
      request,
    );
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    const perps = symbols.filter((s) => !indexEtf(s) && (indexPerp(s) || !indexFred(s)));
    const rates = symbols.filter((s) => !indexPerp(s) && indexFred(s));
    const etfs = new Map<string, { id: string; scale: number }>();
    for (const id of symbols) {
      const etf = indexEtf(id);
      if (etf) {
        etfs.set(etf.symbol, { id, scale: etf.scale });
      }
    }
    const stops = [this.perps.subscribeTickers(perps, onTick)];
    if (rates.length && this.rates) {
      stops.push(this.rates.subscribeTickers(rates, onTick));
    }
    if (etfs.size && this.stocks) {
      stops.push(
        this.stocks.subscribeTickers([...etfs.keys()], (t) => {
          const index = etfs.get(t.symbol);
          if (index) {
            onTick(scaleTicker(t, index.id, index.scale));
          }
        }),
      );
    }
    return () => stops.forEach((stop) => stop());
  }

  async searchSymbols(query: string): Promise<SymbolInfo[]> {
    return searchIndices(query);
  }
}
