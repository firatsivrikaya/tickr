import { indexEtf, indexFred, marketZone, searchIndices } from './indices.ts';
import type { SymbolInfo } from './symbols.ts';
import {
  FeedError,
  type Candle,
  type CandleRequest,
  type ConnectionState,
  type DataFeed,
  type Interval,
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

export const scaleTicker = (t: Ticker, symbol: string, k: number): Ticker => ({
  ...t,
  symbol,
  price: t.price * k,
  change: t.change * k,
  regularClose: t.regularClose === undefined ? undefined : t.regularClose * k,
});

// Index symbols: perp-backed ones go to the perp feed, ETF-based ones are the ETF's bars and quotes from the US
// stocks feed, scaled up to index points.
export class IndexFeed implements DataFeed {
  private readonly perps: DataFeed;
  private readonly stocks: DataFeed | null;
  private readonly rates: DataFeed | null;

  constructor(perps: DataFeed, stocks: DataFeed | null, rates: DataFeed | null = null) {
    this.perps = perps;
    this.stocks = stocks;
    this.rates = rates;
  }

  // The feed behind a symbol that isn't ETF-based: daily rates or perps.
  private direct(symbol: string) {
    if (!indexFred(symbol)) return this.perps;
    if (!this.rates) throw new FeedError('unavailable', 'Daily rates need tickr’s server.');
    return this.rates;
  }

  private stocksFeed() {
    if (!this.stocks) throw new FeedError('unavailable', 'This index is built from an ETF and needs US stock data.');
    return this.stocks;
  }

  async fetchCandles(symbol: string, interval: Interval, opts?: CandleRequest) {
    const etf = indexEtf(symbol);
    if (!etf) return this.direct(symbol).fetchCandles(symbol, interval, opts);
    const rows = await this.stocksFeed().fetchCandles(etf.symbol, interval, opts);
    return rows.map((c) => scaleCandle(c, etf.scale));
  }

  supportsInterval(symbol: string, interval: Interval) {
    const etf = indexEtf(symbol);
    const feed = etf ? this.stocks : indexFred(symbol) ? this.rates : this.perps;
    return feed?.supportsInterval?.(etf?.symbol ?? symbol, interval) ?? true;
  }

  sessions(symbol: string, from: number, to: number) {
    const etf = indexEtf(symbol);
    return (etf && this.stocks?.sessions?.(etf.symbol, from, to)) || Promise.resolve(null);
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
    if (!etf) return this.direct(symbol).subscribeCandles(symbol, interval, onCandle, onState, seed, request);
    if (!this.stocks) return () => {};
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
    const perps = symbols.filter((s) => !indexEtf(s) && !indexFred(s));
    const rates = symbols.filter((s) => indexFred(s));
    const etfs = new Map<string, { id: string; scale: number }>();
    for (const id of symbols) {
      const etf = indexEtf(id);
      if (etf) etfs.set(etf.symbol, { id, scale: etf.scale });
    }
    const stops = [this.perps.subscribeTickers(perps, onTick)];
    if (rates.length && this.rates) stops.push(this.rates.subscribeTickers(rates, onTick));
    if (etfs.size && this.stocks) {
      stops.push(
        this.stocks.subscribeTickers([...etfs.keys()], (t) => {
          const index = etfs.get(t.symbol);
          if (index) onTick(scaleTicker(t, index.id, index.scale));
        }),
      );
    }
    return () => stops.forEach((stop) => stop());
  }

  async searchSymbols(query: string): Promise<SymbolInfo[]> {
    return searchIndices(query);
  }
}
