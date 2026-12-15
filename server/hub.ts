import type { WireQuote, WireTrade } from '../shared/stocks.ts';
import type { AlpacaClient } from './alpaca.ts';
import type { StockConfig } from './config.ts';

export interface Listener {
  chart: Set<string>;
  watch: Set<string>;
  send(event: 'trades' | 'quotes', data: unknown): void;
}

interface StreamMessage {
  T: string;
  msg?: string;
  code?: number;
  trades?: string[];
  S?: string;
  p?: number;
  s?: number;
  t?: string;
}

const FLUSH_MS = 100;
const IDLE_CLOSE_MS = 30_000;
const POLL_REQUESTS_PER_MINUTE = 80;

export function allocate(listeners: Iterable<Listener>, limit: number) {
  const ordered = new Set<string>();
  const all = [...listeners];
  for (const l of all) {
    for (const s of l.chart) {
      ordered.add(s);
    }
  }
  for (const l of all) {
    for (const s of l.watch) {
      ordered.add(s);
    }
  }
  const wanted = [...ordered];
  return { wanted, streamed: new Set(wanted.slice(0, limit)) };
}

// Paced by the calls a poll made, which include the delayed feeds it adds outside the session.
export function pollInterval(calls: number) {
  return Math.max(1_000, (calls * 60_000) / POLL_REQUESTS_PER_MINUTE);
}

export class StockHub {
  private readonly client: AlpacaClient;
  private readonly config: StockConfig;
  private readonly listeners = new Set<Listener>();
  private readonly quotes = new Map<string, WireQuote>();
  private readonly pendingQuotes = new Map<string, WireQuote>();
  private pendingTrades: WireTrade[] = [];
  private readonly nightTrades = new Map<string, number>();
  private target = new Set<string>();
  private subscribed = new Set<string>();
  private socket: WebSocket | null = null;
  private authenticated = false;
  private attempt = 0;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private flushTimer: NodeJS.Timeout | undefined;
  private polling = false;
  // A listener arrived during a poll, which asked for the symbols wanted before it.
  private pollAgain = false;
  private lastError = '';
  problem: string | null = null;

  constructor(client: AlpacaClient, config: StockConfig) {
    this.client = client;
    this.config = config;
  }

  add(listener: Listener) {
    this.listeners.add(listener);
    const known = [...listener.watch].flatMap((s) => this.quotes.get(s) ?? []);
    if (known.length) {
      listener.send('quotes', known);
    }
    this.sync();
    if (listener.watch.size) {
      void this.poll();
    }
  }

  close() {
    this.listeners.clear();
    for (const timer of [this.reconnectTimer, this.idleTimer, this.pollTimer, this.flushTimer]) {
      clearTimeout(timer);
    }
    this.reconnectTimer = undefined;
    this.problem ??= 'Stock data connection closed.';
    this.disconnect();
  }

  remove(listener: Listener) {
    this.listeners.delete(listener);
    this.sync();
  }

  private sync() {
    // Nothing keeps these up to date any more, and a paper order or an alert would take an old one as the price.
    const watched = new Set([...this.listeners].flatMap((l) => [...l.watch]));
    for (const s of this.quotes.keys()) {
      if (!watched.has(s)) {
        this.quotes.delete(s);
      }
    }
    const { wanted, streamed } = allocate(this.listeners, this.config.streamLimit);
    this.target = streamed;
    if (wanted.length === 0) {
      clearTimeout(this.pollTimer);
      this.idleTimer ??= setTimeout(() => this.disconnect(), IDLE_CLOSE_MS);
      return;
    }
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.connect();
    if (this.authenticated) {
      this.resubscribe();
    }
  }

  private connect() {
    if (this.socket || this.reconnectTimer || this.problem) {
      return;
    }
    const ws = new WebSocket(this.config.streamUrl);
    this.socket = ws;
    ws.onmessage = (e) => {
      let messages: StreamMessage[];
      try {
        messages = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (!Array.isArray(messages)) {
        return;
      }
      for (const m of messages) {
        this.onMessage(ws, m);
      }
    };
    ws.onclose = () => {
      if (this.socket !== ws) {
        return;
      }
      this.socket = null;
      this.authenticated = false;
      this.subscribed.clear();
      if (this.listeners.size === 0) {
        return;
      }
      const delay = Math.min(60_000, 1000 * 2 ** this.attempt++);
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = undefined;
        this.sync();
      }, delay);
    };
  }

  private disconnect() {
    this.idleTimer = undefined;
    const ws = this.socket;
    this.socket = null;
    this.authenticated = false;
    this.subscribed.clear();
    ws?.close();
  }

  private onMessage(ws: WebSocket, m: StreamMessage) {
    if (m.T === 'success' && m.msg === 'connected') {
      ws.send(JSON.stringify({ action: 'auth', key: this.config.keyId, secret: this.config.secret }));
    } else if (m.T === 'success' && m.msg === 'authenticated') {
      this.authenticated = true;
      this.attempt = 0;
      this.resubscribe();
    } else if (m.T === 'subscription') {
      this.subscribed = new Set(m.trades ?? []);
    } else if (m.T === 'error') {
      this.warn(`stream error ${m.code}: ${m.msg}`);
      if (m.code === 402) {
        this.problem = 'Alpaca rejected the API keys. Check ALPACA_KEY_ID and ALPACA_SECRET_KEY.';
      }
      if (m.code === 409) {
        this.problem = `Your Alpaca plan does not include the "${this.config.feed}" feed. Set ALPACA_FEED=iex.`;
      }
      // 406: another session already holds the account's only connection; retry slowly.
      if (m.code === 406) {
        this.attempt = Math.max(this.attempt, 5);
      }
    } else if (m.T === 't' && m.S && m.p !== undefined && m.t) {
      this.onTrade({ s: m.S, p: m.p, v: m.s ?? 0, t: Date.parse(m.t) });
    }
  }

  private resubscribe() {
    const ws = this.socket;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const add = [...this.target].filter((s) => !this.subscribed.has(s));
    const drop = [...this.subscribed].filter((s) => !this.target.has(s));
    if (drop.length) {
      ws.send(JSON.stringify({ action: 'unsubscribe', trades: drop }));
    }
    if (add.length) {
      ws.send(JSON.stringify({ action: 'subscribe', trades: add }));
    }
    this.subscribed = new Set(this.target);
  }

  private onTrade(trade: WireTrade) {
    this.pendingTrades.push(trade);
    const quote = this.quotes.get(trade.s);
    if (quote && quote.p !== trade.p) {
      const next = { ...quote, p: trade.p, t: trade.t, x: this.client.extendedPart(trade.t), dl: undefined };
      this.quotes.set(trade.s, next);
      this.pendingQuotes.set(trade.s, next);
    }
    this.scheduleFlush();
  }

  private scheduleFlush() {
    this.flushTimer ??= setTimeout(() => this.flush(), FLUSH_MS);
  }

  private flush() {
    this.flushTimer = undefined;
    const trades = this.pendingTrades;
    this.pendingTrades = [];
    for (const l of this.listeners) {
      const mine = trades.filter((t) => l.chart.has(t.s));
      if (mine.length) {
        l.send('trades', mine);
      }
      const quotes = [...l.watch].flatMap((s) => this.pendingQuotes.get(s) ?? []);
      if (quotes.length) {
        l.send('quotes', quotes);
      }
    }
    this.pendingQuotes.clear();
  }

  private async poll() {
    if (this.polling) {
      this.pollAgain = true;
      return;
    }
    clearTimeout(this.pollTimer);
    const symbols = [...new Set([...this.listeners].flatMap((l) => [...l.watch, ...l.chart]))];
    if (symbols.length === 0) {
      return;
    }
    this.polling = true;
    const spent = { calls: 0 };
    try {
      const answered = await this.client.quotes(symbols, spent);
      const watched = new Set([...this.listeners].flatMap((l) => [...l.watch]));
      for (const q of answered) {
        this.nightTrade(q);
        if (!watched.has(q.s)) {
          continue;
        }
        const prev = this.quotes.get(q.s);
        if (prev && prev.p === q.p && prev.pc === q.pc && prev.v === q.v) {
          continue;
        }
        this.quotes.set(q.s, q);
        this.pendingQuotes.set(q.s, q);
      }
      this.scheduleFlush();
    } catch (e) {
      this.warn(`snapshot poll failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.polling = false;
      const again = this.pollAgain;
      this.pollAgain = false;
      if (again) {
        void this.poll();
      } else if (this.listeners.size) {
        this.pollTimer = setTimeout(() => void this.poll(), pollInterval(spent.calls));
      }
    }
  }

  // The live feed has no overnight trades, so a chart's forming overnight bar follows the overnight price, which the
  // free plan sees 15 minutes late.
  private nightTrade(q: WireQuote) {
    if (q.x !== 'overnight' || q.t === undefined || q.t <= (this.nightTrades.get(q.s) ?? 0)) {
      return;
    }
    this.nightTrades.set(q.s, q.t);
    this.pendingTrades.push({ s: q.s, p: q.p, v: 0, t: q.t });
  }

  private warn(message: string) {
    if (message === this.lastError) {
      return;
    }
    this.lastError = message;
    console.warn(`[stocks] ${message}`);
  }
}
