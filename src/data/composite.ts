import { parseSymbol, type Market, type SymbolInfo } from './symbols';
import type { ScreenerListener, ScreenerMarket } from './screener';
import { isTicks } from './intervals';
import type {
  AppFeed,
  Candle,
  CandleRequest,
  ConnectionState,
  DataFeed,
  DerivativeKind,
  Footprint,
  Funding,
  Interval,
  Liquidation,
  LiveRequest,
  MarketExtras,
  LiveBook,
  OrderBook,
  Ticker,
} from './types';

export interface SearchOutcome {
  results: SymbolInfo[];
  markets: Market[];
  failed: Market[];
}

export class CompositeFeed implements AppFeed {
  constructor(
    private readonly feeds: Record<Market, DataFeed>,
    private readonly extras: Partial<Record<Market, MarketExtras>> = {},
    private readonly adjusted: Partial<Record<Market, DataFeed>> = {},
    private readonly ticks: Partial<Record<Market, DataFeed>> = {},
  ) {}

  private feedFor(symbol: string, dividends = false) {
    const { market } = parseSymbol(symbol);
    return (dividends && this.adjusted[market]) || this.feeds[market];
  }

  private barsFor(symbol: string, interval: Interval, dividends?: boolean) {
    return (isTicks(interval) && this.ticks[parseSymbol(symbol).market]) || this.feedFor(symbol, dividends);
  }

  private extrasFor(symbol: string): MarketExtras {
    return this.extras[parseSymbol(symbol).market] ?? {};
  }

  fetchCandles(symbol: string, interval: Interval, opts?: CandleRequest) {
    return this.barsFor(symbol, interval, opts?.dividends).fetchCandles(symbol, interval, opts);
  }

  exchangeZone(symbol: string) {
    return this.feedFor(symbol).exchangeZone?.(symbol) ?? 'utc';
  }

  sourceChange(symbol: string) {
    return this.feedFor(symbol).sourceChange?.(symbol) ?? Promise.resolve(null);
  }

  sessions(symbol: string, from: number, to: number) {
    const feed = this.feedFor(symbol);
    return feed.sessions ? feed.sessions(symbol, from, to) : Promise.resolve(null);
  }

  supportsInterval(symbol: string, interval: Interval) {
    return this.barsFor(symbol, interval).supportsInterval?.(symbol, interval) ?? true;
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
    request?: LiveRequest,
  ) {
    return this.barsFor(symbol, interval, request?.dividends).subscribeCandles(symbol, interval, onCandle, onState, seed, request);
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

  sourceNote(symbol: string) {
    return this.feedFor(symbol).sourceNote?.(symbol) ?? null;
  }

  onSourceChange(listener: () => void) {
    const stops = Object.values(this.feeds).map((f) => f.onSourceChange?.(listener) ?? (() => {}));
    return () => stops.forEach((stop) => stop());
  }

  screen(market: ScreenerMarket, onRows: ScreenerListener, onState?: (s: ConnectionState) => void) {
    return this.extras[market === 'perps' ? 'crypto' : market]?.screen?.(market, onRows, onState) ?? null;
  }

  fetchNews(symbol: string) {
    return this.extras.us?.fetchNews?.(symbol) ?? Promise.resolve([]);
  }

  fetchEvents(symbol: string) {
    return this.extrasFor(symbol).fetchEvents?.(symbol) ?? Promise.resolve([]);
  }

  stockTokens() {
    return this.extras.crypto?.stockTokens?.() ?? Promise.resolve([]);
  }

  async fetchFundamentalSummaries(symbols: string[]) {
    const stocks = symbols.filter((s) => parseSymbol(s).market === 'us');
    return stocks.length ? ((await this.extras.us?.fetchFundamentalSummaries?.(stocks)) ?? {}) : {};
  }

  async fetchSplits(symbols: string[]) {
    const stocks = symbols.filter((s) => parseSymbol(s).market === 'us');
    return stocks.length ? ((await this.extras.us?.fetchSplits?.(stocks)) ?? {}) : {};
  }

  footprint(symbol: string, interval: Interval, since: number, onChange: (f: Footprint) => void, onState?: (s: ConnectionState) => void) {
    return this.extrasFor(symbol).footprint?.(symbol, interval, since, onChange, onState) ?? null;
  }

  liquidations(symbol: string, onLiquidation: (l: Liquidation) => void) {
    return this.extrasFor(symbol).liquidations?.(symbol, onLiquidation) ?? null;
  }

  funding(symbol: string, onFunding: (f: Funding) => void) {
    return this.extrasFor(symbol).funding?.(symbol, onFunding) ?? null;
  }

  orderBook(symbol: string, onBook: (book: OrderBook) => void, live?: LiveBook) {
    return this.extrasFor(symbol).orderBook?.(symbol, onBook, live) ?? null;
  }

  fetchFundamentals(symbol: string) {
    return this.extrasFor(symbol).fetchFundamentals?.(symbol) ?? Promise.resolve([]);
  }

  fetchDerivatives(symbol: string, kind: DerivativeKind, interval: Interval, from: number, to: number) {
    return this.extrasFor(symbol).fetchDerivatives?.(symbol, kind, interval, from, to) ?? Promise.resolve([]);
  }

  searchMarket(market: Market, query: string) {
    return this.feeds[market].searchSymbols(query);
  }

  async searchSymbols(query: string): Promise<SymbolInfo[]> {
    return (await this.searchAll(query)).results;
  }

  async searchAll(query: string): Promise<SearchOutcome> {
    const markets = Object.keys(this.feeds) as Market[];
    const settled = await Promise.allSettled(markets.map((m) => this.feeds[m].searchSymbols(query)));
    const found = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    const q = query.trim().toUpperCase();
    const exact = (s: SymbolInfo) => s.ticker === q || s.alias === q;
    const rank = (s: SymbolInfo) =>
      exact(s) ? (s.market === 'index' ? 0 : 1) : s.market === 'index' ? 2 : s.ticker.startsWith(q) ? 3 : 4;
    return {
      results: found.sort((a, b) => rank(a) - rank(b)),
      markets,
      failed: markets.filter((_, i) => settled[i].status === 'rejected'),
    };
  }
}
