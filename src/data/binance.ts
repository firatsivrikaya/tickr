import { fetchFutures } from './binanceFutures.ts';
import { startBinanceScreener } from './binanceScreener.ts';
import type { ScreenerListener } from './screener';
import { CRYPTO_EXCHANGE, symbolId, tickerOf, type Market, type SymbolInfo } from './symbols.ts';
import {
  FeedError,
  type Candle,
  type ConnectionState,
  type DataFeed,
  type DerivativeKind,
  type Interval,
  type Ticker,
} from './types.ts';

const REST = 'https://api.binance.com/api/v3';
const WS = 'wss://stream.binance.com:9443';
const STREAMS_PER_SOCKET = 200;
export const BINANCE_INTERVALS = ['1s', '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M'];
const QUOTES = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'EUR', 'TRY'];

type RawKline = [number, string, string, string, string, string, ...unknown[]];

interface KlineEvent {
  k: { t: number; o: string; h: string; l: string; c: string; v: string };
}

interface MiniTickerEvent {
  data: { s: string; c: string; o: string };
}

export const chunk = <T>(items: T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

const ticker = (pair: string, price: number, open: number): Ticker => ({
  symbol: symbolId(CRYPTO_EXCHANGE, pair),
  price,
  change: price - open,
  changePct: open ? ((price - open) / open) * 100 : 0,
});

export class BinanceFeed implements DataFeed {
  private pairs: Promise<string[]> | null = null;

  async fetchCandles(symbol: string, interval: Interval, opts: { endTime?: number; limit?: number } = {}) {
    const params = new URLSearchParams({ symbol: tickerOf(symbol), interval, limit: String(opts.limit ?? 1000) });
    if (opts.endTime !== undefined) params.set('endTime', String(opts.endTime));
    const res = await fetch(`${REST}/klines?${params}`);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { msg?: string } | null;
      throw new FeedError(res.status === 400 ? 'not-found' : 'unavailable', `Binance: ${body?.msg ?? `HTTP ${res.status}`}`);
    }
    const rows = (await res.json()) as RawKline[];
    return rows.map(
      (r): Candle => ({ time: r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5] }),
    );
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
  ) {
    return reconnectingSocket(
      `${WS}/ws/${tickerOf(symbol).toLowerCase()}@kline_${interval}`,
      (msg: KlineEvent) => {
        const k = msg.k;
        onCandle({ time: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
      },
      onState,
    );
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    const pairs = symbols.map(tickerOf);
    if (pairs.length === 0) return () => {};
    let closed = false;
    void this.snapshot(pairs)
      .then((tickers) => {
        if (!closed) tickers.forEach(onTick);
      })
      .catch(() => {});
    const sockets = chunk(pairs, STREAMS_PER_SOCKET).map((group) =>
      reconnectingSocket(
        `${WS}/stream?streams=${group.map((s) => `${s.toLowerCase()}@miniTicker`).join('/')}`,
        (msg: MiniTickerEvent) => onTick(ticker(msg.data.s, +msg.data.c, +msg.data.o)),
      ),
    );
    return () => {
      closed = true;
      sockets.forEach((unsubscribe) => unsubscribe());
    };
  }

  screen(market: Market, onRows: ScreenerListener, onState?: (s: ConnectionState) => void) {
    if (market !== 'crypto') return null;
    return startBinanceScreener({ fetch: (url) => fetch(url), socket: reconnectingSocket, rest: REST, ws: WS }, onRows, onState);
  }

  fetchDerivatives(symbol: string, kind: DerivativeKind, interval: Interval, from: number, to: number) {
    return fetchFutures(tickerOf(symbol), kind, interval, from, to);
  }

  async searchSymbols(query: string): Promise<SymbolInfo[]> {
    this.pairs ??= this.listPairs().catch((e: unknown) => {
      this.pairs = null;
      throw e;
    });
    const q = query.trim().toUpperCase();
    const rank = (p: string) => {
      const quote = QUOTES.findIndex((suffix) => p.endsWith(suffix));
      const base = quote < 0 ? p : p.slice(0, -QUOTES[quote].length);
      return (p.startsWith(q) ? 0 : 1000) + (base === q ? 0 : 100) + (quote < 0 ? QUOTES.length : quote);
    };
    const matches = (await this.pairs).filter((p) => p.includes(q));
    matches.sort((a, b) => rank(a) - rank(b) || a.length - b.length || a.localeCompare(b));
    return matches.slice(0, 50).map((pair) => ({
      id: symbolId(CRYPTO_EXCHANGE, pair),
      ticker: pair,
      exchange: CRYPTO_EXCHANGE,
      market: 'crypto',
    }));
  }

  private async listPairs() {
    const res = await fetch(`${REST}/ticker/price`);
    if (!res.ok) throw new Error(`Binance ${res.status}`);
    const rows = (await res.json()) as { symbol: string }[];
    return rows.map((r) => r.symbol).sort();
  }

  private async snapshot(pairs: string[]) {
    const res = await fetch(`${REST}/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(pairs))}`);
    if (!res.ok) throw new Error(`Binance ${res.status}`);
    const rows = (await res.json()) as { symbol: string; lastPrice: string; openPrice: string }[];
    return rows.map((r) => ticker(r.symbol, +r.lastPrice, +r.openPrice));
  }
}

export function reconnectingSocket<T>(url: string, onMessage: (msg: T) => void, onState?: (s: ConnectionState) => void) {
  let ws: WebSocket | null = null;
  let closed = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    onState?.('connecting');
    ws = new WebSocket(url);
    ws.onopen = () => {
      attempt = 0;
      onState?.('open');
    };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data as string) as T);
    ws.onclose = () => {
      if (closed) return;
      onState?.('closed');
      timer = setTimeout(open, Math.min(30_000, 1000 * 2 ** attempt++));
    };
  };

  open();
  return () => {
    closed = true;
    clearTimeout(timer);
    if (!ws) return;
    ws.onmessage = null;
    // Closing a socket that is still connecting makes the browser log a warning, so let it open first.
    if (ws.readyState === WebSocket.CONNECTING) ws.onopen = () => ws?.close();
    else ws.close();
  };
}
