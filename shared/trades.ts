// Portfolio trades. The server keeps them when there is one; each device sends only what it changed, so a change made
// elsewhere is never overwritten by a device that hadn't seen it.

export interface Trade {
  id: string;
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  time: number;
  // Dollars. Kept apart from cost and realised gain, as brokers show them.
  fee?: number;
}

export interface TradeCopy {
  // Set when a store is created. A version restarts with a new store and can pass an old one's, so this tells them apart.
  store: string;
  version: number;
  trades: Trade[];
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
  replace?: { id: string; trades: Trade[] };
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

export function parseTradeChange(body: unknown): TradeChange | null {
  const c = body as Partial<TradeChange> | null;
  const valid =
    Array.isArray(c?.set) &&
    Array.isArray(c?.remove) &&
    c.set.every((t) => isTrade(t)) &&
    c.remove.every((id) => typeof id === 'string') &&
    (c.replace === undefined ||
      (typeof c.replace?.id === 'string' && Array.isArray(c.replace?.trades) && c.replace.trades.every((t) => isTrade(t))));
  return valid ? { set: c.set!, remove: c.remove!, ...(c.replace ? { replace: c.replace } : {}) } : null;
}

export function applyTradeChange(copy: TradeCopy, change: TradeChange): TradeCopy {
  const replace = change.replace?.id === copy.restored ? undefined : change.replace;
  const trades = new Map((replace?.trades ?? copy.trades).map((t) => [t.id, t]));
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
      trades.set(t.id, t);
    }
  }
  const restored = change.replace?.id ?? copy.restored;
  return { ...copy, version: copy.version + 1, trades: [...trades.values()], removed: [...removed], ...(restored ? { restored } : {}) };
}
