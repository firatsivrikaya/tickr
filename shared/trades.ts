export interface Trade {
  id: string;
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  time: number;
  fee?: number;
  portfolio?: string;
}

export interface Portfolio {
  id: string;
  name: string;
}

export interface TradeCopy {
  store: string;
  version: number;
  trades: Trade[];
  portfolios?: Portfolio[];
  removed?: string[];
  restored?: string;
}

export interface TradeChange {
  set: Trade[];
  remove: string[];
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
