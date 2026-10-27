import type { ConnectionState } from './types.ts';

// Binance allows 1024 streams per connection and 5 messages a second from the client, so subscriptions are batched
// and sent at most every 250 ms.
const STREAMS_PER_CONNECTION = 1000;
const FLUSH_MS = 250;
const BATCH = 200;
// A socket whose network path died (a router restart, a new IP) stays open without a close for many minutes, and the
// browser hides Binance's pings. A connection quiet this long is asked for its subscriptions; one that doesn't answer
// is replaced.
const QUIET_MS = 30_000;
const ANSWER_MS = 10_000;

type Listener = { onMessage: (data: unknown) => void; onState?: (s: ConnectionState) => void };

// One connection carrying many streams. Streams come and go by SUBSCRIBE and UNSUBSCRIBE messages instead of a
// socket each, and a connection left with none stays open: closing one made the browser log "Ping received after
// close" whenever Binance's keep-alive ping crossed the close, and an idle socket costs next to nothing.
class Connection {
  readonly streams = new Map<string, Set<Listener>>();
  state: ConnectionState = 'connecting';
  private ws: WebSocket | null = null;
  private live = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;
  private nextId = 1;
  private quiet: ReturnType<typeof setTimeout> | undefined;

  private readonly url: string;
  private readonly create: (url: string) => WebSocket;

  constructor(url: string, create: (url: string) => WebSocket) {
    this.url = url;
    this.create = create;
  }

  add(stream: string, listener: Listener) {
    let set = this.streams.get(stream);
    if (!set) {
      this.streams.set(stream, (set = new Set()));
    }
    set.add(listener);
    listener.onState?.(this.state);
    if (!this.ws) {
      this.open();
    } else {
      this.schedule();
    }
  }

  remove(stream: string, listener: Listener) {
    const set = this.streams.get(stream);
    if (!set?.delete(listener) || set.size) {
      return;
    }
    this.streams.delete(stream);
    this.schedule();
  }

  private setState(state: ConnectionState) {
    if (state === this.state) {
      return;
    }
    this.state = state;
    for (const set of this.streams.values()) {
      for (const l of set) {
        l.onState?.(state);
      }
    }
  }

  private open() {
    this.setState('connecting');
    const ws = (this.ws = this.create(this.url));
    this.live = new Set();
    ws.onopen = () => {
      this.attempt = 0;
      this.setState('open');
      this.heard(ws);
      this.flush();
    };
    ws.onmessage = (e) => {
      this.heard(ws);
      let msg: { stream?: string; data?: unknown };
      try {
        msg = JSON.parse(e.data as string);
      } catch {
        return;
      }
      if (!msg?.stream) {
        return;
      }
      const set = this.streams.get(msg.stream);
      if (set) {
        for (const l of set) {
          l.onMessage(msg.data);
        }
      }
    };
    ws.onclose = () => this.lost(ws);
  }

  private lost(ws: WebSocket) {
    if (this.ws !== ws) {
      return;
    }
    this.ws = null;
    clearTimeout(this.timer);
    this.timer = undefined;
    clearTimeout(this.quiet);
    if (this.streams.size === 0) {
      return;
    }
    this.setState('closed');
    setTimeout(() => this.open(), Math.min(30_000, 1000 * 2 ** this.attempt++));
  }

  private heard(ws: WebSocket) {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      if (this.ws !== ws || this.streams.size === 0) {
        return;
      }
      ws.send(JSON.stringify({ method: 'LIST_SUBSCRIPTIONS', id: this.nextId++ }));
      this.quiet = setTimeout(() => {
        ws.close();
        this.lost(ws);
      }, ANSWER_MS);
    }, QUIET_MS);
  }

  private schedule() {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.flush();
    }, FLUSH_MS);
  }

  // Sends one batch of differences between what is wanted and what the server streams; the rest follow on the next
  // tick, keeping under the message rate.
  private flush() {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) {
      return;
    }
    const add = [...this.streams.keys()].filter((s) => !this.live.has(s)).slice(0, BATCH);
    const drop = [...this.live].filter((s) => !this.streams.has(s)).slice(0, BATCH);
    if (add.length) {
      ws.send(JSON.stringify({ method: 'SUBSCRIBE', params: add, id: this.nextId++ }));
      this.heard(ws);
      for (const s of add) {
        this.live.add(s);
      }
    } else if (drop.length) {
      ws.send(JSON.stringify({ method: 'UNSUBSCRIBE', params: drop, id: this.nextId++ }));
      for (const s of drop) {
        this.live.delete(s);
      }
    }
    const more = [...this.streams.keys()].some((s) => !this.live.has(s)) || [...this.live].some((s) => !this.streams.has(s));
    if (more) {
      this.schedule();
    }
  }
}

export class BinanceStreams {
  private readonly connections: Connection[] = [];

  private readonly url: string;
  private readonly create: (url: string) => WebSocket;

  constructor(url: string, create: (url: string) => WebSocket = (u) => new WebSocket(u)) {
    this.url = url;
    this.create = create;
  }

  subscribe<T>(stream: string, onMessage: (data: T) => void, onState?: (s: ConnectionState) => void) {
    const listener: Listener = { onMessage: onMessage as (data: unknown) => void, onState };
    let conn = this.connections.find((c) => c.streams.has(stream));
    conn ??= this.connections.find((c) => c.streams.size < STREAMS_PER_CONNECTION);
    if (!conn) {
      this.connections.push((conn = new Connection(this.url, this.create)));
    }
    const host = conn;
    host.add(stream, listener);
    let done = false;
    return () => {
      if (done) {
        return;
      }
      done = true;
      host.remove(stream, listener);
    };
  }
}
