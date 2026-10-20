import type { WireQuote } from '../shared/stocks.ts';
import { CRYPTO_EXCHANGE, isPerpetual, pairOf, perpetualTicker, symbolId, tickerOf } from '../src/data/symbols.ts';
import type { Listener, StockHub } from './hub.ts';

export type PriceListener = (symbol: string, price: number) => void;

export interface PriceSource {
  setSymbols(ids: string[]): void;
  close(): void;
}

const STREAMS_PER_SOCKET = 200;

interface MiniTicker {
  data?: { s?: string; c?: string };
}

export class BinancePrices implements PriceSource {
  private readonly onPrice: PriceListener;
  private readonly url: string;
  private readonly futuresUrl: string;
  private sockets: WebSocket[] = [];
  private timers: NodeJS.Timeout[] = [];
  private key = '';

  constructor(onPrice: PriceListener, url = 'wss://stream.binance.com:9443/stream', futuresUrl = 'wss://fstream.binance.com/market/stream') {
    this.onPrice = onPrice;
    this.url = url;
    this.futuresUrl = futuresUrl;
  }

  // Spot pairs and perpetuals (BTCUSDT.P) stream from different hosts.
  setSymbols(ids: string[]) {
    const tickers = [...new Set(ids.map(tickerOf))].sort();
    const key = tickers.join(',');
    if (key === this.key) {
      return;
    }
    this.close();
    this.key = key;
    for (const perps of [false, true]) {
      const pairs = tickers.filter((t) => isPerpetual(t) === perps).map(pairOf);
      for (let i = 0; i < pairs.length; i += STREAMS_PER_SOCKET) {
        this.open(pairs.slice(i, i + STREAMS_PER_SOCKET), perps, 0);
      }
    }
  }

  close() {
    this.key = '';
    for (const t of this.timers) {
      clearTimeout(t);
    }
    this.timers = [];
    const sockets = this.sockets;
    this.sockets = [];
    for (const ws of sockets) {
      ws.close();
    }
  }

  private open(pairs: string[], perps: boolean, attempt: number) {
    const streams = pairs.map((p) => `${p.toLowerCase()}@miniTicker`).join('/');
    const ws = new WebSocket(`${perps ? this.futuresUrl : this.url}?streams=${streams}`);
    this.sockets.push(ws);
    let opened = false;
    ws.onopen = () => (opened = true);
    ws.onmessage = (e) => {
      const msg = JSON.parse(String(e.data)) as MiniTicker;
      const price = Number(msg.data?.c);
      if (msg.data?.s && Number.isFinite(price)) {
        this.onPrice(symbolId(CRYPTO_EXCHANGE, perps ? perpetualTicker(msg.data.s) : msg.data.s), price);
      }
    };
    ws.onclose = () => {
      if (!this.sockets.includes(ws)) {
        return;
      }
      this.sockets = this.sockets.filter((s) => s !== ws);
      const next = opened ? 0 : attempt + 1;
      this.timers.push(setTimeout(() => this.open(pairs, perps, next), Math.min(60_000, 1000 * 2 ** next)));
    };
  }
}

export class HubPrices implements PriceSource {
  private readonly hub: StockHub;
  private readonly onPrice: PriceListener;
  private listener: Listener | null = null;
  private key = '';

  constructor(hub: StockHub, onPrice: PriceListener) {
    this.hub = hub;
    this.onPrice = onPrice;
  }

  setSymbols(ids: string[]) {
    const key = [...ids].sort().join(',');
    if (key === this.key) {
      return;
    }
    this.close();
    this.key = key;
    if (ids.length === 0) {
      return;
    }
    const byTicker = new Map(ids.map((id) => [tickerOf(id), id]));
    const listener: Listener = {
      chart: new Set(),
      watch: new Set(byTicker.keys()),
      send: (event, data) => {
        if (event !== 'quotes') {
          return;
        }
        for (const q of data as WireQuote[]) {
          const id = byTicker.get(q.s);
          if (id) {
            this.onPrice(id, q.p);
          }
        }
      },
    };
    this.listener = listener;
    this.hub.add(listener);
  }

  close() {
    if (this.listener) {
      this.hub.remove(this.listener);
    }
    this.listener = null;
    this.key = '';
  }
}
