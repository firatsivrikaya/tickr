export interface Trade {
  id: string;
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  time: number;
  fee?: number;
  portfolio?: string;
  note?: string;
  tags?: string[];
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

export const MAX_NOTE = 2000;
export const MAX_TAGS = 10;
export const MAX_TAG = 30;

// What a trade may carry beyond its figures. One without it comes from a tickr that doesn't know it, so nothing is lost.
const EXTRAS: { [K in 'portfolio' | 'note' | 'tags']: (v: unknown) => boolean } = {
  portfolio: (v) => typeof v === 'string',
  note: (v) => typeof v === 'string' && v.length <= MAX_NOTE,
  tags: (v) => Array.isArray(v) && v.length <= MAX_TAGS && v.every((t) => typeof t === 'string' && t !== '' && t.length <= MAX_TAG),
};
const EXTRA_KEYS = Object.keys(EXTRAS) as (keyof typeof EXTRAS)[];

export function keepKnown(t: Trade, held: Trade | null | undefined): Trade {
  const missing = EXTRA_KEYS.filter((k) => t[k] === undefined && held?.[k] !== undefined);
  return missing.length ? { ...t, ...Object.fromEntries(missing.map((k) => [k, held![k]])) } : t;
}

const isPortfolios = (v: unknown): v is Portfolio[] => Array.isArray(v) && v.every((p) => isPortfolio(p));

function withReadableExtras(t: Trade): Trade {
  const bad = EXTRA_KEYS.filter((k) => t[k] !== undefined && !EXTRAS[k](t[k]));
  return bad.length ? (Object.fromEntries(Object.entries(t).filter(([k]) => !bad.includes(k as keyof typeof EXTRAS))) as unknown as Trade) : t;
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
        set: c.set!.map(withReadableExtras),
        remove: c.remove!,
        ...(c.replace ? { replace: { ...c.replace, trades: c.replace.trades.map(withReadableExtras) } } : {}),
        ...(c.portfolios ? { portfolios: c.portfolios } : {}),
      }
    : null;
}

export function applyTradeChange(copy: TradeCopy, change: TradeChange): TradeCopy {
  const replace = change.replace?.id === copy.restored ? undefined : change.replace;
  const held = new Map(copy.trades.map((t) => [t.id, t]));
  const trades = replace ? new Map(replace.trades.map((t) => [t.id, replace.portfolios ? t : keepKnown(t, held.get(t.id))])) : held;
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
      trades.set(t.id, keepKnown(t, trades.get(t.id)));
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
