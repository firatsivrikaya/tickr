import { parseSymbol, type Market, type SymbolInfo } from './symbols';
import type { ScreenerListener, ScreenerMarket } from './screener';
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
  LiveTrade,
  MarketExtras,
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
  ) {}

  private feedFor(symbol: string) {
    return this.feeds[parseSymbol(symbol).market];
  }

  private extrasFor(symbol: string): MarketExtras {
    return this.extras[parseSymbol(symbol).market] ?? {};
  }

  fetchCandles(symbol: string, interval: Interval, opts?: CandleRequest) {
    return this.feedFor(symbol).fetchCandles(symbol, interval, opts);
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

  // One news source covers every market it can, whichever feed the symbol's prices come from.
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

  trades(symbol: string, onTrade: (t: LiveTrade) => void) {
    return this.extrasFor(symbol).trades?.(symbol, onTrade) ?? null;
  }

  orderBook(symbol: string, onBook: (book: OrderBook) => void, sampleMs?: number) {
    return this.extrasFor(symbol).orderBook?.(symbol, onBook, sampleMs) ?? null;
  }

  fetchFundamentals(symbol: string) {
    return this.extrasFor(symbol).fetchFundamentals?.(symbol) ?? Promise.resolve([]);
  }

  fetchDerivatives(symbol: string, kind: DerivativeKind, interval: Interval, from: number, to: number) {
    return this.extrasFor(symbol).fetchDerivatives?.(symbol, kind, interval, from, to) ?? Promise.resolve([]);
  }

  async searchSymbols(query: string): Promise<SymbolInfo[]> {
    return (await this.searchAll(query)).results;
  }

  // Searches every market and reports which ones failed, so a dead source isn't mistaken for "no matches".
  async searchAll(query: string): Promise<SearchOutcome> {
    const markets = Object.keys(this.feeds) as Market[];
    const settled = await Promise.allSettled(markets.map((m) => this.feeds[m].searchSymbols(query)));
    const found = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    const q = query.trim().toUpperCase();
    // An index is what people mean when its name matches ("nasdaq", "s&p"), ahead of every stock or fund named after it,
    // and when a stock shares its ticker: GOLD is the metal before Barrick Gold (NYSE:GOLD).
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
