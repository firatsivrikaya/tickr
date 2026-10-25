import { newYorkDayStart } from './data/sessions';
import type { Candle } from './data/types';
import { read, write } from './storage';

// A purchase or sale made at a broker, entered by hand with its date. Holdings and the value over time are worked
// out from the list, so editing or deleting one trade corrects everything after it.
export interface Trade {
  id: string;
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  time: number;
  // The broker's commission, in dollars: part of a purchase's cost, and taken from a sale's proceeds.
  fee?: number;
}

// A position as the trades leave it: its quantity and average cost per unit.
export interface Holding {
  symbol: string;
  qty: number;
  cost: number;
}

export interface Quote {
  price?: number;
  // Since the previous session's close; over the last 24 hours for markets that never close.
  change?: number;
  // When the latest trade happened, for markets with sessions.
  time?: number;
}

// A purchase still held, in part or whole, after sales have closed older ones.
export interface Lot {
  qty: number;
  price: number;
  time: number;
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

// The portfolio on one day: what it was worth at that day's closes, and the money put in so far (purchases less
// sales), so a deposit isn't mistaken for a gain.
export interface HistoryPoint {
  t: number;
  value: number;
  invested: number;
  // The day's trades as money moved: what each purchase took in, fees included, and what each sale paid out.
  flows?: Flow[];
}

export interface Flow {
  symbol: string;
  side: Trade['side'];
  amount: number;
}

const KEY = 'tickr:portfolio:trades:v1';
// Holdings kept before trades had dates: each becomes an opening purchase on the day they're first read.
const LEGACY_KEY = 'tickr:portfolio:v1';
const DAY = 86_400_000;

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

const valid = (t: Partial<Trade> | null): t is Trade =>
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

export const newTradeId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// Opening trades from old holdings get ids from their symbol, so two devices migrating apart merge to one each.
export function loadTrades(now = Date.now()): Trade[] {
  const stored = read<Partial<Trade>[]>(KEY);
  if (Array.isArray(stored)) {
    return stored.filter(valid);
  }
  const legacy = read<Partial<Holding>[]>(LEGACY_KEY);
  const day = new Date(now).setHours(12, 0, 0, 0);
  const opened = (Array.isArray(legacy) ? legacy : []).flatMap((h): Trade[] =>
    typeof h?.symbol === 'string' && positive(h.qty) && typeof h.cost === 'number' && h.cost >= 0
      ? [{ id: `open-${h.symbol}`, symbol: h.symbol, side: 'buy', qty: h.qty, price: h.cost, time: day }]
      : [],
  );
  if (opened.length) {
    saveTrades(opened);
  }
  return opened;
}

export const saveTrades = (trades: Trade[]) => write(KEY, trades);

const byTime = (a: Trade, b: Trade) => a.time - b.time;

// Below this, a quantity left by a sale is float dust from fractional shares rather than a holding.
const DUST = 1e-9;

// Trades replayed in date order as lots, first in, first out, as US brokers count them: a sale closes the oldest
// shares first, so what's left keeps the cost of the newest purchases. Gives what's held, at the average cost of its
// remaining lots with their fees, and each sale's realised gain or loss against the lots it closed, after its fee. A sale of more than is held sells
// what is.
function replay(trades: Trade[]) {
  const lots = new Map<string, Lot[]>();
  const realised = new Map<string, number>();
  for (const t of [...trades].sort(byTime)) {
    let open = lots.get(t.symbol);
    if (!open) {
      open = [];
      lots.set(t.symbol, open);
    }
    if (t.side === 'buy') {
      open.push({ qty: t.qty, price: t.price + (t.fee ?? 0) / t.qty, time: t.time });
      continue;
    }
    let left = t.qty;
    let sold = 0;
    let cost = 0;
    while (left > DUST && open.length) {
      const lot = open[0];
      const take = Math.min(left, lot.qty);
      sold += take;
      cost += take * lot.price;
      lot.qty -= take;
      left -= take;
      if (lot.qty <= DUST) {
        open.shift();
      }
    }
    realised.set(t.id, sold * t.price - (t.fee ?? 0) - cost);
  }
  const holdings: Holding[] = [];
  for (const [symbol, open] of lots) {
    const qty = open.reduce((n, l) => n + l.qty, 0);
    if (qty > DUST) {
      const cost = open.reduce((n, l) => n + l.qty * l.price, 0) / qty;
      holdings.push({ symbol, qty: Number(qty.toPrecision(12)), cost });
    }
  }
  return { holdings, realised, lots };
}

export const holdingsOf = (trades: Trade[]): Holding[] => replay(trades).holdings;

// Each sale's realised gain or loss, by trade id.
export const realisedOf = (trades: Trade[]) => replay(trades).realised;

// The purchases still held, by symbol, oldest first.
export const lotsOf = (trades: Trade[]) => replay(trades).lots;

// When the session a quote belongs to began: the New York trading day of its latest trade, or the last 24 hours for
// markets that never close.
export const sessionStart = (q: Quote | undefined, now = Date.now()) =>
  q?.time !== undefined ? newYorkDayStart(q.time) : now - 86_400_000;

// How much of a symbol is held just before `time`, leaving out one trade (the one being edited).
export function heldBefore(trades: Trade[], symbol: string, time: number, except?: string) {
  const before = trades.filter((t) => t.symbol === symbol && t.time <= time && t.id !== except);
  return holdingsOf(before).find((h) => h.symbol === symbol)?.qty ?? 0;
}

export function putTrade(trades: Trade[], trade: Trade): Trade[] {
  const i = trades.findIndex((t) => t.id === trade.id);
  return i < 0 ? [...trades, trade] : trades.map((t, j) => (j === i ? trade : t));
}

export const removeTrade = (trades: Trade[], id: string) => trades.filter((t) => t.id !== id);

export const removeSymbol = (trades: Trade[], symbol: string) => trades.filter((t) => t.symbol !== symbol);

// The day's change on a holding: since the previous close for shares held before the session began, and since the
// purchase for ones bought during it, as brokers count it.
function dayChange(h: Holding, q: Quote | undefined, lots: Lot[] | undefined, now: number) {
  if (q?.price === undefined || q.change === undefined) {
    return 0;
  }
  if (!lots) {
    return h.qty * q.change;
  }
  const start = sessionStart(q, now);
  return lots.reduce((n, l) => n + l.qty * (l.time >= start ? q.price! - l.price : q.change!), 0);
}

// Holdings without a price yet count at cost, so totals don't jump while prices arrive.
export function valuate(
  holdings: Holding[],
  quote: (symbol: string) => Quote | undefined,
  lots?: Map<string, Lot[]>,
  now = Date.now(),
): Valuation {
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
      today: dayChange(h, q, lots?.get(h.symbol), now),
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

// One point a day from the first trade to `now`. A symbol is valued at the latest daily close on or before the day
// (markets closed at weekends keep Friday's), or at its last trade price before it has a close.
export function history(trades: Trade[], closes: Map<string, Candle[]>, now = Date.now()): HistoryPoint[] {
  const sorted = [...trades].sort(byTime);
  if (!sorted.length) {
    return [];
  }
  const first = Math.floor(sorted[0].time / DAY);
  const last = Math.floor(now / DAY);
  const qty = new Map<string, number>();
  const price = new Map<string, number>();
  const at = new Map<string, number>();
  let invested = 0;
  let next = 0;
  const out: HistoryPoint[] = [];
  for (let day = first; day <= last; day++) {
    const end = (day + 1) * DAY;
    const flows: Flow[] = [];
    for (; next < sorted.length && sorted[next].time < end; next++) {
      const t = sorted[next];
      const held = qty.get(t.symbol) ?? 0;
      const moved = t.side === 'buy' ? t.qty : Math.min(t.qty, held);
      qty.set(t.symbol, held + (t.side === 'buy' ? moved : -moved));
      const amount = t.side === 'buy' ? moved * t.price + (t.fee ?? 0) : moved * t.price - (t.fee ?? 0);
      invested += t.side === 'buy' ? amount : -amount;
      flows.push({ symbol: t.symbol, side: t.side, amount });
      price.set(t.symbol, t.price);
    }
    let value = 0;
    for (const [symbol, q] of qty) {
      const bars = closes.get(symbol) ?? [];
      let i = at.get(symbol) ?? 0;
      while (i < bars.length && Math.floor(bars[i].time / DAY) <= day) {
        price.set(symbol, bars[i].close);
        i++;
      }
      at.set(symbol, i);
      value += q * (price.get(symbol) ?? 0);
    }
    out.push({ t: day * DAY, value, invested, ...(flows.length ? { flows } : {}) });
  }
  return out;
}
