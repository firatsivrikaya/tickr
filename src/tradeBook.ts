import { type Trade, type TradeChange, type TradeCopy } from '../shared/trades';
import { serverStream } from './data/serverStream';
import { isOpening, loadTrades, saveTrades } from './portfolio';
import { read, write } from './storage';

const API = '/api/trades';
// Outside the settings' prefix: what this device still has to send, the store it last saw, and what a restored backup
// keeps, which only the server's copy can turn into removals.
const OUTBOX_KEY = 'tickr-trades-outbox';
const STORE_KEY = 'tickr-trades-store';
const RESTORED_KEY = 'tickr-trades-restored';
// Before stores had ids, a device knew its store by the version it last saw.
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
  private version: number | null = null;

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

  // A restore replaces everything, which may wait for a server that's down.
  restore(next: Trade[]) {
    for (const t of next) {
      this.outbox[t.id] = t;
    }
    write(OUTBOX_KEY, this.outbox);
    write(RESTORED_KEY, next.map((t) => t.id));
    this.show(next);
    return this.sync();
  }

  private sync() {
    this.running = this.running.then(() => this.round()).catch(() => this.later());
    return this.running;
  }

  private later() {
    this.retry = setTimeout(() => this.sync(), this.delay);
    this.delay = Math.min(this.delay * 2, MAX_RETRY_MS);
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
    if (res?.ok && !Array.isArray(copy?.trades)) {
      this.noServer = true;
      return;
    }
    if (copy) {
      this.listen();
      this.fill(copy);
      copy = await this.send(copy);
    }
    if (copy) {
      this.delay = RETRY_MS;
      this.take(copy);
    } else {
      this.later();
    }
  }

  // A device new to this store may hold trades only it knows. Holdings from before trades had dates are a starting
  // point, so they fill only an empty store.
  private fill(copy: TradeCopy) {
    const held = new Set(copy.trades.map((t) => t.id));
    const seen = read<number>(VERSION_KEY);
    if (read<string>(STORE_KEY) !== copy.store && (seen === null || copy.version < seen)) {
      for (const t of this.trades) {
        if (!held.has(t.id) && !(t.id in this.outbox) && !(held.size && isOpening(t))) {
          this.outbox[t.id] = t;
        }
      }
    }
    const restored = read<string[]>(RESTORED_KEY);
    if (restored) {
      const kept = new Set(restored);
      for (const id of held) {
        if (!kept.has(id)) {
          this.outbox[id] = null;
        }
      }
      write(RESTORED_KEY, null);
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
    const sent = (await res.json().catch(() => null)) as TradeCopy | null;
    if (!Array.isArray(sent?.trades)) {
      return null;
    }
    for (const [id, t] of sending) {
      if (same(this.outbox[id], t)) {
        delete this.outbox[id];
      }
    }
    write(OUTBOX_KEY, this.outbox);
    return sent;
  }

  private take(copy: TradeCopy) {
    write(STORE_KEY, copy.store);
    write(VERSION_KEY, null);
    this.version = copy.version;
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
      if (data.version !== this.version || Object.keys(this.outbox).length) {
        void this.sync();
      }
    });
  }
}
