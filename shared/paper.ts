// Paper trading: a practice account that fills orders against live prices. Pure, so the server runs it and tests
// check it; the browser only shows it.

export type Side = 'buy' | 'sell';
export type OrderType = 'market' | 'limit' | 'stop' | 'trailing';

export interface PaperOrder {
  id: string;
  symbol: string;
  side: Side;
  type: OrderType;
  qty: number;
  // The limit price, or the stop's trigger price: for a trailing stop, where it has trailed to so far.
  price?: number;
  // A trailing stop's distance behind the best price since it was placed.
  trail?: number;
  // A bracket: after the order fills, a take-profit limit and a stop-loss go in on the other side, each cancelling the
  // other when it fills.
  takeProfit?: number;
  stopLoss?: number;
  // An exit that may only shrink a position, never open or flip one; cancelled once the position is gone.
  reduceOnly?: boolean;
  // The other half of a take-profit/stop-loss pair.
  oco?: string;
  created: number;
}

export interface PaperPosition {
  symbol: string;
  // Positive long, negative short.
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
  // Profit or loss the fill realised by reducing a position.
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
const MAX_OPEN_ORDERS = 500;
const SYMBOL_ID = /^[A-Z0-9]{1,12}:[A-Z0-9][A-Z0-9.\-]{0,19}$/;
// Quantities and prices are kept to this many significant digits, so float dust never leaves a 1e-17 position open.
const round = (v: number) => Number(v.toPrecision(12));

export class PaperError extends Error {}

export function newAccount(cash = DEFAULT_CASH, now = Date.now()): PaperAccount {
  return { version: 1, initialCash: cash, cash, positions: [], orders: [], fills: [], created: now };
}

export const positionOf = (acct: PaperAccount, symbol: string) => acct.positions.find((p) => p.symbol === symbol);
const sign = (side: Side) => (side === 'buy' ? 1 : -1);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

// Cash plus what open positions are worth at `prices`; a position without a price counts at its average.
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

// Checks a bracket against the price the entry will fill near: a buy's take-profit above it and stop-loss below.
function checkBracket(o: OrderInput, ref: number) {
  const dir = sign(o.side);
  if (o.takeProfit !== undefined && (o.takeProfit - ref) * dir <= 0) {
    throw new PaperError(`The take-profit must be ${o.side === 'buy' ? 'above' : 'below'} the entry.`);
  }
  if (o.stopLoss !== undefined && (o.stopLoss - ref) * dir >= 0) {
    throw new PaperError(`The stop-loss must be ${o.side === 'buy' ? 'below' : 'above'} the entry.`);
  }
}

// What an order would add to the account's gross exposure, beyond what it closes.
function addedExposure(acct: PaperAccount, o: { symbol: string; side: Side; qty: number }, price: number) {
  const held = positionOf(acct, o.symbol)?.qty ?? 0;
  const after = held + sign(o.side) * o.qty;
  return Math.max(0, Math.abs(after) - Math.abs(held)) * price;
}

// What the resting orders would add once filled, each on top of the ones before it. Orders that only reduce don't.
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

// Without leverage: everything held, plus what waiting orders and the new one add, may be worth at most the equity.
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
    throw new PaperError('No price for this symbol yet. Try again in a moment.');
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

// Moves a resting order to `price`. An entry's bracket must still sit on the right sides of its new price.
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

// The price `o` fills at when the market trades at `price`, or null while it waits. A limit fills at its price or
// better; a stop, trailing or not, becomes a market order once touched and fills at the market.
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

// Reduce-only exits are trimmed to what is still held, and dropped once nothing is.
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

// Fills every order on `symbol` that `price` reaches, then moves trailing stops it didn't fill up behind it (down,
// for a buy). `newId` names fills and bracket exits. Returns the fills made, and whether a trailing stop moved.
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
      const exit = (type: OrderType, at: number): PaperOrder => ({
        id: newId(),
        symbol,
        side: o.side === 'buy' ? 'sell' : 'buy',
        type,
        qty,
        price: at,
        reduceOnly: true,
        created: now,
      });
      const tp = o.takeProfit !== undefined ? exit('limit', o.takeProfit) : null;
      const sl = o.stopLoss !== undefined ? exit('stop', o.stopLoss) : null;
      if (tp && sl) {
        tp.oco = sl.id;
        sl.oco = tp.id;
      }
      if (tp) {
        acct.orders.push(tp);
      }
      if (sl) {
        acct.orders.push(sl);
      }
    }
    tidyExits(acct, symbol);
  }
  return { fills, moved };
}

export function closeOrderFor(acct: PaperAccount, symbol: string): OrderInput {
  const pos = positionOf(acct, symbol);
  if (!pos) {
    throw new PaperError('There is no position in this symbol.');
  }
  return { symbol, side: pos.qty > 0 ? 'sell' : 'buy', type: 'market', qty: Math.abs(pos.qty), reduceOnly: true };
}

export const symbolsWatched = (acct: PaperAccount) => [...new Set(acct.orders.map((o) => o.symbol))];

// An account from a backup file, rebuilt from the fields that check out; null when it isn't one.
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
