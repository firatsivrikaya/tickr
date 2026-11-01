import type { WireQuote } from '../../shared/stocks.ts';
import { intervalMs, type Interval } from './intervals.ts';
import { INDICES } from './indices.ts';
import { tickerOf } from './symbols.ts';
import { FeedError, type Candle, type CandleRequest, type ConnectionState, type DataFeed, type Ticker } from './types.ts';

const INFO_URL = 'https://api.hyperliquid.xyz/info';
const WS_URL = 'wss://api.hyperliquid.xyz/ws';
const IDLE_CLOSE_MS = 30_000;
// Hyperliquid drops a connection it hasn't heard from in a minute.
const PING_MS = 50_000;
// A socket whose network path died stays open, with no close to say so. Every ping is answered, so this long without
// a message means it's gone.
const QUIET_MS = PING_MS + 30_000;
const OPEN = 1;

const COINS: Record<string, string> = Object.fromEntries(
  INDICES.flatMap((i) => (i.perp ? [[i.ticker, i.perp]] : [])),
);

export { PERP_PROFILE } from './perpProfile.ts';

export const isPerpIndex = (ticker: string) => Object.hasOwn(COINS, ticker);

function coinOf(ticker: string) {
  if (!isPerpIndex(ticker)) {
    throw new FeedError('not-found', `No live data for ${ticker}.`);
  }
  return COINS[ticker];
}

interface RawCandle {
  t: number;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string;
}

export const parseCandle = (r: RawCandle): Candle => ({
  time: r.t,
  open: Number(r.o),
  high: Number(r.h),
  low: Number(r.l),
  close: Number(r.c),
  volume: Number(r.v),
});

interface RawContext {
  ctx?: { midPx?: string | null; markPx?: string; prevDayPx?: string };
}

export function parseQuote(ticker: string, data: RawContext): WireQuote | null {
  const p = Number(data.ctx?.midPx ?? data.ctx?.markPx);
  const pc = Number(data.ctx?.prevDayPx);
  return p > 0 ? { s: ticker, p, pc: pc > 0 ? pc : p } : null;
}

// Change is measured against the price 24 hours ago, as for crypto, since the contract never closes.
export const quoteTicker = (symbol: string, q: WireQuote): Ticker => ({
  symbol,
  price: q.p,
  change: q.p - q.pc,
  changePct: q.pc ? ((q.p - q.pc) / q.pc) * 100 : 0,
});

export async function perpCandles(
  ticker: string,
  interval: Interval,
  opts: CandleRequest = {},
  fetchFn: typeof fetch = (url, init) => fetch(url, init),
): Promise<Candle[]> {
  const coin = coinOf(ticker);
  const limit = opts.limit ?? 1000;
  const endTime = opts.endTime ?? Date.now();
  const startTime = Math.max(0, endTime - limit * intervalMs(interval));
  const res = await fetchFn(INFO_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'candleSnapshot', req: { coin, interval, startTime, endTime } }),
  });
  if (!res.ok) {
    throw new FeedError('unavailable', `Index data request failed (${res.status})`);
  }
  const rows = (await res.json()) as RawCandle[];
  if (!Array.isArray(rows)) {
    throw new FeedError('unavailable', 'Index data came back malformed.');
  }
  return rows.filter((r) => r.t <= endTime).map(parseCandle).slice(-limit);
}

interface Channel {
  subscription: object;
  handlers: Set<(data: unknown) => void>;
  // The latest message, handed to anyone joining a channel already open: Hyperliquid sends its snapshot only on
  // subscribe, and a quiet market may not send another for minutes.
  last?: unknown;
}

// One WebSocket to Hyperliquid shared by everyone who wants index data in this process: every tab on the server,
// and the server's alerts. Channels are reference-counted and restored after a reconnect.
export class HyperliquidStream {
  private readonly channels = new Map<string, Channel>();
  private readonly states = new Set<(s: ConnectionState) => void>();
  private ws: WebSocket | null = null;
  private state: ConnectionState = 'closed';
  private attempt = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private ping: ReturnType<typeof setInterval> | undefined;
  private quiet: ReturnType<typeof setTimeout> | undefined;
  private readonly url: string;
  private readonly create: (url: string) => WebSocket;

  constructor(url = WS_URL, create = (u: string) => new WebSocket(u)) {
    this.url = url;
    this.create = create;
  }

  candles(ticker: string, interval: Interval, onCandle: (c: Candle) => void) {
    const coin = coinOf(ticker);
    const subscription = { type: 'candle', coin, interval };
    return this.join(`candle:${coin}:${interval}`, subscription, (d) => onCandle(parseCandle(d as RawCandle)));
  }

  quotes(ticker: string, onQuote: (q: WireQuote) => void) {
    const coin = coinOf(ticker);
    let last: WireQuote | null = null;
    // Contexts arrive every block whether or not the price moved.
    return this.join(`ctx:${coin}`, { type: 'activeAssetCtx', coin }, (d) => {
      const q = parseQuote(ticker, d as RawContext);
      if (!q || (last && q.p === last.p && q.pc === last.pc)) {
        return;
      }
      last = q;
      onQuote(q);
    });
  }

  onState(listener: (s: ConnectionState) => void) {
    this.states.add(listener);
    listener(this.state);
    return () => this.states.delete(listener);
  }

  close() {
    this.channels.clear();
    clearTimeout(this.retry);
    clearTimeout(this.idle);
    this.retry = undefined;
    this.disconnect();
  }

  private join(key: string, subscription: object, handler: (data: unknown) => void) {
    let channel = this.channels.get(key);
    if (!channel) {
      channel = { subscription, handlers: new Set() };
      this.channels.set(key, channel);
      this.send('subscribe', subscription);
    }
    const joined = channel;
    joined.handlers.add(handler);
    if (joined.last !== undefined) {
      handler(joined.last);
    }
    this.connect();
    let left = false;
    return () => {
      if (left) {
        return;
      }
      left = true;
      joined.handlers.delete(handler);
      if (joined.handlers.size > 0) {
        return;
      }
      this.channels.delete(key);
      this.send('unsubscribe', subscription);
      if (this.channels.size > 0) {
        return;
      }
      clearTimeout(this.idle);
      this.idle = setTimeout(() => this.disconnect(), IDLE_CLOSE_MS);
    };
  }

  private connect() {
    clearTimeout(this.idle);
    if (this.ws || this.retry !== undefined) {
      return;
    }
    const ws = this.create(this.url);
    this.ws = ws;
    this.setState('connecting');
    ws.onopen = () => {
      this.attempt = 0;
      for (const c of this.channels.values()) {
        this.send('subscribe', c.subscription);
      }
      this.ping = setInterval(() => ws.send('{"method":"ping"}'), PING_MS);
      this.watch(ws);
      this.setState('open');
    };
    ws.onmessage = (e) => {
      this.watch(ws);
      this.dispatch(String(e.data));
    };
    ws.onclose = () => this.lost(ws);
  }

  private watch(ws: WebSocket) {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      ws.close();
      this.lost(ws);
    }, QUIET_MS);
  }

  private lost(ws: WebSocket) {
    if (this.ws !== ws) {
      return;
    }
    this.ws = null;
    clearInterval(this.ping);
    clearTimeout(this.quiet);
    if (this.channels.size === 0) {
      return this.setState('closed');
    }
    this.setState('connecting');
    this.retry = setTimeout(() => {
      this.retry = undefined;
      if (this.channels.size > 0) {
        this.connect();
      }
    }, Math.min(60_000, 1000 * 2 ** this.attempt++));
  }

  private disconnect() {
    const ws = this.ws;
    this.ws = null;
    clearInterval(this.ping);
    clearTimeout(this.quiet);
    ws?.close();
    this.setState('closed');
  }

  private send(method: 'subscribe' | 'unsubscribe', subscription: object) {
    if (this.ws?.readyState === OPEN) {
      this.ws.send(JSON.stringify({ method, subscription }));
    }
  }

  private dispatch(text: string) {
    let msg: { channel?: string; data?: { s?: string; i?: string; coin?: string } };
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    const { channel, data } = msg;
    const key =
      channel === 'candle' ? `candle:${data?.s}:${data?.i}` : channel === 'activeAssetCtx' ? `ctx:${data?.coin}` : '';
    const joined = this.channels.get(key);
    if (!joined) {
      return;
    }
    joined.last = data;
    for (const handler of joined.handlers) {
      handler(data);
    }
  }

  private setState(state: ConnectionState) {
    if (state === this.state) {
      return;
    }
    this.state = state;
    for (const listener of this.states) {
      listener(state);
    }
  }
}

// Index perps straight from Hyperliquid: on the server, and in the browser when there is no tickr server.
export class HyperliquidFeed implements DataFeed {
  private readonly stream: HyperliquidStream;
  private readonly history: (ticker: string, interval: Interval, opts?: CandleRequest) => Promise<Candle[]>;

  constructor(stream = new HyperliquidStream(), history = (t: string, i: Interval, o?: CandleRequest) => perpCandles(t, i, o)) {
    this.stream = stream;
    this.history = history;
  }

  fetchCandles(symbol: string, interval: Interval, opts?: CandleRequest) {
    return this.history(tickerOf(symbol), interval, opts);
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
  ) {
    const stop = this.stream.candles(tickerOf(symbol), interval, onCandle);
    const offState = onState ? this.stream.onState(onState) : () => {};
    return () => {
      stop();
      offState();
    };
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    const perps = symbols.filter((id) => isPerpIndex(tickerOf(id)));
    const stops = perps.map((id) => this.stream.quotes(tickerOf(id), (q) => onTick(quoteTicker(id, q))));
    return () => stops.forEach((stop) => stop());
  }

  async searchSymbols() {
    return [];
  }
}
