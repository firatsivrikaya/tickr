import type { ConnectionState } from './types.ts';

// Binance allows 1024 streams per connection and 5 messages a second from the client, so subscriptions are batched
// and sent at most every 250 ms.
const STREAMS_PER_CONNECTION = 1000;
const FLUSH_MS = 250;
const BATCH = 200;
const IDLE_CLOSE_MS = 60_000;

type Listener = { onMessage: (data: unknown) => void; onState?: (s: ConnectionState) => void };

// One connection carrying many streams. Streams come and go by SUBSCRIBE and UNSUBSCRIBE messages instead of a
// socket each: closing sockets as charts change made the browser log "Ping received after close" whenever Binance's
// keep-alive ping crossed the close.
class Connection {
  readonly streams = new Map<string, Set<Listener>>();
  state: ConnectionState = 'connecting';
  private ws: WebSocket | null = null;
  private live = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;
  private nextId = 1;

  private readonly url: string;
  private readonly create: (url: string) => WebSocket;

  constructor(url: string, create: (url: string) => WebSocket) {
    this.url = url;
    this.create = create;
  }

  add(stream: string, listener: Listener) {
    clearTimeout(this.idle);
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
    if (this.streams.size === 0) {
      this.idle = setTimeout(() => this.shut(), IDLE_CLOSE_MS);
    }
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
      this.flush();
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data as string) as { stream?: string; data?: unknown };
      if (!msg.stream) {
        return;
      }
      const set = this.streams.get(msg.stream);
      if (set) {
        for (const l of set) {
          l.onMessage(msg.data);
        }
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) {
        return;
      }
      this.ws = null;
      clearTimeout(this.timer);
      this.timer = undefined;
      if (this.streams.size === 0) {
        return;
      }
      this.setState('closed');
      this.retry = setTimeout(() => this.open(), Math.min(30_000, 1000 * 2 ** this.attempt++));
    };
  }

  private shut() {
    const ws = this.ws;
    if (!ws || this.streams.size) {
      return;
    }
    this.ws = null;
    clearTimeout(this.timer);
    clearTimeout(this.retry);
    ws.onmessage = null;
    ws.onclose = null;
    ws.close();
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
