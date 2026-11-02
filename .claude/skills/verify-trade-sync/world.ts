import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { flushAll } from '@repo/server/jsonFile.ts';
import { SettingsStore } from '@repo/server/settings.ts';
import { TradeStore } from '@repo/server/trades.ts';
import { TRADES_KEY, type Trade, type TradeCopy } from '@repo/shared/trades.ts';
import { applyBackup, createBackup, type Backup } from '@repo/src/backup.ts';
import { takePendingRestore } from '@repo/src/pendingRestore.ts';
import { TradeBook } from '@repo/src/tradeBook.ts';

export const trade = (id: string, qty = 1): Trade => ({ id, symbol: 'NASDAQ:AAPL', side: 'buy', qty, price: 100, time: 1000 });
export const ids = (trades: Trade[]) => trades.map((t) => t.id).sort();

type Stream = { version: number; store: string };

interface Request {
  method: string;
  body: string;
  reply?: string;
  status: number;
  answered?: Promise<void>;
  resolve: (r: Response) => void;
  reject: (e: Error) => void;
}

interface Tab {
  book: TradeBook;
  device: string;
  request: Request | null;
  onTrades: ((data: Stream) => void) | null;
  event: Stream | null;
  live: boolean;
}

interface PendingWrite {
  go: () => void;
  fail: () => void;
}

const turn = () => new Promise((r) => setTimeout(r, 0));

// One method per TradeSync.tla action, so a counterexample replays line by line. The real TradeBook, TradeStore,
// JsonFile and backup code run; only the browser's fetch, storage and the event stream are in the harness's hands, and
// the moment a queued JsonFile.save starts, so a server can stop with a change in memory that never reached the file.
export class World {
  private readonly dir = mkdtempSync(join(tmpdir(), 'tickr-replay-'));
  private readonly file = join(this.dir, 'trades.json');
  private store: TradeStore | null = null;
  private writes: PendingWrite[] = [];
  private readonly storage = new Map<string, Map<string, string>>();
  private readonly tabs = new Map<string, Tab>();
  private device = '';
  private tab = '';

  constructor() {
    vi.stubGlobal('document', { hidden: false, addEventListener: () => {} });
    const bytes = () => this.bytes();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => bytes().get(k) ?? null,
      setItem: (k: string, v: string) => void bytes().set(k, v),
      removeItem: (k: string) => void bytes().delete(k),
      key: (i: number) => [...bytes().keys()][i] ?? null,
      get length() {
        return bytes().size;
      },
    });
    vi.stubGlobal('fetch', (_: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        this.at(this.tab).request = { method: init?.method ?? 'GET', body: String(init?.body ?? ''), status: 200, resolve, reject };
      }));
    this.serverStarts();
  }

  listen(handler: (data: Stream) => void) {
    const tab = this.at(this.tab);
    tab.onTrades = handler;
    tab.live = true;
  }

  async end() {
    await this.serverStops();
    await flushAll();
    rmSync(this.dir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  }

  private bytes() {
    let found = this.storage.get(this.device);
    if (!found) {
      found = new Map();
      this.storage.set(this.device, found);
    }
    return found;
  }

  private at(name: string) {
    return this.tabs.get(name)!;
  }

  private enter(name: string) {
    this.tab = name;
    this.device = this.at(name).device;
  }

  seed(device: string, key: string, value: unknown) {
    this.device = device;
    this.bytes().set(key, JSON.stringify(value));
  }

  // Page(): a new TradeBook, whose start() issues the first GET.
  async open(name: string, device = name) {
    this.tabs.set(name, { book: null as unknown as TradeBook, device, request: null, onTrades: null, event: null, live: false });
    this.enter(name);
    this.at(name).book = new TradeBook(() => {});
    void this.at(name).book.start();
    await turn();
  }

  shown(name: string) {
    return ids(this.at(name).book.trades);
  }

  stored(device: string) {
    this.device = device;
    return ids(JSON.parse(this.bytes().get(TRADES_KEY) ?? '[]') as Trade[]);
  }

  held() {
    return ids(this.store!.current.trades);
  }

  heldQty(id: string) {
    return this.store!.current.trades.find((t) => t.id === id)?.qty;
  }

  storeId() {
    return this.store!.current.store;
  }

  version() {
    return this.store!.current.version;
  }

  // OwnerAdds, OwnerEdits, OwnerDeletes.
  async save(name: string, change: (trades: Trade[]) => Trade[]) {
    this.enter(name);
    const { book } = this.at(name);
    void book.save(change(book.trades));
    await turn();
  }

  // OwnerTakesBackup.
  backup(name: string): Backup {
    this.enter(name);
    return createBackup(localStorage, undefined);
  }

  // OwnerRestores: the real applyBackup, then the reload.
  async ownerRestores(name: string, backup: Backup) {
    this.enter(name);
    applyBackup(localStorage, backup, null);
    await this.open(name, this.device);
  }

  // FinishStart.
  async finishStart(name: string) {
    this.enter(name);
    const pending = takePendingRestore(localStorage);
    if (pending?.trades) {
      void this.at(name).book.restore(pending.trades);
    }
    await turn();
  }

  // OwnerRestores and FinishStart together, for a page whose start has settled.
  async restore(name: string, trades: Trade[]) {
    this.enter(name);
    void this.at(name).book.restore(trades);
    await turn();
  }

  // ServerAnswersGet, or ServerAppliesChange: the change is in memory and its write queued.
  serverReceives(name: string) {
    const request = this.at(name).request!;
    if (request.method === 'POST') {
      request.answered = this.store!.change(JSON.parse(request.body)).then(
        (copy) => {
          request.reply = JSON.stringify(copy);
        },
        () => {
          request.status = 500;
          request.reply = '{"error":"disk full"}';
        },
      );
    } else {
      request.reply = JSON.stringify(this.store!.current);
    }
  }

  // FileWritten: the oldest queued write lands, then the stream and the reply go out.
  async fileWritten(owner?: string) {
    this.writes.shift()!.go();
    await flushAll();
    await (owner ? this.at(owner).request?.answered : undefined);
    await turn();
  }

  answered(name: string) {
    return this.at(name).request?.reply !== undefined;
  }

  // FileWriteFails.
  async fileWriteFails(owner: string) {
    this.writes.shift()!.fail();
    await this.at(owner).request?.answered;
    await turn();
  }

  // Both of the above with nothing in between.
  async serverAnswers(name: string) {
    this.serverReceives(name);
    if (this.at(name).request!.method === 'POST') {
      await this.fileWritten(name);
    }
  }

  // TabGetsCopy, TabGetsAnswer.
  async tabGets(name: string) {
    this.enter(name);
    const tab = this.at(name);
    const request = tab.request!;
    tab.request = null;
    request.resolve(new Response(request.reply, { status: request.status, headers: { 'Content-Type': 'application/json' } }));
    await turn();
    await turn();
  }

  // A whole round with nothing in between.
  async round(name: string) {
    for (let i = 0; i < 4 && this.at(name).request; i++) {
      await this.serverAnswers(name);
      await this.tabGets(name);
    }
  }

  // BadReply: something in front of the server answers in its place.
  async badReply(name: string, status = 200) {
    this.enter(name);
    const tab = this.at(name);
    const request = tab.request!;
    tab.request = null;
    request.resolve(new Response('<html>', { status }));
    await turn();
    await turn();
  }

  requesting(name: string) {
    return this.at(name).request !== null;
  }

  // RequestFails.
  async fails(name: string) {
    this.enter(name);
    const tab = this.at(name);
    const request = tab.request!;
    tab.request = null;
    request.reject(new TypeError('Failed to fetch'));
    await turn();
    await turn();
  }

  // TabShown, RetryFires: another round starts.
  async tabShown(name: string) {
    this.enter(name);
    void (this.at(name).book as unknown as { sync(): Promise<unknown> }).sync();
    await turn();
  }

  // StreamConnects: a new stream starts with the server's current version and store.
  streamConnects(name: string) {
    const { version, store } = this.store!.current;
    this.at(name).event = { version, store };
    this.at(name).live = true;
  }

  // StreamEvent.
  async streamEvent(name: string) {
    this.enter(name);
    const tab = this.at(name);
    const event = tab.event;
    tab.event = null;
    if (event) {
      tab.onTrades?.(event);
    }
    await turn();
  }

  // ServerStops. Writes that hadn't started never land.
  async serverStops() {
    this.writes = [];
    await flushAll();
    this.store = null;
    for (const tab of this.tabs.values()) {
      tab.event = null;
      tab.live = false;
    }
  }

  serverLosesData() {
    rmSync(this.file, { force: true });
  }

  hasFile() {
    return existsSync(this.file);
  }

  serverStarts() {
    const store = new TradeStore(this.dir, new SettingsStore(this.dir));
    const file = (store as unknown as { file: { save(c: TradeCopy): Promise<void> } }).file;
    const save = file.save.bind(file);
    file.save = (copy) =>
      new Promise<void>((resolve, reject) => {
        this.writes.push({ go: () => void save(copy).then(resolve, reject), fail: () => reject(new Error('disk full')) });
      });
    store.subscribe(({ version, store: id }) => {
      for (const tab of this.tabs.values()) {
        if (tab.live) {
          tab.event = { version, store: id };
        }
      }
    });
    this.store = store;
  }
}
