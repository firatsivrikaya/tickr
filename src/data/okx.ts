import { CRYPTO_EXCHANGE, isPerpetual, symbolId, tickerOf } from './symbols.ts';
import { FeedError, type Candle, type ConnectionState, type DataFeed, type Interval, type Ticker } from './types.ts';

// OKX's public market data, standing in for Binance's spot pairs while Binance is unreachable. No account or key.
const REST = 'https://www.okx.com/api/v5/market';
const PUBLIC_WS = 'wss://ws.okx.com:8443/ws/v5/public';
const BUSINESS_WS = 'wss://ws.okx.com:8443/ws/v5/business';
// OKX drops a connection that sends nothing for 30 s.
const PING_MS = 20_000;
const IDLE_CLOSE_MS = 60_000;
// The recent-candles endpoint gives 300 bars a page; older ones come from the history endpoint, 100 a page.
const RECENT_PAGE = 300;
const HISTORY_PAGE = 100;
const QUOTES = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'EUR', 'TRY'];

// Binance's intervals as OKX names them; days and longer, and 6h and 12h, counted in UTC as Binance counts them
// (OKX's plain ones follow Hong Kong time). OKX has no 8h or 3d bars.
const BARS: Partial<Record<Interval, string>> = {
  '1s': '1s',
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1H',
  '2h': '2H',
  '4h': '4H',
  '6h': '6Hutc',
  '12h': '12Hutc',
  '1d': '1Dutc',
  '1w': '1Wutc',
  '1M': '1Mutc',
};

type RawCandle = [string, string, string, string, string, string, ...string[]];

interface RawTicker {
  instId: string;
  last: string;
  open24h: string;
}

// "BTCUSDT" as OKX's "BTC-USDT"; null for a perpetual or a pair whose quote isn't known.
export function okxInstrument(symbol: string): string | null {
  const ticker = tickerOf(symbol);
  if (isPerpetual(ticker)) {
    return null;
  }
  const quote = QUOTES.find((q) => ticker.endsWith(q) && ticker.length > q.length);
  return quote ? `${ticker.slice(0, -quote.length)}-${quote}` : null;
}

export const parseOkxCandle = (r: RawCandle): Candle => ({
  time: Number(r[0]),
  open: Number(r[1]),
  high: Number(r[2]),
  low: Number(r[3]),
  close: Number(r[4]),
  volume: Number(r[5]),
});

const okxTicker = (symbol: string, t: RawTicker): Ticker => {
  const price = Number(t.last);
  const open = Number(t.open24h);
  return { symbol, price, change: price - open, changePct: open ? ((price - open) / open) * 100 : 0 };
};

interface Channel {
  arg: { channel: string; instId: string };
  handlers: Set<(data: unknown) => void>;
  states: Set<(s: ConnectionState) => void>;
}

// One WebSocket to an OKX endpoint carrying many channels, reference-counted and restored after a reconnect.
export class OkxStream {
  private readonly channels = new Map<string, Channel>();
  private ws: WebSocket | null = null;
  private state: ConnectionState = 'closed';
  private attempt = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private ping: ReturnType<typeof setInterval> | undefined;
  private readonly url: string;
  private readonly create: (url: string) => WebSocket;

  constructor(url: string, create = (u: string) => new WebSocket(u)) {
    this.url = url;
    this.create = create;
  }

  subscribe(channel: string, instId: string, onData: (data: unknown) => void, onState?: (s: ConnectionState) => void) {
    const key = `${channel}:${instId}`;
    let joined = this.channels.get(key);
    if (!joined) {
      joined = { arg: { channel, instId }, handlers: new Set(), states: new Set() };
      this.channels.set(key, joined);
      this.send('subscribe', joined.arg);
    }
    const channelRef = joined;
    channelRef.handlers.add(onData);
    if (onState) {
      channelRef.states.add(onState);
      onState(this.state);
    }
    this.connect();
    let left = false;
    return () => {
      if (left) {
        return;
      }
      left = true;
      channelRef.handlers.delete(onData);
      if (onState) {
        channelRef.states.delete(onState);
      }
      if (channelRef.handlers.size > 0) {
        return;
      }
      this.channels.delete(key);
      this.send('unsubscribe', channelRef.arg);
      if (this.channels.size === 0) {
        clearTimeout(this.idle);
        this.idle = setTimeout(() => this.disconnect(), IDLE_CLOSE_MS);
      }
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
        this.send('subscribe', c.arg);
      }
      this.ping = setInterval(() => ws.send('ping'), PING_MS);
      this.setState('open');
    };
    ws.onmessage = (e) => this.dispatch(String(e.data));
    ws.onclose = () => {
      if (this.ws !== ws) {
        return;
      }
      this.ws = null;
      clearInterval(this.ping);
      if (this.channels.size === 0) {
        this.setState('closed');
        return;
      }
      this.setState('connecting');
      this.retry = setTimeout(() => {
        this.retry = undefined;
        if (this.channels.size > 0) {
          this.connect();
        }
      }, Math.min(60_000, 1000 * 2 ** this.attempt++));
    };
  }

  private disconnect() {
    const ws = this.ws;
    this.ws = null;
    clearInterval(this.ping);
    ws?.close();
    this.setState('closed');
  }

  private send(op: 'subscribe' | 'unsubscribe', arg: Channel['arg']) {
    if (this.ws?.readyState === 1) {
      this.ws.send(JSON.stringify({ op, args: [arg] }));
    }
  }

  private dispatch(text: string) {
    if (text === 'pong') {
      return;
    }
    let msg: { arg?: { channel?: string; instId?: string }; data?: unknown[] };
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    const channel = msg.arg && this.channels.get(`${msg.arg.channel}:${msg.arg.instId}`);
    if (!channel || !Array.isArray(msg.data)) {
      return;
    }
    for (const item of msg.data) {
      for (const handler of channel.handlers) {
        handler(item);
      }
    }
  }

  private setState(state: ConnectionState) {
    if (state === this.state) {
      return;
    }
    this.state = state;
    for (const c of this.channels.values()) {
      for (const listener of c.states) {
        listener(state);
      }
    }
  }
}

function streamsAt(url: string) {
  return typeof WebSocket === 'undefined' ? null : new OkxStream(url);
}

// Binance's spot pairs priced by OKX: history, live bars and tickers, under the same BINANCE: symbols.
export class OkxFeed implements DataFeed {
  private readonly candles = streamsAt(BUSINESS_WS);
  private readonly tickers = streamsAt(PUBLIC_WS);

  covers(symbol: string) {
    return okxInstrument(symbol) !== null;
  }

  supportsInterval(_symbol: string, interval: Interval) {
    return BARS[interval] !== undefined;
  }

  // Newest bars first from OKX, paged back until `limit` are in hand; returned oldest first, up to `endTime`.
  async fetchCandles(symbol: string, interval: Interval, opts: { endTime?: number; limit?: number } = {}) {
    const instId = okxInstrument(symbol);
    const bar = BARS[interval];
    if (!instId) {
      throw new FeedError('not-found', 'OKX has no market for this pair.');
    }
    if (!bar) {
      throw new FeedError('unavailable', `OKX has no ${interval} bars; they return when Binance does.`);
    }
    const limit = opts.limit ?? 1000;
    const out: Candle[] = [];
    let before = opts.endTime === undefined ? undefined : opts.endTime + 1;
    let recent = before === undefined;
    while (out.length < limit) {
      const want = Math.min(recent ? RECENT_PAGE : HISTORY_PAGE, limit - out.length);
      const params = new URLSearchParams({ instId, bar, limit: String(want) });
      if (before !== undefined) {
        params.set('after', String(before));
      }
      const rows = await okxGet<RawCandle[]>(`${REST}/${recent ? 'candles' : 'history-candles'}?${params}`);
      out.push(...rows.map(parseOkxCandle));
      if (rows.length === 0 || (rows.length < want && !recent)) {
        break;
      }
      before = Number(rows[rows.length - 1][0]);
      recent = false;
    }
    return out.reverse();
  }

  subscribeCandles(symbol: string, interval: Interval, onCandle: (c: Candle) => void, onState?: (s: ConnectionState) => void) {
    const instId = okxInstrument(symbol);
    const bar = BARS[interval];
    if (!this.candles || !instId || !bar) {
      onState?.('closed');
      return () => {};
    }
    return this.candles.subscribe(`candle${bar}`, instId, (d) => onCandle(parseOkxCandle(d as RawCandle)), onState);
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    const stops = symbols.flatMap((symbol) => {
      const instId = okxInstrument(symbol);
      if (!this.tickers || !instId) {
        return [];
      }
      const id = symbolId(CRYPTO_EXCHANGE, tickerOf(symbol));
      return [this.tickers.subscribe('tickers', instId, (d) => onTick(okxTicker(id, d as RawTicker)))];
    });
    return () => stops.forEach((stop) => stop());
  }

  async searchSymbols() {
    return [];
  }
}

async function okxGet<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (res.status === 429) {
    throw new FeedError('busy', 'OKX asked for a pause. Retrying shortly.');
  }
  const body = (await res.json().catch(() => null)) as { code?: string; msg?: string; data?: T } | null;
  if (!res.ok || !body || body.code !== '0' || !body.data) {
    // 51001: the instrument doesn't exist.
    const kind = body?.code === '51001' ? 'not-found' : 'unavailable';
    throw new FeedError(kind, `OKX: ${body?.msg || `HTTP ${res.status}`}`);
  }
  return body.data;
}
