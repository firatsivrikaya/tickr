import type { Candle, ConnectionState, DataFeed, Interval, Ticker } from './types';

const REST = 'https://api.binance.com/api/v3';
const WS = 'wss://stream.binance.com:9443';

type RawKline = [number, string, string, string, string, string, ...unknown[]];

interface KlineEvent {
  k: { t: number; o: string; h: string; l: string; c: string; v: string };
}

interface MiniTickerEvent {
  data: { s: string; c: string; o: string };
}

export class BinanceFeed implements DataFeed {
  async fetchCandles(symbol: string, interval: Interval, opts: { endTime?: number; limit?: number } = {}) {
    const params = new URLSearchParams({ symbol, interval, limit: String(opts.limit ?? 1000) });
    if (opts.endTime !== undefined) params.set('endTime', String(opts.endTime));
    const res = await fetch(`${REST}/klines?${params}`);
    if (!res.ok) throw new Error(`Binance ${res.status}: ${await res.text()}`);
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
      `${WS}/ws/${symbol.toLowerCase()}@kline_${interval}`,
      (msg: KlineEvent) => {
        const k = msg.k;
        onCandle({ time: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
      },
      onState,
    );
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    if (symbols.length === 0) return () => {};
    const streams = symbols.map((s) => `${s.toLowerCase()}@miniTicker`).join('/');
    return reconnectingSocket(`${WS}/stream?streams=${streams}`, (msg: MiniTickerEvent) => {
      const price = +msg.data.c;
      const open = +msg.data.o;
      onTick({ symbol: msg.data.s, price, changePct: open ? ((price - open) / open) * 100 : 0 });
    });
  }

  async listSymbols() {
    const res = await fetch(`${REST}/ticker/price`);
    if (!res.ok) throw new Error(`Binance ${res.status}`);
    const rows = (await res.json()) as { symbol: string }[];
    return rows.map((r) => r.symbol).sort();
  }
}

function reconnectingSocket<T>(url: string, onMessage: (msg: T) => void, onState?: (s: ConnectionState) => void) {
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
    ws?.close();
  };
}
