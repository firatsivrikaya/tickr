import type { WireQuote } from '../shared/stocks.ts';
import { CRYPTO_EXCHANGE, symbolId, tickerOf } from '../src/data/symbols.ts';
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
  private sockets: WebSocket[] = [];
  private timers: NodeJS.Timeout[] = [];
  private key = '';

  constructor(onPrice: PriceListener, url = 'wss://stream.binance.com:9443') {
    this.onPrice = onPrice;
    this.url = url;
  }

  setSymbols(ids: string[]) {
    const pairs = [...new Set(ids.map(tickerOf))].sort();
    const key = pairs.join(',');
    if (key === this.key) {
      return;
    }
    this.close();
    this.key = key;
    for (let i = 0; i < pairs.length; i += STREAMS_PER_SOCKET) {
      this.open(pairs.slice(i, i + STREAMS_PER_SOCKET), 0);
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

  private open(pairs: string[], attempt: number) {
    const streams = pairs.map((p) => `${p.toLowerCase()}@miniTicker`).join('/');
    const ws = new WebSocket(`${this.url}/stream?streams=${streams}`);
    this.sockets.push(ws);
    let opened = false;
    ws.onopen = () => (opened = true);
    ws.onmessage = (e) => {
      const msg = JSON.parse(String(e.data)) as MiniTicker;
      const price = Number(msg.data?.c);
      if (msg.data?.s && Number.isFinite(price)) {
        this.onPrice(symbolId(CRYPTO_EXCHANGE, msg.data.s), price);
      }
    };
    ws.onclose = () => {
      if (!this.sockets.includes(ws)) {
        return;
      }
      this.sockets = this.sockets.filter((s) => s !== ws);
      const next = opened ? 0 : attempt + 1;
      this.timers.push(setTimeout(() => this.open(pairs, next), Math.min(60_000, 1000 * 2 ** next)));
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
