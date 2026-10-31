import type { ConnectionState } from './types';

type Kind = 'chart' | 'watch' | 'index';
type Handler = (data: never) => void;

// Price events, with the interests whose symbols they carry. Each symbol's latest price is kept for whoever starts
// listening while it already streams: the stream doesn't reconnect for them, and a quiet market may not send another
// price for minutes.
const QUOTE_EVENTS: Record<string, Kind[]> = { quotes: ['watch', 'chart'], 'index-quotes': ['index'] };

// One EventSource per tab carries everything live from tickr's server. Browsers allow six connections per site over
// HTTP/1.1, so a stream per feature starved a second tab. When interests change, the stream reconnects with the new set
// after a short batching delay.
export class ServerStream {
  private readonly counts = {
    alerts: 0,
    paper: 0,
    settings: 0,
    trades: 0,
    chart: new Map<string, number>(),
    watch: new Map<string, number>(),
    index: new Map<string, number>(),
  };
  private readonly handlers = new Map<string, Set<Handler>>();
  private readonly latest = new Map<string, Map<string, { s: string }>>();
  private readonly states = new Set<(s: ConnectionState) => void>();
  private source: EventSource | null = null;
  private query = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private state: ConnectionState = 'closed';
  private failures = 0;
  private readonly url: string;
  private readonly create: (url: string) => EventSource;

  constructor(url = '/api/stream', create = (u: string) => new EventSource(u)) {
    this.url = url;
    this.create = create;
  }

  wantAlerts() {
    return this.wantFlag('alerts');
  }

  wantPaper() {
    return this.wantFlag('paper');
  }

  wantSettings() {
    return this.wantFlag('settings');
  }

  wantTrades() {
    return this.wantFlag('trades');
  }

  private wantFlag(flag: 'alerts' | 'paper' | 'settings' | 'trades') {
    this.counts[flag]++;
    this.schedule();
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.counts[flag]--;
      this.schedule();
    };
  }

  want(kind: Kind, symbols: string[]) {
    const counts = this.counts[kind];
    for (const s of symbols) {
      counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    this.schedule();
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      for (const s of symbols) {
        const n = (counts.get(s) ?? 1) - 1;
        if (n > 0) {
          counts.set(s, n);
        } else {
          counts.delete(s);
        }
      }
      this.schedule();
    };
  }

  on(event: string, handler: Handler) {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
      this.source?.addEventListener(event, this.dispatch);
    }
    set.add(handler);
    const known = this.latest.get(event);
    if (known?.size) {
      const quotes = [...known.values()];
      queueMicrotask(() => {
        if (set.has(handler)) {
          handler(quotes as never);
        }
      });
    }
    return () => set.delete(handler);
  }

  onState(listener: (s: ConnectionState) => void) {
    this.states.add(listener);
    listener(this.state);
    return () => this.states.delete(listener);
  }

  private readonly dispatch = (e: Event) => {
    const data = JSON.parse((e as MessageEvent<string>).data) as never;
    if (QUOTE_EVENTS[e.type] && Array.isArray(data)) {
      this.remember(e.type, data);
    }
    for (const handler of this.handlers.get(e.type) ?? []) {
      handler(data);
    }
  };

  private remember(event: string, quotes: { s?: unknown }[]) {
    let known = this.latest.get(event);
    if (!known) {
      known = new Map();
      this.latest.set(event, known);
    }
    for (const q of quotes) {
      if (typeof q?.s === 'string') {
        known.set(q.s, q as { s: string });
      }
    }
  }

  // A symbol no longer streamed would go stale, so its price is forgotten with it.
  private forget() {
    for (const [event, known] of this.latest) {
      const kinds = QUOTE_EVENTS[event];
      for (const s of known.keys()) {
        if (!kinds.some((kind) => this.counts[kind].has(s))) {
          known.delete(s);
        }
      }
    }
  }

  private schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.reconnect(), 20);
  }

  private reconnect() {
    const params = new URLSearchParams();
    if (this.counts.alerts > 0) {
      params.set('alerts', '1');
    }
    if (this.counts.paper > 0) {
      params.set('paper', '1');
    }
    if (this.counts.trades > 0) {
      params.set('trades', '1');
    }
    if (this.counts.settings > 0) {
      params.set('settings', '1');
    }
    for (const kind of ['chart', 'watch', 'index'] as const) {
      const symbols = [...this.counts[kind].keys()].sort();
      if (symbols.length) {
        params.set(kind, symbols.join(','));
      }
    }
    const query = params.toString();
    this.forget();
    if (query === this.query) {
      return;
    }
    this.query = query;
    const previous = this.source;
    this.source = null;
    if (query) {
      const source = this.create(`${this.url}?${query}`);
      for (const event of this.handlers.keys()) {
        source.addEventListener(event, this.dispatch);
      }
      // A deliberate switch keeps reporting "open" until the new stream answers, so changing symbols doesn't flash
      // a connection warning; only real failures surface.
      if (this.state !== 'open') {
        this.setState('connecting');
      }
      source.onopen = () => {
        this.failures = 0;
        this.setState('open');
      };
      source.onerror = () => {
        if (source.readyState !== 2) {
          this.setState('connecting');
          return;
        }
        this.setState('closed');
        // A lost connection is retried by the browser, but an error answer (a proxy's 502 while tickr restarts) ends
        // an EventSource for good.
        if (this.source === source) {
          this.query = '';
          clearTimeout(this.timer);
          this.timer = setTimeout(() => this.reconnect(), Math.min(30_000, 1000 * 2 ** this.failures++));
        }
      };
      this.source = source;
    } else {
      this.setState('closed');
    }
    previous?.close();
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

export const serverStream = new ServerStream();
