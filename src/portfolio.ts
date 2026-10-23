import { read, write } from './storage';

// Positions held at a broker, entered by hand: one per symbol, as its quantity and average cost per unit.
export interface Holding {
  symbol: string;
  qty: number;
  cost: number;
}

export interface Quote {
  price?: number;
  change?: number;
}

export interface HoldingValue extends Holding {
  price: number;
  value: number;
  gain: number;
  gainPct: number;
  today: number;
  share: number;
}

export interface Valuation {
  rows: HoldingValue[];
  value: number;
  cost: number;
  gain: number;
  gainPct: number;
  today: number;
}

const KEY = 'tickr:portfolio:v1';

const valid = (h: Partial<Holding> | null): h is Holding =>
  !!h &&
  typeof h.symbol === 'string' &&
  typeof h.qty === 'number' &&
  h.qty > 0 &&
  Number.isFinite(h.qty) &&
  typeof h.cost === 'number' &&
  h.cost >= 0 &&
  Number.isFinite(h.cost);

export function loadHoldings(): Holding[] {
  const stored = read<Partial<Holding>[]>(KEY);
  return Array.isArray(stored) ? stored.filter(valid) : [];
}

export const saveHoldings = (holdings: Holding[]) => write(KEY, holdings);

export function setHolding(holdings: Holding[], h: Holding): Holding[] {
  const i = holdings.findIndex((x) => x.symbol === h.symbol);
  return i < 0 ? [...holdings, h] : holdings.map((x, j) => (j === i ? h : x));
}

export const removeHolding = (holdings: Holding[], symbol: string) => holdings.filter((h) => h.symbol !== symbol);

// A purchase averages into the cost; a sale lowers the quantity and leaves the average cost as it was.
export function buy(holdings: Holding[], symbol: string, qty: number, price: number): Holding[] {
  const h = holdings.find((x) => x.symbol === symbol);
  const total = (h?.qty ?? 0) + qty;
  return setHolding(holdings, { symbol, qty: total, cost: h ? (h.qty * h.cost + qty * price) / total : price });
}

export function sell(holdings: Holding[], symbol: string, qty: number): Holding[] {
  const h = holdings.find((x) => x.symbol === symbol);
  if (!h) {
    return holdings;
  }
  const left = Number((h.qty - qty).toPrecision(12));
  return left > 0 ? setHolding(holdings, { ...h, qty: left }) : removeHolding(holdings, symbol);
}

// Holdings without a price yet count at cost, so totals don't jump while prices arrive.
export function valuate(holdings: Holding[], quote: (symbol: string) => Quote | undefined): Valuation {
  const rows = holdings.map((h): HoldingValue => {
    const q = quote(h.symbol);
    const price = q?.price ?? h.cost;
    const value = h.qty * price;
    const gain = value - h.qty * h.cost;
    return {
      ...h,
      price,
      value,
      gain,
      gainPct: h.cost > 0 ? (price / h.cost - 1) * 100 : 0,
      today: q?.price !== undefined && q.change !== undefined ? h.qty * q.change : 0,
      share: 0,
    };
  });
  const value = rows.reduce((s, r) => s + r.value, 0);
  const cost = holdings.reduce((s, h) => s + h.qty * h.cost, 0);
  for (const r of rows) {
    r.share = value > 0 ? (r.value / value) * 100 : 0;
  }
  rows.sort((a, b) => b.value - a.value);
  return {
    rows,
    value,
    cost,
    gain: value - cost,
    gainPct: cost > 0 ? (value / cost - 1) * 100 : 0,
    today: rows.reduce((s, r) => s + r.today, 0),
  };
}
