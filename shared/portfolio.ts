import { newYorkDay, newYorkDayStart } from '../src/data/sessions.ts';
import type { Candle, Split } from '../src/data/types.ts';
import type { Trade } from './trades.ts';

// `cost` is the average cost per unit.
export type { Trade };
export type Splits = ReadonlyMap<string, Split[]>;

export interface Holding {
  symbol: string;
  qty: number;
  cost: number;
}

export interface Quote {
  price?: number;
  // Since the previous session's close; over the last 24 hours for markets that never close.
  change?: number;
  time?: number;
}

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

// `invested` is purchases less sale proceeds, so a deposit isn't mistaken for a gain.
export interface HistoryPoint {
  t: number;
  value: number;
  invested: number;
  // What the same money would be worth in the benchmark, moved in and out of it on the days it moved here.
  benchmark?: number;
  flows?: Flow[];
}

export interface Flow {
  symbol: string;
  side: Trade['side'];
  amount: number;
}

const DAY = 86_400_000;

const localDay = (t: number) => Math.floor((t - new Date(t).getTimezoneOffset() * 60_000) / DAY);

// Trades are dated by the day, and one from an earlier day has no time of its own, so within a day purchases count
// first: a day's sale is never short of a share bought that day. First in, first out sells the older shares anyway.
export const inOrder = (a: Trade, b: Trade) =>
  localDay(a.time) - localDay(b.time) || Number(a.side === 'sell') - Number(b.side === 'sell') || a.time - b.time;

// Below this, a quantity left by a sale is float dust from fractional shares rather than a holding.
const DUST = 1e-9;

// First in, first out, as US brokers count lots. A sale of more than is held sells what is.
function replay(trades: Trade[]) {
  const lots = new Map<string, Lot[]>();
  const realised = new Map<string, number>();
  const sales = new Map<string, { cost: number; gain: number }>();
  const short: Trade[] = [];
  for (const t of [...trades].sort(inOrder)) {
    let open = lots.get(t.symbol);
    if (!open) {
      open = [];
      lots.set(t.symbol, open);
    }
    if (t.side === 'buy') {
      open.push({ qty: t.qty, price: t.price, time: t.time });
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
    realised.set(t.id, sold * t.price - cost);
    sales.set(t.id, { cost, gain: sold * t.price - cost });
    if (left > DUST) {
      short.push(t);
    }
  }
  const holdings: Holding[] = [];
  for (const [symbol, open] of lots) {
    const qty = open.reduce((n, l) => n + l.qty, 0);
    if (qty > DUST) {
      const cost = open.reduce((n, l) => n + l.qty * l.price, 0) / qty;
      holdings.push({ symbol, qty: Number(qty.toPrecision(12)), cost });
    }
  }
  return { holdings, realised, sales, lots, short };
}

export const holdingsOf = (trades: Trade[]): Holding[] => replay(trades).holdings;

export const ledgerProblems = (trades: Trade[]) => replay(trades).short;

export const realisedOf = (trades: Trade[]) => replay(trades).realised;

export const salesOf = (trades: Trade[]) => replay(trades).sales;

// Oldest first.
export const lotsOf = (trades: Trade[]) => replay(trades).lots;

// Prices are charted in today's shares, so a trade from before a split is counted as the shares it became, at the same
// total cost. What was recorded stays as it was.
export function inTodaysShares(trades: Trade[], splits: Splits): Trade[] {
  return trades.map((t) => {
    const dates = splits.get(t.symbol);
    if (!dates?.length) {
      return t;
    }
    const day = newYorkDay(t.time);
    const ratio = dates.reduce((n, s) => (day < Date.parse(s.date) / DAY ? n * s.ratio : n), 1);
    return ratio === 1 ? t : { ...t, qty: t.qty * ratio, price: t.price / ratio };
  });
}

export const feesOf = (trades: Trade[]) => trades.reduce((n, t) => n + (t.fee ?? 0), 0);

export const sessionStart = (q: Quote | undefined, now = Date.now()) =>
  q?.time !== undefined ? newYorkDayStart(q.time) : now - 86_400_000;

export function heldBefore(trades: Trade[], symbol: string, time: number, except?: string) {
  const sale: Trade = { id: '', symbol, side: 'sell', qty: 0, price: 0, time };
  const before = trades.filter((t) => t.symbol === symbol && inOrder(t, sale) <= 0 && t.id !== except);
  return holdingsOf(before).find((h) => h.symbol === symbol)?.qty ?? 0;
}

export function putTrade(trades: Trade[], trade: Trade): Trade[] {
  const i = trades.findIndex((t) => t.id === trade.id);
  return i < 0 ? [...trades, trade] : trades.map((t, j) => (j === i ? trade : t));
}

export const removeTrade = (trades: Trade[], id: string) => trades.filter((t) => t.id !== id);

export const removeSymbol = (trades: Trade[], symbol: string) => trades.filter((t) => t.symbol !== symbol);

// Shares bought during the session count from their purchase price, as brokers count it.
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

// What a holding made since `start`: shares it held then from `startPrice`, newer ones from what they cost.
export function changeSince(lots: Lot[], price: number, start: number, startPrice: number) {
  return lots.reduce((n, l) => n + l.qty * (price - (l.time >= start ? l.price : startPrice)), 0);
}

export function closeBefore(bars: Candle[], time: number) {
  for (let i = bars.length - 1; i >= 0; i--) {
    if (bars[i].time <= time) {
      return bars[i].close;
    }
  }
  return undefined;
}

// When the first point a range's chart shows ends, the first at or after one step before `from`: anything dated from
// here on moved within the range.
export const rangeOpen = (from: number, step: number) => (Math.ceil((from - step) / step) + 1) * step;

// The price that point takes, as `history` reads it: the last close in its step, from the intraday bars or the daily
// ones before them.
export function rangeBase(intraday: Candle[], daily: Candle[], from: number, step: number) {
  const cut = rangeOpen(from, step) - 1;
  return closeBefore(intraday, cut) ?? closeBefore(daily, cut);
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

// What a stretch of history made, and the money that moved. It counts from its first point, or from nothing when that
// point's own trades are all that was invested: the first day's purchases and what they did are part of the result.
export function rangeResult(points: HistoryPoint[]) {
  const [a, b] = [points[0], points[points.length - 1]];
  const net = (a.flows ?? []).reduce((n, f) => n + (f.side === 'buy' ? f.amount : -f.amount), 0);
  const fromNothing = Math.abs(a.invested - net) < 0.005;
  let into = 0;
  let out = 0;
  for (const p of fromNothing ? points : points.slice(1)) {
    for (const f of p.flows ?? []) {
      if (f.side === 'buy') {
        into += f.amount;
      } else {
        out += f.amount;
      }
    }
  }
  return { market: b.value - b.invested - (fromNothing ? 0 : a.value - a.invested), into, out };
}

// One point a `step` (a day by default) from the first trade, or from `from` if later, to `now`. A symbol is valued at
// the latest close on or before the point (markets closed at weekends keep Friday's), or at its last trade price before
// it has a close. Trades before the first point are what it starts with, not money moved on it.
export function history(
  trades: Trade[],
  closes: Map<string, Candle[]>,
  now = Date.now(),
  step = DAY,
  from = -Infinity,
  // The latest prices, which the last point is valued at: a close can be hours behind them.
  live: ReadonlyMap<string, number> = new Map(),
  benchmark?: string,
): HistoryPoint[] {
  const sorted = [...trades].sort(inOrder);
  if (!sorted.length) {
    return [];
  }
  const first = Math.max(Math.floor(sorted[0].time / step), Math.floor(from / step));
  const last = Math.floor(now / step);
  const qty = new Map<string, number>();
  const price = new Map<string, number>();
  const at = new Map<string, number>();
  let invested = 0;
  let next = 0;
  const yardstick = (benchmark && closes.get(benchmark)) || [];
  let seen = 0;
  // NaN until the benchmark has a price, and from a trade made before it had one: its worth is then unknown.
  let yardstickPrice = NaN;
  let units = 0;
  const priceYardstick = (through: number) => {
    for (; seen < yardstick.length && Math.floor(yardstick[seen].time / step) <= through; seen++) {
      yardstickPrice = yardstick[seen].close;
    }
  };
  const out: HistoryPoint[] = [];
  for (let k = first; k <= last; k++) {
    const end = (k + 1) * step;
    const flows: Flow[] = [];
    for (; next < sorted.length && sorted[next].time < end; next++) {
      const t = sorted[next];
      const held = qty.get(t.symbol) ?? 0;
      const moved = t.side === 'buy' ? t.qty : Math.min(t.qty, held);
      qty.set(t.symbol, held + (t.side === 'buy' ? moved : -moved));
      const amount = t.side === 'buy' ? moved * t.price + (t.fee ?? 0) : moved * t.price - (t.fee ?? 0);
      invested += t.side === 'buy' ? amount : -amount;
      priceYardstick(Math.floor(t.time / step));
      units += (t.side === 'buy' ? amount : -amount) / yardstickPrice;
      if (t.time >= k * step) {
        flows.push({ symbol: t.symbol, side: t.side, amount });
      }
      price.set(t.symbol, t.price);
    }
    let value = 0;
    for (const [symbol, q] of qty) {
      const bars = closes.get(symbol) ?? [];
      let i = at.get(symbol) ?? 0;
      while (i < bars.length && Math.floor(bars[i].time / step) <= k) {
        price.set(symbol, bars[i].close);
        i++;
      }
      at.set(symbol, i);
      value += q * ((k === last ? live.get(symbol) : undefined) ?? price.get(symbol) ?? 0);
    }
    priceYardstick(k);
    const worth = units * ((k === last && benchmark ? live.get(benchmark) : undefined) ?? yardstickPrice);
    out.push({ t: k * step, value, invested, ...(Number.isFinite(worth) ? { benchmark: worth } : {}), ...(flows.length ? { flows } : {}) });
  }
  return out;
}
