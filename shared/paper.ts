export type Side = 'buy' | 'sell';
export type OrderType = 'market' | 'limit' | 'stop' | 'trailing';

export interface PaperOrder {
  id: string;
  symbol: string;
  side: Side;
  type: OrderType;
  qty: number;
  price?: number;
  trail?: number;
  takeProfit?: number;
  stopLoss?: number;
  reduceOnly?: boolean;
  oco?: string;
  created: number;
}

export interface PaperPosition {
  symbol: string;
  qty: number;
  avgPrice: number;
}

export interface PaperFill {
  id: string;
  orderId: string;
  symbol: string;
  side: Side;
  qty: number;
  price: number;
  time: number;
  realized: number;
}

export interface PaperAccount {
  version: 1;
  initialCash: number;
  cash: number;
  positions: PaperPosition[];
  orders: PaperOrder[];
  fills: PaperFill[];
  created: number;
}

export interface OrderInput {
  symbol: string;
  side: Side;
  type: OrderType;
  qty: number;
  price?: number;
  trail?: number;
  takeProfit?: number;
  stopLoss?: number;
  reduceOnly?: boolean;
}

const DEFAULT_CASH = 100_000;
const FILL_HISTORY = 500;
const NO_PRICE = 'No price for this symbol yet. Try again in a moment.';
const MAX_OPEN_ORDERS = 500;
const SYMBOL_ID = /^[A-Z0-9]{1,12}:[A-Z0-9][A-Z0-9.\-]{0,19}$/;
const round = (v: number) => Number(v.toPrecision(12));

export class PaperError extends Error {}

export function newAccount(cash = DEFAULT_CASH, now = Date.now()): PaperAccount {
  return { version: 1, initialCash: cash, cash, positions: [], orders: [], fills: [], created: now };
}

export const positionOf = (acct: PaperAccount, symbol: string) => acct.positions.find((p) => p.symbol === symbol);
const sign = (side: Side) => (side === 'buy' ? 1 : -1);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function equity(acct: PaperAccount, prices: (symbol: string) => number | undefined) {
  let total = acct.cash;
  for (const p of acct.positions) {
    total += p.qty * (prices(p.symbol) ?? p.avgPrice);
  }
  return total;
}

export function openProfit(p: PaperPosition, price: number) {
  return (price - p.avgPrice) * p.qty;
}

export function validateOrder(input: unknown): OrderInput {
  const o = (input ?? {}) as Partial<OrderInput>;
  if (typeof o.symbol !== 'string' || !SYMBOL_ID.test(o.symbol)) {
    throw new PaperError('Unknown symbol.');
  }
  if (o.side !== 'buy' && o.side !== 'sell') {
    throw new PaperError('Choose buy or sell.');
  }
  if (o.type !== 'market' && o.type !== 'limit' && o.type !== 'stop' && o.type !== 'trailing') {
    throw new PaperError('Choose market, limit, stop or trailing stop.');
  }
  if (!finite(o.qty) || o.qty <= 0) {
    throw new PaperError('The quantity must be more than 0.');
  }
  if (o.type === 'trailing' && (!finite(o.trail) || o.trail <= 0)) {
    throw new PaperError('A trailing stop needs a distance to trail by.');
  }
  if ((o.type === 'limit' || o.type === 'stop') && (!finite(o.price) || o.price <= 0)) {
    throw new PaperError(`A ${o.type} order needs a price.`);
  }
  for (const key of ['takeProfit', 'stopLoss'] as const) {
    if (o[key] !== undefined && (!finite(o[key]) || o[key] <= 0)) {
      throw new PaperError('Take-profit and stop-loss must be prices.');
    }
  }
  return {
    symbol: o.symbol,
    side: o.side,
    type: o.type,
    qty: round(o.qty),
    ...(o.type === 'limit' || o.type === 'stop' ? { price: o.price } : {}),
    ...(o.type === 'trailing' ? { trail: o.trail } : {}),
    ...(o.takeProfit !== undefined ? { takeProfit: o.takeProfit } : {}),
    ...(o.stopLoss !== undefined ? { stopLoss: o.stopLoss } : {}),
    ...(o.reduceOnly ? { reduceOnly: true } : {}),
  };
}

function checkBracket(o: OrderInput, ref: number) {
  const dir = sign(o.side);
  if (o.takeProfit !== undefined && (o.takeProfit - ref) * dir <= 0) {
    throw new PaperError(`The take-profit must be ${o.side === 'buy' ? 'above' : 'below'} the entry.`);
  }
  if (o.stopLoss !== undefined && (o.stopLoss - ref) * dir >= 0) {
    throw new PaperError(`The stop-loss must be ${o.side === 'buy' ? 'below' : 'above'} the entry.`);
  }
}

function addedExposure(acct: PaperAccount, o: { symbol: string; side: Side; qty: number }, price: number) {
  const held = positionOf(acct, o.symbol)?.qty ?? 0;
  const after = held + sign(o.side) * o.qty;
  return Math.max(0, Math.abs(after) - Math.abs(held)) * price;
}

function reserved(acct: PaperAccount, prices: (symbol: string) => number | undefined) {
  const held = new Map(acct.positions.map((p) => [p.symbol, p.qty]));
  let total = 0;
  for (const o of acct.orders) {
    if (o.reduceOnly) {
      continue;
    }
    const before = held.get(o.symbol) ?? 0;
    const after = before + sign(o.side) * o.qty;
    total += Math.max(0, Math.abs(after) - Math.abs(before)) * (o.price ?? prices(o.symbol) ?? 0);
    held.set(o.symbol, after);
  }
  return total;
}

function headroom(acct: PaperAccount, prices: (symbol: string) => number | undefined) {
  let gross = reserved(acct, prices);
  for (const p of acct.positions) {
    gross += Math.abs(p.qty) * (prices(p.symbol) ?? p.avgPrice);
  }
  return equity(acct, prices) - gross;
}

export function buyingPower(acct: PaperAccount, prices: (symbol: string) => number | undefined) {
  return Math.max(0, headroom(acct, prices));
}

export function placeOrder(
  acct: PaperAccount,
  input: OrderInput,
  id: string,
  now: number,
  prices: (symbol: string) => number | undefined,
): PaperOrder {
  if (acct.orders.length >= MAX_OPEN_ORDERS) {
    throw new PaperError(`Up to ${MAX_OPEN_ORDERS} open orders.`);
  }
  const last = prices(input.symbol);
  const ref = input.type === 'market' || input.type === 'trailing' ? last : input.price;
  if (ref === undefined) {
    throw new PaperError(NO_PRICE);
  }
  if (input.type === 'trailing') {
    const level = round(ref + sign(input.side) * input.trail!);
    if (level <= 0) {
      throw new PaperError('The distance must be less than the price.');
    }
    input = { ...input, price: level };
  }
  checkBracket(input, ref);
  if (input.reduceOnly) {
    const held = positionOf(acct, input.symbol)?.qty ?? 0;
    if (held === 0 || Math.sign(held) === sign(input.side)) {
      throw new PaperError('There is no position for this to reduce.');
    }
  } else if (addedExposure(acct, input, ref) > buyingPower(acct, prices) + 1e-9) {
    throw new PaperError('Not enough buying power for this order.');
  }
  const order: PaperOrder = { ...input, id, created: now };
  acct.orders.push(order);
  return order;
}

export function modifyOrder(acct: PaperAccount, id: string, price: number, prices: (symbol: string) => number | undefined) {
  const o = acct.orders.find((x) => x.id === id);
  if (!o) {
    throw new PaperError('That order is no longer open.');
  }
  if (o.type === 'market') {
    throw new PaperError('A market order has no price to move.');
  }
  if (o.type === 'trailing') {
    throw new PaperError('A trailing stop moves by itself.');
  }
  if (!finite(price) || price <= 0) {
    throw new PaperError('The price must be more than 0.');
  }
  if (!o.reduceOnly) {
    checkBracket(o, price);
  }
  const before = o.price;
  o.price = price;
  if (!o.reduceOnly && price > before! && headroom(acct, prices) < -1e-9) {
    o.price = before;
    throw new PaperError('Not enough buying power for this order.');
  }
  return o;
}

export function cancelOrder(acct: PaperAccount, id: string) {
  const before = acct.orders.length;
  acct.orders = acct.orders.filter((o) => o.id !== id);
  if (acct.orders.length === before) {
    throw new PaperError('That order is no longer open.');
  }
}

function fillPrice(o: PaperOrder, price: number): number | null {
  if (o.type === 'market') {
    return price;
  }
  const limit = o.price!;
  if (o.type === 'limit') {
    if (o.side === 'buy') {
      return price <= limit ? price : null;
    }
    return price >= limit ? price : null;
  }
  if (o.side === 'buy') {
    return price >= limit ? price : null;
  }
  return price <= limit ? price : null;
}

function applyFill(acct: PaperAccount, o: PaperOrder, qty: number, price: number, id: string, now: number): PaperFill {
  const dir = sign(o.side);
  const pos = positionOf(acct, o.symbol);
  const held = pos?.qty ?? 0;
  let realized = 0;
  if (pos && Math.sign(held) === -dir) {
    const closed = Math.min(Math.abs(held), qty);
    realized = round((price - pos.avgPrice) * closed * Math.sign(held));
  }
  const after = round(held + dir * qty);
  acct.cash = round(acct.cash - dir * qty * price);
  if (after === 0) {
    acct.positions = acct.positions.filter((p) => p.symbol !== o.symbol);
  } else if (!pos) {
    acct.positions.push({ symbol: o.symbol, qty: after, avgPrice: price });
  } else if (Math.sign(after) !== Math.sign(held)) {
    Object.assign(pos, { qty: after, avgPrice: price });
  } else if (Math.abs(after) > Math.abs(held)) {
    pos.avgPrice = round((pos.avgPrice * Math.abs(held) + price * qty) / Math.abs(after));
    pos.qty = after;
  } else {
    pos.qty = after;
  }
  const fill: PaperFill = { id, orderId: o.id, symbol: o.symbol, side: o.side, qty, price, time: now, realized };
  acct.fills = [fill, ...acct.fills].slice(0, FILL_HISTORY);
  return fill;
}

export interface Exits {
  takeProfit?: number;
  stopLoss?: number;
}

function exitPair(symbol: string, side: Side, qty: number, { takeProfit, stopLoss }: Exits, now: number, newId: () => string): PaperOrder[] {
  const exit = (type: OrderType, price: number | undefined): PaperOrder[] =>
    price === undefined ? [] : [{ id: newId(), symbol, side, type, qty, price, reduceOnly: true, created: now }];
  const pair = [...exit('limit', takeProfit), ...exit('stop', stopLoss)];
  if (pair.length === 2) {
    [pair[0].oco, pair[1].oco] = [pair[1].id, pair[0].id];
  }
  return pair;
}

const isExit = (o: PaperOrder, symbol: string) => o.symbol === symbol && !!o.reduceOnly && (o.type === 'limit' || o.type === 'stop');

export function exitsOf(acct: PaperAccount, symbol: string): Exits {
  const at = (type: OrderType) => acct.orders.find((o) => isExit(o, symbol) && o.type === type)?.price;
  return { takeProfit: at('limit'), stopLoss: at('stop') };
}

/** Puts a take-profit and a stop-loss on the whole position in place of those it has. Without either they go. */
export function setExits(acct: PaperAccount, symbol: string, exits: Exits, last: number | undefined, now: number, newId: () => string) {
  const held = heldIn(acct, symbol).qty;
  const [above, below] = held > 0 ? ['above', 'below'] : ['below', 'above'];
  for (const [price, name, side, way] of [
    [exits.takeProfit, 'take-profit', above, 1],
    [exits.stopLoss, 'stop-loss', below, -1],
  ] as const) {
    if (price === undefined) {
      continue;
    }
    if (!finite(price) || price <= 0) {
      throw new PaperError('Take-profit and stop-loss must be prices.');
    }
    if (last === undefined) {
      throw new PaperError(NO_PRICE);
    }
    if ((price - last) * Math.sign(held) * way <= 0) {
      throw new PaperError(`The ${name} must be ${side} the price now.`);
    }
  }
  const kept = acct.orders.filter((o) => !isExit(o, symbol));
  if (kept.length + 2 > MAX_OPEN_ORDERS) {
    throw new PaperError(`Up to ${MAX_OPEN_ORDERS} open orders.`);
  }
  acct.orders = [...kept, ...exitPair(symbol, held > 0 ? 'sell' : 'buy', Math.abs(held), exits, now, newId)];
}

function tidyExits(acct: PaperAccount, symbol: string) {
  const held = positionOf(acct, symbol)?.qty ?? 0;
  acct.orders = acct.orders.flatMap((o) => {
    if (o.symbol !== symbol || !o.reduceOnly) {
      return [o];
    }
    if (held === 0 || Math.sign(held) === sign(o.side)) {
      return [];
    }
    return [{ ...o, qty: Math.min(o.qty, Math.abs(held)) }];
  });
}

export function onPrice(acct: PaperAccount, symbol: string, price: number, now: number, newId: () => string) {
  const fills: PaperFill[] = [];
  let moved = false;
  for (const o of [...acct.orders]) {
    if (o.symbol !== symbol || !acct.orders.includes(o)) {
      continue;
    }
    const at = fillPrice(o, price);
    if (at === null) {
      if (o.type === 'trailing') {
        const level = round(price + sign(o.side) * o.trail!);
        if ((level - o.price!) * sign(o.side) < 0) {
          o.price = level;
          moved = true;
        }
      }
      continue;
    }
    acct.orders = acct.orders.filter((x) => x !== o && x.id !== o.oco);
    let qty = o.qty;
    if (o.reduceOnly) {
      qty = Math.min(qty, Math.abs(positionOf(acct, symbol)?.qty ?? 0));
    }
    if (qty > 0) {
      fills.push(applyFill(acct, o, qty, at, newId(), now));
    }
    if (qty > 0 && (o.takeProfit !== undefined || o.stopLoss !== undefined)) {
      acct.orders.push(...exitPair(symbol, o.side === 'buy' ? 'sell' : 'buy', qty, o, now, newId));
    }
    tidyExits(acct, symbol);
  }
  return { fills, moved };
}

function heldIn(acct: PaperAccount, symbol: string) {
  const pos = positionOf(acct, symbol);
  if (!pos) {
    throw new PaperError('There is no position in this symbol.');
  }
  return pos;
}

export function closeOrderFor(acct: PaperAccount, symbol: string, part = 1): OrderInput {
  const { qty } = heldIn(acct, symbol);
  if (!finite(part) || part <= 0 || part > 1) {
    throw new PaperError('Close more than nothing and at most all of it.');
  }
  return { symbol, side: qty > 0 ? 'sell' : 'buy', type: 'market', qty: round(Math.abs(qty) * part), reduceOnly: true };
}

export function reverseOrderFor(acct: PaperAccount, symbol: string): OrderInput {
  const { qty } = heldIn(acct, symbol);
  return { symbol, side: qty > 0 ? 'sell' : 'buy', type: 'market', qty: round(Math.abs(qty) * 2) };
}

export const symbolsWatched = (acct: PaperAccount) => [...new Set(acct.orders.map((o) => o.symbol))];

export function sanitizeAccount(value: unknown): PaperAccount | null {
  if (!isAccount(value)) {
    return null;
  }
  const text = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 64;
  const positions = value.positions.filter(
    (p): p is PaperPosition => !!p && SYMBOL_ID.test(String(p.symbol)) && finite(p.qty) && p.qty !== 0 && finite(p.avgPrice),
  );
  const orders = value.orders.flatMap((o): PaperOrder[] => {
    try {
      const checked = validateOrder(o);
      if (!text(o.id)) {
        return [];
      }
      const level = checked.type === 'trailing' ? o.price : undefined;
      if (checked.type === 'trailing' && !(finite(level) && level > 0)) {
        return [];
      }
      return [
        {
          ...checked,
          ...(level !== undefined ? { price: level } : {}),
          id: o.id,
          created: finite(o.created) ? o.created : 0,
          ...(text(o.oco) ? { oco: o.oco } : {}),
        },
      ];
    } catch {
      return [];
    }
  });
  const fills = value.fills.filter(
    (f): f is PaperFill =>
      !!f && text(f.id) && SYMBOL_ID.test(String(f.symbol)) && (f.side === 'buy' || f.side === 'sell') && finite(f.qty) && finite(f.price) && finite(f.time) && finite(f.realized),
  );
  return {
    version: 1,
    initialCash: value.initialCash,
    cash: value.cash,
    positions: positions.map(({ symbol, qty, avgPrice }) => ({ symbol, qty, avgPrice })),
    orders: orders.slice(0, MAX_OPEN_ORDERS),
    fills: fills.slice(0, FILL_HISTORY),
    created: finite(value.created) ? value.created : Date.now(),
  };
}

export function isAccount(value: unknown): value is PaperAccount {
  const a = value as Partial<PaperAccount> | null;
  return (
    !!a &&
    a.version === 1 &&
    finite(a.cash) &&
    finite(a.initialCash) &&
    Array.isArray(a.positions) &&
    Array.isArray(a.orders) &&
    Array.isArray(a.fills)
  );
}
