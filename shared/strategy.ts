import { cumulative, greeksAt, impliedGreeks, optionPrice, YEAR } from './blackScholes.ts';
import type { OptionRow, OptionSide } from './options.ts';

export type LegKind = 'call' | 'put' | 'stock';

export interface Leg {
  kind: LegKind;
  // Contracts, or shares of the stock. Below zero is sold.
  qty: number;
  // Empty for the stock.
  expiry: string;
  strike: number;
  // What was paid, or null to follow the middle of the quote.
  price: number | null;
}

// A leg with all that values it: its price, its volatility, and when it ends.
export interface PricedLeg extends Leg {
  price: number;
  iv: number;
  ends: number;
}

export interface Point {
  price: number;
  profit: number;
}

export interface StrategySummary {
  // What it costs to open. Below zero is what you are paid.
  cost: number;
  // null where it has no limit.
  most: number | null;
  least: number | null;
  breakevens: number[];
  chance: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

const cents = (v: number) => Math.round(v * 100) / 100;
const SHARES = 100;
const STEPS = 400;
export const MAX_LEGS = 8;
export const MAX_QTY = 10_000;

export const sharesOf = (leg: Leg) => leg.qty * (leg.kind === 'stock' ? 1 : SHARES);

export function middle(side: OptionSide | undefined): number | null {
  if (side && side.bid > 0 && side.ask > 0) {
    return (side.bid + side.ask) / 2;
  }
  return side?.last ?? (side && side.ask > 0 ? side.ask / 2 : null);
}

// The volatility that makes a leg worth its quote now, so that a strategy starts from no profit and no loss.
export function legVolatility(kind: 'call' | 'put', side: OptionSide | undefined, spot: number, strike: number, ms: number): number | null {
  const worth = middle(side);
  return (worth === null ? null : impliedGreeks(kind === 'call', spot, strike, ms, worth)?.iv) ?? side?.iv ?? null;
}

// `left` is how long an option has at a moment, as volatilities count it.
export type TimeLeft = (leg: PricedLeg, at: number) => number;

function worth(leg: PricedLeg, spot: number, ms: number) {
  if (leg.kind === 'stock') {
    return spot;
  }
  const call = leg.kind === 'call';
  if (ms <= 0 || spot <= 0) {
    return Math.max(0, call ? spot - leg.strike : leg.strike - spot);
  }
  return optionPrice(call, spot, leg.strike, ms / YEAR, leg.iv);
}

export const profitAt = (legs: readonly PricedLeg[], spot: number, at: number, left: TimeLeft) =>
  legs.reduce((sum, leg) => sum + sharesOf(leg) * (worth(leg, spot, left(leg, at)) - leg.price), 0);

// When the first of its options ends, which is as far as it can be followed without another trade.
export const firstEnd = (legs: readonly PricedLeg[]) => Math.min(...legs.filter((l) => l.kind !== 'stock').map((l) => l.ends));

export function curve(legs: readonly PricedLeg[], low: number, high: number, at: number, left: TimeLeft, steps = STEPS): Point[] {
  const prices = Array.from({ length: steps + 1 }, (_, i) => low + ((high - low) * i) / steps);
  const kinks = legs.filter((l) => l.kind !== 'stock' && l.strike > low && l.strike < high).map((l) => l.strike);
  return [...new Set([...prices, ...kinks])].sort((a, b) => a - b).map((price) => ({ price, profit: profitAt(legs, price, at, left) }));
}

function crossings(points: readonly Point[], profit: (price: number) => number) {
  const found: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    if (Math.sign(a.profit) === Math.sign(b.profit) || a.profit === 0) {
      continue;
    }
    let [low, high] = [a.price, b.price];
    for (let k = 0; k < 50; k++) {
      const half = (low + high) / 2;
      if (Math.sign(profit(half)) === Math.sign(a.profit)) {
        low = half;
      } else {
        high = half;
      }
    }
    found.push((low + high) / 2);
  }
  return found;
}

// How likely a price is to end below another, if it moves as much as the volatility says and drifts nowhere.
function chanceBelow(price: number, spot: number, iv: number, ms: number) {
  const spread = iv * Math.sqrt(ms / YEAR);
  return price <= 0 ? 0 : spread > 0 ? cumulative(Math.log(price / spot) / spread + spread / 2) : Number(price > spot);
}

export function summarize(legs: readonly PricedLeg[], spot: number, now: number, left: TimeLeft): StrategySummary {
  const end = firstEnd(legs);
  const profit = (price: number) => profitAt(legs, price, end, left);
  const top = Math.max(spot, ...legs.map((l) => l.strike)) * 3;
  const points = curve(legs, 0, top, end, left, STEPS * 5);
  // Past every strike a call moves with the stock and a put is worth nothing.
  const slope = legs.reduce((sum, l) => sum + (l.kind === 'put' ? 0 : sharesOf(l)), 0);
  const profits = points.map((p) => p.profit);
  const breakevens = crossings(points, profit);
  const options = legs.filter((l) => l.kind !== 'stock');
  const nearest = options.reduce((best, l) => (Math.abs(l.strike - spot) < Math.abs(best.strike - spot) ? l : best));
  const ms = left(options.find((l) => l.ends === end)!, now);
  const edges = [0, ...breakevens, Infinity];
  let chance = 0;
  for (let i = 1; i < edges.length; i++) {
    const [low, high] = [edges[i - 1], edges[i]];
    if (profit(high === Infinity ? Math.max(low * 1.01, top) : (low + high) / 2) > 0) {
      chance += (high === Infinity ? 1 : chanceBelow(high, spot, nearest.iv, ms)) - chanceBelow(low, spot, nearest.iv, ms);
    }
  }
  const greeks = { delta: 0, gamma: 0, theta: 0, vega: 0 };
  for (const leg of legs) {
    const time = left(leg, now);
    if (leg.kind === 'stock') {
      greeks.delta += leg.qty;
    } else if (time > 0) {
      const own = greeksAt(leg.kind === 'call', spot, leg.strike, time / YEAR, leg.iv);
      for (const key of ['delta', 'gamma', 'theta', 'vega'] as const) {
        greeks[key] += own[key] * sharesOf(leg);
      }
    }
  }
  return {
    cost: legs.reduce((sum, l) => sum + sharesOf(l) * l.price, 0),
    most: slope > 0 ? null : cents(Math.max(...profits)),
    least: slope < 0 ? null : cents(Math.min(...profits)),
    breakevens,
    chance,
    ...greeks,
  };
}

type Part = [kind: LegKind, sold: boolean, away: number];

// `away` is how far a strike is from the price, in moves of the size the options expect.
export const PRESETS: readonly { id: string; name: string; view: string; parts: readonly Part[] }[] = [
  { id: 'long-call', name: 'Long call', view: 'Price rises', parts: [['call', false, 0]] },
  { id: 'long-put', name: 'Long put', view: 'Price falls', parts: [['put', false, 0]] },
  { id: 'covered-call', name: 'Covered call', view: 'Earn on shares you hold', parts: [['stock', false, 0], ['call', true, 0.7]] },
  { id: 'protective-put', name: 'Protective put', view: 'Insure shares you hold', parts: [['stock', false, 0], ['put', false, -0.7]] },
  { id: 'collar', name: 'Collar', view: 'Cheap insurance, capped gain', parts: [['stock', false, 0], ['put', false, -0.7], ['call', true, 0.7]] },
  { id: 'cash-put', name: 'Short put', view: 'Get paid to buy lower', parts: [['put', true, -0.7]] },
  { id: 'bull-call', name: 'Bull call spread', view: 'Price rises a little', parts: [['call', false, 0], ['call', true, 1]] },
  { id: 'bear-put', name: 'Bear put spread', view: 'Price falls a little', parts: [['put', false, 0], ['put', true, -1]] },
  { id: 'bull-put', name: 'Bull put spread', view: 'Price doesn’t fall', parts: [['put', true, -0.5], ['put', false, -1.3]] },
  { id: 'bear-call', name: 'Bear call spread', view: 'Price doesn’t rise', parts: [['call', true, 0.5], ['call', false, 1.3]] },
  { id: 'straddle', name: 'Straddle', view: 'A big move either way', parts: [['put', false, 0], ['call', false, 0]] },
  { id: 'strangle', name: 'Strangle', view: 'A bigger move, for less', parts: [['put', false, -0.7], ['call', false, 0.7]] },
  { id: 'iron-condor', name: 'Iron condor', view: 'Price stays in a range', parts: [['put', false, -1.5], ['put', true, -0.8], ['call', true, 0.8], ['call', false, 1.5]] },
  { id: 'iron-butterfly', name: 'Iron butterfly', view: 'Price stays put', parts: [['put', false, -1], ['put', true, 0], ['call', true, 0], ['call', false, 1]] },
];

const nearestTo = (strikes: readonly number[], price: number) =>
  strikes.reduce((best, k, i) => (Math.abs(k - price) < Math.abs(strikes[best] - price) ? i : best), 0);

// A preset's legs at the strikes nearest to where it wants them, each at least one strike from the last.
export function presetLegs(id: string, rows: readonly OptionRow[], expiry: string, spot: number, move: number): Leg[] {
  const parts = PRESETS.find((p) => p.id === id)?.parts ?? [];
  const strikes = rows.map((r) => r.strike);
  if (!strikes.length) {
    return [];
  }
  const middleAt = nearestTo(strikes, spot);
  const places = [...new Set(parts.filter(([kind]) => kind !== 'stock').map(([, , away]) => away))].sort((a, b) => Math.abs(a) - Math.abs(b));
  const at = new Map<number, number>();
  for (const away of places) {
    const way = Math.sign(away);
    const inner = places.filter((p) => Math.sign(p) === way && Math.abs(p) < Math.abs(away)).map((p) => at.get(p)!);
    const from = way > 0 ? Math.max(middleAt, ...inner) + 1 : Math.min(middleAt, ...inner) - 1;
    const wanted = nearestTo(strikes, spot + away * move);
    const k = way === 0 ? middleAt : way > 0 ? Math.max(from, wanted) : Math.min(from, wanted);
    at.set(away, Math.min(strikes.length - 1, Math.max(0, k)));
  }
  return parts.map(([kind, sold, away]) =>
    kind === 'stock'
      ? { kind, qty: SHARES, expiry: '', strike: 0, price: null }
      : { kind, qty: sold ? -1 : 1, expiry, strike: strikes[at.get(away)!], price: null },
  );
}

export function parseLegs(raw: unknown): Leg[] {
  const valid = (v: unknown): v is Leg => {
    const l = (v ?? {}) as Partial<Leg>;
    const option = l.kind === 'call' || l.kind === 'put';
    return (
      (option || l.kind === 'stock') &&
      Number.isInteger(l.qty) &&
      l.qty !== 0 &&
      Math.abs(l.qty!) <= MAX_QTY &&
      (l.price === null || (typeof l.price === 'number' && Number.isFinite(l.price) && l.price >= 0)) &&
      (!option || (typeof l.strike === 'number' && l.strike > 0 && typeof l.expiry === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(l.expiry)))
    );
  };
  return (Array.isArray(raw) ? raw : []).filter(valid).slice(0, MAX_LEGS);
}
