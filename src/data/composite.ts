import { parseSymbol, type Market, type SymbolInfo } from './symbols';
import type { ScreenerListener } from './screener';
import type { Candle, CandleRequest, ConnectionState, DataFeed, Interval, Ticker } from './types';

export class CompositeFeed implements DataFeed {
  constructor(private readonly feeds: Record<Market, DataFeed>) {}

  private feedFor(symbol: string) {
    return this.feeds[parseSymbol(symbol).market];
  }

  fetchCandles(symbol: string, interval: Interval, opts?: CandleRequest) {
    return this.feedFor(symbol).fetchCandles(symbol, interval, opts);
  }

  exchangeZone(symbol: string) {
    return this.feedFor(symbol).exchangeZone?.(symbol) ?? 'utc';
  }

  sessions(symbol: string, from: number, to: number) {
    const feed = this.feedFor(symbol);
    return feed.sessions ? feed.sessions(symbol, from, to) : Promise.resolve(null);
  }

  supportsInterval(symbol: string, interval: Interval) {
    return this.feedFor(symbol).supportsInterval?.(symbol, interval) ?? true;
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
    request?: Pick<CandleRequest, 'regularHours'>,
  ) {
    return this.feedFor(symbol).subscribeCandles(symbol, interval, onCandle, onState, seed, request);
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    const byMarket = new Map<Market, string[]>();
    for (const s of symbols) {
      const market = parseSymbol(s).market;
      byMarket.set(market, [...(byMarket.get(market) ?? []), s]);
    }
    const subs = [...byMarket].map(([market, list]) => this.feeds[market].subscribeTickers(list, onTick));
    return () => subs.forEach((unsubscribe) => unsubscribe());
  }

  screen(market: Market, onRows: ScreenerListener, onState?: (s: ConnectionState) => void) {
    return this.feeds[market].screen?.(market, onRows, onState) ?? null;
  }

  async searchSymbols(query: string): Promise<SymbolInfo[]> {
    const results = await Promise.allSettled(Object.values(this.feeds).map((f) => f.searchSymbols(query)));
    const found = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    const q = query.trim().toUpperCase();
    const rank = (s: SymbolInfo) => (s.ticker === q ? 0 : s.ticker.startsWith(q) ? 1 : 2);
    return found.sort((a, b) => rank(a) - rank(b));
  }
}
