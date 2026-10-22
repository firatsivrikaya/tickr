import type { ConnectionState } from './types';

type Kind = 'chart' | 'watch' | 'index';
type Handler = (data: never) => void;

// One EventSource per tab to tickr's own server, carrying alerts, stock trades and quotes, and index data together.
// Browsers allow six connections per site over HTTP/1.1, so a stream per feature starved a second tab. Interests are
// reference-counted; when they change the stream reconnects with the new set after a short batching delay.
export class ServerStream {
  private readonly counts = {
    alerts: 0,
    paper: 0,
    settings: 0,
    chart: new Map<string, number>(),
    watch: new Map<string, number>(),
    index: new Map<string, number>(),
  };
  private readonly handlers = new Map<string, Set<Handler>>();
  private readonly states = new Set<(s: ConnectionState) => void>();
  private source: EventSource | null = null;
  private query = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private state: ConnectionState = 'closed';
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

  private wantFlag(flag: 'alerts' | 'paper' | 'settings') {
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
    return () => set.delete(handler);
  }

  onState(listener: (s: ConnectionState) => void) {
    this.states.add(listener);
    listener(this.state);
    return () => this.states.delete(listener);
  }

  private readonly dispatch = (e: Event) => {
    const data = JSON.parse((e as MessageEvent<string>).data) as never;
    for (const handler of this.handlers.get(e.type) ?? []) {
      handler(data);
    }
  };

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
      source.onopen = () => this.setState('open');
      source.onerror = () => this.setState(source.readyState === 2 ? 'closed' : 'connecting');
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
