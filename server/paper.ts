import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  cancelOrder,
  closeOrderFor,
  modifyOrder,
  isAccount,
  newAccount,
  sanitizeAccount,
  onPrice,
  PaperError,
  placeOrder,
  reverseOrderFor,
  setExits,
  symbolsWatched,
  validateOrder,
  type Exits,
  type PaperAccount,
} from '../shared/paper.ts';
import { foreignQuote } from '../src/data/quote.ts';
import { parseSymbol, type Market } from '../src/data/symbols.ts';
import { HttpError, readJson, sendError, sendJson, type Handler } from './http.ts';
import { JsonFile } from './jsonFile.ts';
import type { PriceListener, PriceSource } from './prices.ts';

export type PaperBroadcast = (event: 'paper', data: PaperAccount) => void;
type SourceFactory = (onPrice: PriceListener) => PriceSource;

const MAX_CASH = 1e12;
const TRAIL_SAVE_MS = 1000;

export class PaperService {
  private account: PaperAccount;
  private readonly file: JsonFile<PaperAccount | null>;
  private readonly sources: Partial<Record<Market, PriceSource>> = {};
  private readonly last = new Map<string, number>();
  private readonly listeners = new Set<PaperBroadcast>();
  private readonly onTick: PriceListener;
  private trailed: ReturnType<typeof setTimeout> | undefined;

  constructor(dataDir: string, sources: Partial<Record<Market, SourceFactory>>) {
    this.file = new JsonFile(join(dataDir, 'paper.json'));
    const stored = this.file.read(null);
    this.account = isAccount(stored) ? stored : newAccount();
    this.onTick = (symbol, price) => this.tick(symbol, price);
    for (const [market, create] of Object.entries(sources) as [Market, SourceFactory][]) {
      this.sources[market] = create(this.onTick);
    }
    this.resubscribe();
  }

  snapshot() {
    return this.account;
  }

  subscribe(listener: PaperBroadcast) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setSource(market: Market, create: SourceFactory | null) {
    this.sources[market]?.close();
    if (create) {
      this.sources[market] = create(this.onTick);
    } else {
      delete this.sources[market];
    }
    this.resubscribe();
  }

  place(input: unknown, quote?: number) {
    const order = validateOrder(input);
    if (parseSymbol(order.symbol).market === 'spread') {
      throw new HttpError(400, 'Formulas of symbols can’t be traded.');
    }
    const foreign = foreignQuote(order.symbol);
    if (foreign) {
      throw new HttpError(400, `The practice account is in dollars, and this pair is priced in ${foreign}.`);
    }
    const prices = (s: string) => this.last.get(s) ?? (s === order.symbol && quote && quote > 0 ? quote : undefined);
    const placed = placeOrder(this.account, order, randomUUID(), Date.now(), prices);
    this.changed();
    const price = this.last.get(order.symbol);
    if (price !== undefined) {
      this.tick(order.symbol, price);
    }
    return placed;
  }

  cancel(id: string) {
    cancelOrder(this.account, id);
    this.changed();
  }

  move(id: string, price: number) {
    const order = modifyOrder(this.account, id, price, (s) => this.last.get(s));
    this.changed();
    const last = this.last.get(order.symbol);
    if (last !== undefined) {
      this.tick(order.symbol, last);
    }
    return order;
  }

  close(symbol: string, quote?: number, part?: number) {
    return this.place(closeOrderFor(this.account, symbol, part), quote);
  }

  reverse(symbol: string, quote?: number) {
    return this.place(reverseOrderFor(this.account, symbol), quote);
  }

  protect(symbol: string, exits: Exits, quote?: number) {
    setExits(this.account, symbol, exits, this.last.get(symbol) ?? quote, Date.now(), randomUUID);
    this.changed();
  }

  restore(value: unknown) {
    const account = sanitizeAccount(value);
    if (!account) {
      throw new PaperError('That isn’t a paper trading account.');
    }
    this.account = account;
    this.changed();
  }

  reset(cash: number) {
    if (!(cash > 0 && cash <= MAX_CASH)) {
      throw new PaperError('Starting cash must be more than 0.');
    }
    this.account = newAccount(cash);
    this.changed();
  }

  shutdown() {
    clearTimeout(this.trailed);
    for (const s of Object.values(this.sources)) {
      s?.close();
    }
  }

  private tick(symbol: string, price: number) {
    this.last.set(symbol, price);
    if (!this.account.orders.some((o) => o.symbol === symbol)) {
      return;
    }
    const { fills, moved } = onPrice(this.account, symbol, price, Date.now(), randomUUID);
    if (fills.length) {
      this.changed();
    } else if (moved) {
      this.trailed ??= setTimeout(() => {
        this.trailed = undefined;
        this.changed();
      }, TRAIL_SAVE_MS);
    }
  }

  flush() {
    return this.file.write(this.account);
  }

  private changed() {
    clearTimeout(this.trailed);
    this.trailed = undefined;
    void this.file.write(this.account);
    this.resubscribe();
    for (const l of this.listeners) {
      l('paper', this.account);
    }
  }

  private resubscribe() {
    const byMarket: Partial<Record<Market, string[]>> = {};
    for (const symbol of symbolsWatched(this.account)) {
      (byMarket[parseSymbol(symbol).market] ??= []).push(symbol);
    }
    for (const [market, source] of Object.entries(this.sources) as [Market, PriceSource][]) {
      source.setSymbols(byMarket[market] ?? []);
    }
    const watched = new Set(Object.values(byMarket).flat());
    for (const symbol of this.last.keys()) {
      if (!watched.has(symbol)) {
        this.last.delete(symbol);
      }
    }
  }
}

const quoteOf = (body: unknown) => {
  const q = (body as { quote?: unknown } | null)?.quote;
  return typeof q === 'number' && Number.isFinite(q) ? q : undefined;
};

export function createPaperApi(paper: PaperService): Handler {
  return async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path !== '/api/paper' && !path.startsWith('/api/paper/')) {
      return false;
    }
    const route = `${req.method} ${path}`;
    try {
      if (route === 'GET /api/paper') {
        return sendJson(res, 200, paper.snapshot());
      }
      if (route === 'POST /api/paper/orders') {
        const body = (await readJson(req, 4096)) as { order?: unknown } | null;
        return sendJson(res, 201, paper.place(body?.order, quoteOf(body)));
      }
      const held = /^\/api\/paper\/(close|reverse|exits)$/.exec(path)?.[1];
      if (held && req.method === 'POST') {
        const body = (await readJson(req, 1024)) as { symbol?: unknown; part?: number; takeProfit?: number; stopLoss?: number } | null;
        if (typeof body?.symbol !== 'string') {
          throw new HttpError(400, 'Expected { symbol }.');
        }
        const { symbol, part, takeProfit, stopLoss } = body;
        if (held === 'exits') {
          paper.protect(symbol, { takeProfit, stopLoss }, quoteOf(body));
          return sendJson(res, 200, paper.snapshot());
        }
        return sendJson(res, 201, held === 'close' ? paper.close(symbol, quoteOf(body), part) : paper.reverse(symbol, quoteOf(body)));
      }
      if (route === 'POST /api/paper/restore') {
        paper.restore(await readJson(req, 2_000_000));
        return sendJson(res, 200, paper.snapshot());
      }
      if (route === 'POST /api/paper/reset') {
        const body = (await readJson(req, 1024)) as { cash?: unknown } | null;
        paper.reset(Number(body?.cash));
        return sendJson(res, 200, paper.snapshot());
      }
      const cancel = /^\/api\/paper\/orders\/([0-9a-f-]{36})$/.exec(path);
      if (cancel && req.method === 'DELETE') {
        paper.cancel(cancel[1]);
        return sendJson(res, 200, { ok: true });
      }
      if (cancel && req.method === 'PATCH') {
        const body = (await readJson(req, 1024)) as { price?: unknown } | null;
        return sendJson(res, 200, paper.move(cancel[1], Number(body?.price)));
      }
      throw new HttpError(cancel ? 405 : 404, cancel ? 'Method not allowed' : 'Not found');
    } catch (e) {
      return sendError(res, e instanceof PaperError ? new HttpError(400, e.message) : e);
    }
  };
}
