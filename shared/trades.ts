export interface Trade {
  id: string;
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  time: number;
  fee?: number;
  // The id of its portfolio, '' for the first one. A trade saved without one stays in the portfolio it's in, and one
  // whose portfolio is gone counts in the first, so deleting a portfolio touches no trade.
  portfolio?: string;
}

// The first portfolio always exists. It's only here, under the id '', once it has been renamed.
export interface Portfolio {
  id: string;
  name: string;
}

export interface TradeCopy {
  // Set when a store is created. A version restarts with a new store and can pass an old one's, so this tells them apart.
  store: string;
  version: number;
  trades: Trade[];
  portfolios?: Portfolio[];
  // Ids deleted from this store, so a device that hadn't heard can't bring one back by editing or resending it.
  removed?: string[];
  // The last restore applied, so a retry after a lost reply doesn't apply it over what came since.
  restored?: string;
}

export interface TradeChange {
  set: Trade[];
  remove: string[];
  // A restored backup: everything held gives way to this, as one step, before `set` and `remove` apply. It's the one
  // thing that brings a deleted trade back.
  replace?: { id: string; trades: Trade[]; portfolios?: Portfolio[] };
  portfolios?: { set: Portfolio[]; remove: string[] };
}

export const TRADES_KEY = 'tickr:portfolio:trades:v1';

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

export const isTrade = (t: Partial<Trade> | null | undefined): t is Trade =>
  !!t &&
  typeof t.id === 'string' &&
  typeof t.symbol === 'string' &&
  (t.side === 'buy' || t.side === 'sell') &&
  positive(t.qty) &&
  typeof t.price === 'number' &&
  t.price >= 0 &&
  Number.isFinite(t.price) &&
  positive(t.time) &&
  (t.fee === undefined || (typeof t.fee === 'number' && Number.isFinite(t.fee) && t.fee >= 0));

export const isPortfolio = (p: Partial<Portfolio> | null | undefined): p is Portfolio =>
  !!p && typeof p.id === 'string' && typeof p.name === 'string' && p.name !== '';

export const keepPortfolio = (t: Trade, held: Trade | null | undefined): Trade =>
  typeof t.portfolio === 'string' || typeof held?.portfolio !== 'string' ? t : { ...t, portfolio: held.portfolio };

const isPortfolios = (v: unknown): v is Portfolio[] => Array.isArray(v) && v.every((p) => isPortfolio(p));

// A program may have sent any value here before the field meant anything, so one that isn't an id counts as unsaid.
function withReadablePortfolio(t: Trade): Trade {
  if (t.portfolio === undefined || typeof t.portfolio === 'string') {
    return t;
  }
  const { portfolio: _, ...rest } = t;
  return rest;
}

export function parseTradeChange(body: unknown): TradeChange | null {
  const c = body as Partial<TradeChange> | null;
  const valid =
    Array.isArray(c?.set) &&
    Array.isArray(c?.remove) &&
    c.set.every((t) => isTrade(t)) &&
    c.remove.every((id) => typeof id === 'string') &&
    (c.replace === undefined ||
      (typeof c.replace?.id === 'string' &&
        Array.isArray(c.replace?.trades) &&
        c.replace.trades.every((t) => isTrade(t)) &&
        (c.replace.portfolios === undefined || isPortfolios(c.replace.portfolios)))) &&
    (c.portfolios === undefined ||
      (isPortfolios(c.portfolios?.set) && Array.isArray(c.portfolios.remove) && c.portfolios.remove.every((id) => typeof id === 'string')));
  return valid
    ? {
        set: c.set!.map(withReadablePortfolio),
        remove: c.remove!,
        ...(c.replace ? { replace: { ...c.replace, trades: c.replace.trades.map(withReadablePortfolio) } } : {}),
        ...(c.portfolios ? { portfolios: c.portfolios } : {}),
      }
    : null;
}

export function applyTradeChange(copy: TradeCopy, change: TradeChange): TradeCopy {
  const replace = change.replace?.id === copy.restored ? undefined : change.replace;
  const held = new Map(copy.trades.map((t) => [t.id, t]));
  // A backup without portfolios is from before there were any, and says nothing of where its trades belong.
  const trades = replace ? new Map(replace.trades.map((t) => [t.id, replace.portfolios ? t : keepPortfolio(t, held.get(t.id))])) : held;
  const removed = new Set(copy.removed);
  if (replace) {
    for (const t of copy.trades) {
      removed.add(t.id);
    }
    for (const id of trades.keys()) {
      removed.delete(id);
    }
  }
  for (const id of change.remove) {
    trades.delete(id);
    removed.add(id);
  }
  for (const t of change.set) {
    // Sent with the restore by the device that asked for it, so it's newer than what the restore undid. On a retry
    // it isn't: the store has moved on, and a deletion since then stands.
    if (replace) {
      removed.delete(t.id);
    }
    if (!removed.has(t.id)) {
      trades.set(t.id, keepPortfolio(t, trades.get(t.id)));
    }
  }
  const portfolios = new Map((replace?.portfolios ?? copy.portfolios ?? []).map((p) => [p.id, p]));
  for (const id of change.portfolios?.remove ?? []) {
    portfolios.delete(id);
  }
  for (const p of change.portfolios?.set ?? []) {
    portfolios.set(p.id, p);
  }
  const restored = change.replace?.id ?? copy.restored;
  return {
    ...copy,
    version: copy.version + 1,
    trades: [...trades.values()],
    removed: [...removed],
    ...(portfolios.size || copy.portfolios ? { portfolios: [...portfolios.values()] } : {}),
    ...(restored ? { restored } : {}),
  };
}
