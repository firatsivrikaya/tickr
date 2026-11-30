import type { AlertCheck } from '../shared/health.ts';
import { join } from 'node:path';
import type { AlertEvent } from '../shared/alerts.ts';
import { holdingsOf, inTodaysShares, lotsOf, valuate, type Holding, type Lot, type Quote, type Splits } from '../shared/portfolio.ts';
import { dollars, parsePortfolioAlert, signedDollars, type PortfolioAlert } from '../shared/portfolioAlert.ts';
import type { Trade, TradeCopy } from '../shared/trades.ts';
import { parseSymbol, tickerOf, type Market } from '../src/data/symbols.ts';
import type { Split } from '../src/data/types.ts';
import type { AlpacaClient } from './alpaca.ts';
import { HttpError, readJson, sendError, sendJson, type Handler } from './http.ts';
import { JsonFile } from './jsonFile.ts';
import type { PriceListener, PriceSource } from './prices.ts';

type SourceFactory = (onPrice: PriceListener) => PriceSource;
export type SplitsLoader = (symbols: string[]) => Promise<Splits>;
type TradeSource = { readonly current: TradeCopy; subscribe(listener: (copy: TradeCopy) => void): () => void };

export interface PortfolioAlertOptions {
  dataDir: string;
  sources: Partial<Record<Market, SourceFactory>>;
  trades: TradeSource;
  splits: SplitsLoader | null;
  onEvent: (event: AlertEvent) => void;
}

const DAY = 86_400_000;
// Newly watched symbols answer one by one, so the portfolio is looked at once they all have, or after this long.
const SETTLE_MS = 30_000;
// Once a condition has fired it says nothing more until its value eases back under this share of its threshold, so
// a price wobbling on the line says so once.
const REARM = 0.8;

const percent = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`;

class Edges {
  private readonly armed = new Map<string, boolean>();

  look(key: string, value: number, threshold: number) {
    const armed = this.armed.get(key) ?? true;
    if (value >= threshold) {
      this.armed.set(key, false);
      return armed;
    }
    if (value < REARM * threshold) {
      this.armed.set(key, true);
    }
    return false;
  }

  keep(keys: Set<string>) {
    for (const key of this.armed.keys()) {
      if (!keys.has(key)) {
        this.armed.delete(key);
      }
    }
  }

  reset() {
    this.armed.clear();
  }
}

// Values the server's copy of the trades at the same day quotes the portfolio panel shows, and reports each condition
// as it starts to hold. A server start only records where things stand, so a loss that already stands isn't news.
export class PortfolioAlertService {
  private rule: PortfolioAlert | null;
  private checked: number | null = null;
  private readonly file: JsonFile<PortfolioAlert | null>;
  private readonly sources: Partial<Record<Market, PriceSource>> = {};
  private readonly onTick: PriceListener;
  private readonly onEvent: (event: AlertEvent) => void;
  private trades: Trade[];
  private readonly unsubscribe: () => void;
  private loadSplits: SplitsLoader | null;
  private splits: Splits = new Map();
  private splitsTimer: ReturnType<typeof setInterval> | undefined;
  private holdings: Holding[] = [];
  private lots = new Map<string, Lot[]>();
  private watched = new Set<string>();
  private readonly quotes = new Map<string, Quote>();
  private readonly edges = new Edges();
  private quiet: { timer: ReturnType<typeof setTimeout>; record: boolean } | null = null;

  constructor(options: PortfolioAlertOptions) {
    this.file = new JsonFile(join(options.dataDir, 'portfolio-alert.json'));
    this.rule = this.load();
    this.onEvent = options.onEvent;
    this.loadSplits = options.splits;
    this.onTick = (symbol, price, quote) => this.tick(symbol, quote ?? { price });
    for (const [market, create] of Object.entries(options.sources) as [Market, SourceFactory][]) {
      this.sources[market] = create(this.onTick);
    }
    this.trades = options.trades.current.trades;
    this.unsubscribe = options.trades.subscribe((copy) => this.setTrades(copy.trades));
    this.rebuild(true);
  }

  checks(): AlertCheck[] {
    return this.rule?.active ? [{ id: 'portfolio', kind: 'portfolio', subject: 'Portfolio', checked: this.checked }] : [];
  }

  private load() {
    const saved = this.file.read(null);
    const rule = parsePortfolioAlert(saved);
    if (saved !== null && !rule) {
      console.error(`[alerts] portfolio-alert.json holds an invalid rule; ${this.file.keepCopy('invalid')}`);
    }
    return rule;
  }

  start() {
    this.splitsTimer ??= setInterval(() => void this.refreshSplits(), DAY);
    this.splitsTimer.unref();
    return this.refreshSplits();
  }

  close() {
    clearInterval(this.splitsTimer);
    this.splitsTimer = undefined;
    this.endQuiet();
    this.unsubscribe();
    for (const source of Object.values(this.sources)) {
      source.close();
    }
  }

  current() {
    return this.rule;
  }

  save(rule: PortfolioAlert) {
    this.rule = rule;
    void this.file.write(rule);
    this.edges.reset();
    this.resubscribe();
    this.evaluate();
    return rule;
  }

  remove() {
    this.rule = null;
    void this.file.write(null);
    this.edges.reset();
    this.resubscribe();
  }

  setSource(market: Market, create: SourceFactory | null) {
    this.sources[market]?.close();
    if (create) {
      this.sources[market] = create(this.onTick);
    } else {
      delete this.sources[market];
    }
    this.watched = new Set();
    this.resubscribe();
  }

  setSplits(load: SplitsLoader | null) {
    this.loadSplits = load;
    void this.refreshSplits();
  }

  flush() {
    return this.file.write(this.rule);
  }

  private usSymbols() {
    return [...new Set(this.trades.map((t) => t.symbol))].filter((s) => parseSymbol(s).market === 'us');
  }

  private async refreshSplits() {
    const symbols = this.usSymbols();
    if (!this.loadSplits || !symbols.length) {
      return;
    }
    const found = await this.loadSplits(symbols).catch(() => null);
    if (found) {
      this.splits = found;
      this.rebuild();
    }
  }

  private setTrades(trades: Trade[]) {
    this.trades = trades;
    this.rebuild();
    if (this.usSymbols().some((s) => !this.splits.has(s))) {
      void this.refreshSplits();
    }
  }

  private rebuild(starting = false) {
    const shares = inTodaysShares(this.trades, this.splits);
    this.holdings = holdingsOf(shares);
    this.lots = lotsOf(shares);
    this.edges.keep(new Set(['loss', ...this.holdings.map((h) => `move:${h.symbol}`)]));
    this.resubscribe(starting);
    this.evaluate();
  }

  // Held symbols are watched while there is a rule, paused or not, so an edit is judged on warm quotes at once.
  private resubscribe(record = false) {
    const watched = this.rule ? this.holdings.map((h) => h.symbol) : [];
    const byMarket: Partial<Record<Market, string[]>> = {};
    for (const symbol of watched) {
      (byMarket[parseSymbol(symbol).market] ??= []).push(symbol);
    }
    for (const [market, source] of Object.entries(this.sources) as [Market, PriceSource][]) {
      source.setSymbols(byMarket[market] ?? []);
    }
    if (watched.some((s) => !this.watched.has(s))) {
      this.beQuiet(record);
    }
    this.watched = new Set(watched);
    for (const symbol of this.quotes.keys()) {
      if (!this.watched.has(symbol)) {
        this.quotes.delete(symbol);
      }
    }
  }

  private beQuiet(record: boolean) {
    const timer = setTimeout(() => this.endQuiet(), SETTLE_MS);
    timer.unref();
    const wasRecording = this.quiet ? this.quiet.record : true;
    clearTimeout(this.quiet?.timer);
    this.quiet = { timer, record: record && wasRecording };
  }

  private endQuiet() {
    if (!this.quiet) {
      return;
    }
    const { timer, record } = this.quiet;
    clearTimeout(timer);
    this.quiet = null;
    this.evaluate(record);
  }

  private tick(symbol: string, quote: Quote) {
    if (!this.watched.has(symbol)) {
      return;
    }
    this.quotes.set(symbol, quote);
    if (this.quiet) {
      if ([...this.watched].every((s) => this.quotes.has(s))) {
        this.endQuiet();
      }
      return;
    }
    this.evaluate();
  }

  private evaluate(record = false) {
    const rule = this.rule;
    if (!rule?.active || this.quiet) {
      return;
    }
    const now = Date.now();
    this.checked = now;
    const v = valuate(this.holdings, (s) => this.quotes.get(s), this.lots, now);
    const events: AlertEvent[] = [];
    const event = (symbol: string, text: string, price: number): AlertEvent => ({
      alertId: 'portfolio',
      symbol,
      text,
      price,
      time: now,
      message: rule.message ?? text,
    });
    if (rule.lossOver !== null && this.edges.look('loss', -v.today, rule.lossOver)) {
      const before = v.value - v.today;
      const pct = before > 0 ? ` (${percent((v.today / before) * 100)})` : '';
      events.push(event('', `Portfolio down ${dollars(-v.today)} today${pct}`, v.value));
    }
    if (rule.moveOver !== null) {
      for (const r of v.rows) {
        const before = r.value - r.today;
        const pct = before > 0 ? (r.today / before) * 100 : 0;
        if (this.edges.look(`move:${r.symbol}`, Math.abs(pct), rule.moveOver)) {
          events.push(event(r.symbol, `${tickerOf(r.symbol)} ${percent(pct)} today (${signedDollars(r.today)})`, r.price));
        }
      }
    }
    if (!record) {
      for (const e of events) {
        this.onEvent(e);
      }
    }
  }
}

export const alpacaSplits =
  (client: Pick<AlpacaClient, 'actionsMany'>): SplitsLoader =>
  async (symbols) => {
    const found = await client.actionsMany(symbols.map(tickerOf));
    const out = new Map<string, Split[]>();
    found.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        out.set(symbols[i], r.value.splits.map((s) => ({ date: s.d, ratio: s.to / s.from })));
      }
    });
    return out;
  };

export function createPortfolioAlertApi(service: PortfolioAlertService): Handler {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/portfolio-alert') {
      return false;
    }
    try {
      if (req.method === 'GET') {
        return sendJson(res, 200, service.current());
      }
      if (req.method === 'PUT') {
        const rule = parsePortfolioAlert(await readJson(req, 4096));
        if (!rule) {
          throw new HttpError(400, 'Invalid portfolio alert');
        }
        return sendJson(res, 200, service.save(rule));
      }
      if (req.method === 'DELETE') {
        service.remove();
        return sendJson(res, 200, null);
      }
      throw new HttpError(405, 'Method not allowed');
    } catch (e) {
      return sendError(res, e);
    }
  };
}
