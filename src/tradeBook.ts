import { isPortfolio, keepPortfolio, type Portfolio, type Trade, type TradeChange, type TradeCopy } from '../shared/trades';
import { serverStream } from './data/serverStream';
import { isOpening, loadTrades, newTradeId, saveTrades } from './portfolio';
import { KEYS } from './keys';
import { changed, Outbox } from './outbox';
import { read, write } from './storage';

const API = '/api/trades';
const RETRY_MS = 15_000;
const MAX_RETRY_MS = 5 * 60_000;

function loadPortfolios() {
  const stored = read<Portfolio[]>(KEYS.portfolios);
  return Array.isArray(stored) ? stored.filter((p) => isPortfolio(p)) : [];
}

export class TradeBook {
  trades: Trade[] = loadTrades();
  portfolios: Portfolio[] = loadPortfolios();
  private readonly outbox = new Outbox<Trade>(KEYS.tradesOutbox, keepPortfolio);
  private readonly portfolioOutbox = new Outbox<Portfolio>(KEYS.portfoliosOutbox);
  private running: Promise<unknown> = Promise.resolve();
  private retry: ReturnType<typeof setTimeout> | undefined;
  private delay = RETRY_MS;
  private listening = false;
  private noServer = false;
  private version: number | null = null;
  private store: string | null = read(KEYS.tradesStore);
  private restoring: NonNullable<TradeChange['replace']> | null = read(KEYS.tradesRestored);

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
    this.outbox.record(next, this.trades);
    this.show(next, this.portfolios);
    return this.sync();
  }

  savePortfolios(next: Portfolio[]) {
    this.portfolioOutbox.record(next, this.portfolios);
    this.show(this.trades, next);
    return this.sync();
  }

  // A restore replaces everything in one step on the server, which may be down. Changes made since go after it. A
  // backup from before portfolios leaves them as they are.
  restore(next: Trade[], portfolios?: Portfolio[]) {
    this.outbox.clear();
    if (portfolios) {
      this.portfolioOutbox.clear();
    }
    this.restoring = { id: newTradeId(), trades: next, ...(portfolios ? { portfolios } : {}) };
    write(KEYS.tradesRestored, this.restoring);
    this.show(next, portfolios ?? this.portfolios);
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
    if (res?.status === 404 && this.version === null) {
      this.noServer = true;
      return;
    }
    let copy = res?.ok ? ((await res.json().catch(() => null)) as TradeCopy | null) : null;
    if (res?.ok && !Array.isArray(copy?.trades)) {
      // A static host answers any path with its page; once a server has answered, this is only a bad reply.
      if (this.version === null) {
        this.noServer = true;
      } else {
        this.later();
      }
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

  // Holdings from before trades had dates are only a starting point, so they fill only an empty store.
  private fill(copy: TradeCopy) {
    const seen = read<number>(KEYS.tradesVersion);
    if (this.restoring || this.store === copy.store || (seen !== null && copy.version >= seen)) {
      return;
    }
    this.outbox.offer(this.trades, copy.trades, (t, held) => {
      if (held) {
        const placed = keepPortfolio(held, t);
        return placed === held ? undefined : placed;
      }
      return copy.trades.length && isOpening(t) ? undefined : t;
    });
    this.portfolioOutbox.offer(this.portfolios, copy.portfolios ?? [], (p, held) => (held ? undefined : p));
  }

  private async send(copy: TradeCopy): Promise<TradeCopy | null> {
    const trades = this.outbox.sending();
    const portfolios = this.portfolioOutbox.sending();
    const replace = this.restoring;
    if (!trades.sent.length && !portfolios.sent.length && !replace) {
      return copy;
    }
    const change: TradeChange = {
      set: trades.set,
      remove: trades.remove,
      ...(portfolios.sent.length ? { portfolios: { set: portfolios.set, remove: portfolios.remove } } : {}),
      ...(replace ? { replace } : {}),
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
    this.outbox.settle(trades.sent);
    this.portfolioOutbox.settle(portfolios.sent);
    if (replace && this.restoring === replace) {
      this.restoring = null;
      write(KEYS.tradesRestored, null);
    }
    // The store changed under this round, so what only this device holds still has to be offered to the new one.
    return sent.store === copy.store ? sent : null;
  }

  private take(copy: TradeCopy) {
    this.store = copy.store;
    write(KEYS.tradesStore, copy.store);
    write(KEYS.tradesVersion, null);
    this.version = copy.version;
    if (this.restoring) {
      return;
    }
    const trades = this.outbox.over(copy.trades);
    const portfolios = this.portfolioOutbox.over(copy.portfolios ?? []);
    if (changed(trades, this.trades) || changed(portfolios, this.portfolios)) {
      this.show(trades, portfolios);
    }
  }

  private show(trades: Trade[], portfolios: Portfolio[]) {
    this.trades = trades;
    this.portfolios = portfolios;
    saveTrades(trades);
    write(KEYS.portfolios, portfolios);
    this.onChange();
  }

  private listen() {
    if (this.listening) {
      return;
    }
    this.listening = true;
    serverStream.wantTrades();
    serverStream.on('ledger', (data: { version: number; store: string }) => {
      if (data.version !== this.version || data.store !== this.store || this.outbox.size || this.portfolioOutbox.size) {
        void this.sync();
      }
    });
  }
}
