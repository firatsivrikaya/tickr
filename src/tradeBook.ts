import { type Trade, type TradeChange, type TradeCopy } from '../shared/trades';
import { serverStream } from './data/serverStream';
import { loadTrades, saveTrades } from './portfolio';
import { read, write } from './storage';

const API = '/api/trades';
// Outside the settings' prefix: what this device still has to send, and the server's version it last saw.
const OUTBOX_KEY = 'tickr-trades-outbox';
const VERSION_KEY = 'tickr-trades-version';
const RETRY_MS = 15_000;
const MAX_RETRY_MS = 5 * 60_000;

const same = (a: Trade | null | undefined, b: Trade | null | undefined) => JSON.stringify(a) === JSON.stringify(b);

// The portfolio's trades: the server's copy with this device's unsent changes on top. A change made while the server
// can't be reached waits here. Without a server at all, as on a static deploy, the browser's copy is the only one.
export class TradeBook {
  trades: Trade[] = loadTrades();
  private outbox: Record<string, Trade | null> = read(OUTBOX_KEY) ?? {};
  private running: Promise<unknown> = Promise.resolve();
  private retry: ReturnType<typeof setTimeout> | undefined;
  private delay = RETRY_MS;
  private listening = false;
  private noServer = false;

  constructor(private readonly onChange: () => void) {}

  start() {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this.sync();
      }
    });
    return this.sync();
  }

  save(next: Trade[]) {
    const before = new Map(this.trades.map((t) => [t.id, t]));
    for (const t of next) {
      if (!same(t, before.get(t.id))) {
        this.outbox[t.id] = t;
      }
      before.delete(t.id);
    }
    for (const id of before.keys()) {
      this.outbox[id] = null;
    }
    write(OUTBOX_KEY, this.outbox);
    this.show(next);
    return this.sync();
  }

  private sync() {
    this.running = this.running.then(() => this.round());
    return this.running;
  }

  private async round() {
    clearTimeout(this.retry);
    if (this.noServer) {
      return;
    }
    const res = await fetch(API, { cache: 'no-store' }).catch(() => null);
    if (res?.status === 404) {
      this.noServer = true;
      return;
    }
    let copy = res?.ok ? ((await res.json().catch(() => null)) as TradeCopy | null) : null;
    if (copy) {
      this.listen();
      this.fill(copy);
      copy = await this.send(copy);
    }
    if (copy) {
      this.delay = RETRY_MS;
      this.take(copy);
    } else if (Object.keys(this.outbox).length) {
      this.retry = setTimeout(() => this.sync(), this.delay);
      this.delay = Math.min(this.delay * 2, MAX_RETRY_MS);
    }
  }

  // A device new to this store, or a server behind what this device last saw, may lack trades only this device holds.
  private fill(copy: TradeCopy) {
    const seen = read<number>(VERSION_KEY);
    if (seen !== null && copy.version >= seen) {
      return;
    }
    const held = new Set(copy.trades.map((t) => t.id));
    for (const t of this.trades) {
      if (!held.has(t.id) && !(t.id in this.outbox)) {
        this.outbox[t.id] = t;
      }
    }
    write(OUTBOX_KEY, this.outbox);
  }

  private async send(copy: TradeCopy): Promise<TradeCopy | null> {
    const sending = Object.entries(this.outbox);
    if (!sending.length) {
      return copy;
    }
    const change: TradeChange = {
      set: sending.flatMap(([, t]) => t ?? []),
      remove: sending.filter(([, t]) => t === null).map(([id]) => id),
    };
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
    }).catch(() => null);
    if (!res?.ok) {
      return null;
    }
    for (const [id, t] of sending) {
      if (same(this.outbox[id], t)) {
        delete this.outbox[id];
      }
    }
    write(OUTBOX_KEY, this.outbox);
    return (await res.json()) as TradeCopy;
  }

  private take(copy: TradeCopy) {
    write(VERSION_KEY, copy.version);
    const trades = new Map(copy.trades.map((t) => [t.id, t]));
    for (const [id, t] of Object.entries(this.outbox)) {
      if (t) {
        trades.set(id, t);
      } else {
        trades.delete(id);
      }
    }
    const next = [...trades.values()];
    const known = new Map(this.trades.map((t) => [t.id, t]));
    if (next.length !== this.trades.length || next.some((t) => !same(t, known.get(t.id)))) {
      this.show(next);
    }
  }

  private show(next: Trade[]) {
    this.trades = next;
    saveTrades(next);
    this.onChange();
  }

  private listen() {
    if (this.listening) {
      return;
    }
    this.listening = true;
    serverStream.wantTrades();
    serverStream.on('trades', (data: { version: number }) => {
      if (data.version !== read<number>(VERSION_KEY) || Object.keys(this.outbox).length) {
        void this.sync();
      }
    });
  }
}
