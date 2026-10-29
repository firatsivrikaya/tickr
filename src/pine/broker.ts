import type { Candle } from '../data/types.ts';
import type { StrategyMetrics, StrategyReport, StrategyTrade } from '../indicators/registry.ts';

export interface StrategyConfig {
  initialCapital: number;
  qtyType: 'fixed' | 'percent_of_equity' | 'cash';
  qtyValue: number;
  pyramiding: number;
  commissionType: 'percent' | 'cash_per_contract' | 'cash_per_order';
  commissionValue: number;
  slippage: number;
  processOnClose: boolean;
  riskFreeRate: number;
}

export const DEFAULT_STRATEGY: StrategyConfig = {
  initialCapital: 1_000_000,
  qtyType: 'fixed',
  qtyValue: 1,
  pyramiding: 0,
  commissionType: 'percent',
  commissionValue: 0,
  slippage: 0,
  processOnClose: false,
  riskFreeRate: 2,
};

interface Order {
  id: string;
  direction: 1 | -1;
  qty: number;
  limit: number;
  stop: number;
  comment: string;
  // strategy.order() nets against the position without strategy.entry()'s pyramiding and reversal rules.
  raw: boolean;
}

export interface Exit {
  id: string;
  fromEntry: string;
  qtyPercent: number;
  profit: number;
  loss: number;
  limit: number;
  stop: number;
  // A trailing stop: armed once price reaches trailPrice (or, without one, moves trailPoints ticks in the trade's
  // favour), it then follows the best price reached, trailOffset ticks behind.
  trailPrice: number;
  trailPoints: number;
  trailOffset: number;
  comment: string;
}

// strategy.risk.*, as the latest call of each sets it. A loss is in cash, or in percent of the equity it is measured
// from: the highest so far for the drawdown, the day's opening equity for the day's loss.
export interface RiskRules {
  allowEntryIn: -1 | 0 | 1;
  maxPositionSize: number;
  maxDrawdown: { value: number; percent: boolean };
  maxIntradayLoss: { value: number; percent: boolean };
  maxIntradayFilledOrders: number;
  maxConsLossDays: number;
}

export interface Fill {
  price: number;
  direction: 1 | -1;
  text: string;
}

// The price path through a bar, as TradingView assumes without intrabar data: from the open to the nearer extreme,
// then to the other one, then to the close.
function path(b: Candle) {
  return b.high - b.open <= b.open - b.low ? [b.open, b.high, b.low, b.close] : [b.open, b.low, b.high, b.close];
}

// How far along the path price first reaches `level`, going up or down, and the price it fills at: the open when the
// bar opens beyond the level, the level itself otherwise.
function reach(p: number[], level: number, up: boolean): [number, number] | null {
  if (!Number.isFinite(level)) {
    return null;
  }
  if (up ? p[0] >= level : p[0] <= level) {
    return [0, p[0]];
  }
  let travelled = 0;
  for (let k = 1; k < p.length; k++) {
    const a = p[k - 1];
    const b = p[k];
    if (up ? a < level && b >= level : a > level && b <= level) {
      return [travelled + Math.abs(level - a), level];
    }
    travelled += Math.abs(b - a);
  }
  return null;
}

// Pine's broker emulator: orders placed when a bar closes fill on the next bar (market orders at its open, limit
// and stop orders and exits where its range reaches them), or at that close with process_orders_on_close. Only
// closed bars reach it, so a preview of the forming bar never trades.
export class Broker {
  readonly config: StrategyConfig;
  private pending: Order[] = [];
  private exits: Exit[] = [];
  private closing: { id: string | null; comment: string }[] = [];
  private open: StrategyTrade[] = [];
  private closed: StrategyTrade[] = [];
  private readonly equityCurve: { time: number; equity: number }[] = [];
  private readonly trails = new WeakMap<StrategyTrade, Map<string, { armed: boolean; best: number }>>();
  private netProfit = 0;
  private commission = 0;
  private lastClose = NaN;
  private firstClose = NaN;
  private mintick = 0.01;
  private bar = 0;
  private time = 0;
  readonly fills: Fill[] = [];
  readonly risk: RiskRules = {
    allowEntryIn: 0,
    maxPositionSize: Infinity,
    maxDrawdown: { value: Infinity, percent: false },
    maxIntradayLoss: { value: Infinity, percent: false },
    maxIntradayFilledOrders: Infinity,
    maxConsLossDays: Infinity,
  };
  // Once a risk rule is broken, no orders go in for the rest of the day, or for good.
  private halted: 'day' | 'all' | null = null;
  private day = NaN;
  private dayEquity = NaN;
  private dayOrders = 0;
  private lossDays = 0;
  private peak: number;

  constructor(config: StrategyConfig) {
    this.config = config;
    this.peak = config.initialCapital;
  }

  get positionSize() {
    return this.open.reduce((s, t) => s + t.direction * t.qty, 0);
  }

  get positionAvgPrice() {
    const qty = this.open.reduce((s, t) => s + t.qty, 0);
    return qty ? this.open.reduce((s, t) => s + t.entryPrice * t.qty, 0) / qty : NaN;
  }

  get openProfit() {
    return this.open.reduce((s, t) => s + (this.lastClose - t.entryPrice) * t.qty * t.direction, 0);
  }

  get netprofit() {
    return this.netProfit;
  }

  get equity() {
    return this.config.initialCapital + this.netProfit + (Number.isFinite(this.lastClose) ? this.openProfit : 0);
  }

  get closedTrades(): readonly StrategyTrade[] {
    return this.closed;
  }

  get openTrades(): readonly StrategyTrade[] {
    return this.open;
  }

  entry(id: string, direction: 1 | -1, qty: number, limit: number, stop: number, comment: string, raw = false) {
    if (this.halted) {
      return;
    }
    this.pending = this.pending.filter((o) => o.id !== id);
    this.pending.push({ id, direction, qty, limit, stop, comment, raw });
  }

  exit(e: Exit) {
    if (this.halted) {
      return;
    }
    this.exits = this.exits.filter((x) => x.id !== e.id);
    this.exits.push(e);
  }

  close(id: string | null, comment: string) {
    this.closing.push({ id, comment });
  }

  cancel(id: string | null) {
    this.pending = id === null ? [] : this.pending.filter((o) => o.id !== id);
    if (id === null) {
      this.exits = [];
    } else {
      this.exits = this.exits.filter((x) => x.id !== id);
    }
  }

  openBar(b: Candle, index: number, mintick: number, day: number) {
    this.fills.length = 0;
    this.bar = index;
    this.time = b.time;
    this.mintick = mintick;
    if (!Number.isFinite(this.firstClose)) {
      this.firstClose = b.open;
    }
    if (day !== this.day) {
      this.newDay(day, b.open);
    }
    this.marketFills(b.open);
    this.priceFills(b);
  }

  closeBar(b: Candle) {
    if (this.config.processOnClose) {
      this.marketFills(b.close);
    }
    this.lastClose = b.close;
    this.checkLosses(b.close);
    this.equityCurve.push({ time: b.time, equity: this.equity });
  }

  private newDay(day: number, price: number) {
    if (Number.isFinite(this.day)) {
      this.lossDays = this.equity < this.dayEquity ? this.lossDays + 1 : 0;
    }
    this.day = day;
    this.dayEquity = this.equity;
    this.dayOrders = 0;
    if (this.halted === 'day') {
      this.halted = null;
    }
    if (this.lossDays >= this.risk.maxConsLossDays) {
      this.halt('all', price, 'Max consecutive loss days');
    }
  }

  private checkLosses(price: number) {
    const equity = this.equity;
    this.peak = Math.max(this.peak, equity);
    const { maxDrawdown: dd, maxIntradayLoss: loss } = this.risk;
    if (this.peak - equity >= (dd.percent ? (this.peak * dd.value) / 100 : dd.value)) {
      this.halt('all', price, 'Max drawdown');
    } else if (this.dayEquity - equity >= (loss.percent ? (this.dayEquity * loss.value) / 100 : loss.value)) {
      this.halt('day', price, 'Max intraday loss');
    }
  }

  private counted(price: number) {
    this.dayOrders++;
    if (this.dayOrders >= this.risk.maxIntradayFilledOrders) {
      this.halt('day', price, 'Max intraday filled orders');
    }
  }

  private halt(until: 'day' | 'all', price: number, reason: string) {
    if (this.halted !== 'all') {
      this.halted = until;
    }
    this.pending = [];
    this.exits = [];
    this.closing = [];
    this.closeTrades(null, price, reason, '');
  }

  private marketFills(price: number) {
    for (const c of this.closing) {
      if (this.closeTrades(c.id, price, c.id ?? 'Close all', c.comment)) {
        this.counted(price);
      }
    }
    this.closing = [];
    const market = this.pending.filter((o) => !Number.isFinite(o.limit) && !Number.isFinite(o.stop));
    this.pending = this.pending.filter((o) => !market.includes(o));
    for (const o of market) {
      this.fillOrder(o, price + o.direction * this.config.slippage * this.mintick);
    }
  }

  // Limit and stop entries and the exits of open trades, in the order the bar's path reaches them.
  private priceFills(b: Candle) {
    const p = path(b);
    type Event = { at: number; price: number; run: (price: number) => void };
    const events: Event[] = [];
    for (const o of this.pending) {
      // A buy limit fills once price falls to it and a buy stop once price rises to it; sells the other way round.
      const level = Number.isFinite(o.stop) ? o.stop : o.limit;
      const up = Number.isFinite(o.stop) ? o.direction === 1 : o.direction === -1;
      const hit = reach(p, level, up);
      if (hit) {
        events.push({
          at: hit[0],
          price: hit[1],
          run: (price) => {
            if (!this.pending.includes(o)) {
              return;
            }
            this.pending = this.pending.filter((x) => x !== o);
            this.fillOrder(o, price);
          },
        });
      }
    }
    for (const trade of this.open) {
      for (const x of this.exits) {
        if (x.fromEntry && x.fromEntry !== trade.entryId) {
          continue;
        }
        const d = trade.direction;
        const target = Number.isFinite(x.limit) ? x.limit : trade.entryPrice + d * x.profit * this.mintick;
        const stop = Number.isFinite(x.stop) ? x.stop : trade.entryPrice - d * x.loss * this.mintick;
        const trail = this.trail(trade, x, p);
        if (trail) {
          events.push({
            at: trail[0],
            price: trail[1],
            run: (price) => {
              if (!this.open.includes(trade)) {
                return;
              }
              this.closeTrade(trade, (trade.qty * x.qtyPercent) / 100, price, x.id, x.comment);
              this.counted(price);
            },
          });
        }
        for (const [level, up] of [
          [target, d === 1],
          [stop, d === -1],
        ] as const) {
          const hit = reach(p, level, up);
          if (!hit) {
            continue;
          }
          events.push({
            at: hit[0],
            price: hit[1],
            run: (price) => {
              if (!this.open.includes(trade)) {
                return;
              }
              this.closeTrade(trade, (trade.qty * x.qtyPercent) / 100, price, x.id, x.comment);
              this.counted(price);
            },
          });
        }
      }
    }
    events.sort((a, b) => a.at - b.at);
    for (const e of events) {
      e.run(e.price);
    }
  }

  // Where along the bar's path the trailing stop is hit, if it is. Its armed state and best price carry over bars.
  private trail(trade: StrategyTrade, x: Exit, p: number[]): [number, number] | null {
    if (!Number.isFinite(x.trailOffset) || !(Number.isFinite(x.trailPoints) || Number.isFinite(x.trailPrice))) {
      return null;
    }
    const d = trade.direction;
    const activation = Number.isFinite(x.trailPrice) ? x.trailPrice : trade.entryPrice + d * x.trailPoints * this.mintick;
    const offset = x.trailOffset * this.mintick;
    let states = this.trails.get(trade);
    if (!states) {
      this.trails.set(trade, (states = new Map()));
    }
    const state = states.get(x.id) ?? { armed: false, best: NaN };
    states.set(x.id, state);
    if (state.armed && d * (p[0] - (state.best - d * offset)) <= 0) {
      return [0, p[0]];
    }
    let travelled = 0;
    for (let k = 1; k < p.length; k++) {
      const a = p[k - 1];
      const b = p[k];
      if (d * (b - a) > 0) {
        if (!state.armed && d * (b - activation) >= 0) {
          state.armed = true;
          state.best = b;
        } else if (state.armed) {
          state.best = d > 0 ? Math.max(state.best, b) : Math.min(state.best, b);
        }
      } else if (state.armed) {
        const stop = state.best - d * offset;
        if (d * (b - stop) <= 0) {
          return [travelled + Math.abs(a - stop), stop];
        }
      }
      travelled += Math.abs(b - a);
    }
    return null;
  }

  private quantity(o: Order, price: number) {
    if (Number.isFinite(o.qty)) {
      return o.qty;
    }
    const { qtyType, qtyValue } = this.config;
    if (qtyType === 'fixed') {
      return qtyValue;
    }
    const cash = qtyType === 'cash' ? qtyValue : (this.equity * qtyValue) / 100;
    return price > 0 ? cash / price : 0;
  }

  private fee(qty: number, price: number) {
    const { commissionType, commissionValue } = this.config;
    if (commissionType === 'percent') {
      return (qty * price * commissionValue) / 100;
    }
    if (commissionType === 'cash_per_contract') {
      return qty * commissionValue;
    }
    return commissionValue;
  }

  private fillOrder(o: Order, price: number) {
    const qty = this.quantity(o, price);
    if (!(qty > 0) || this.halted) {
      return;
    }
    const opposite = this.open.filter((t) => t.direction !== o.direction);
    if (o.raw) {
      // Net against the opposite side first, oldest trades first, then open what is left.
      let left = qty;
      for (const t of opposite) {
        if (left <= 0) {
          break;
        }
        const part = Math.min(left, t.qty);
        this.closeTrade(t, part, price, o.id, o.comment);
        left -= part;
      }
      if (left > 0) {
        this.openTrade(o, left, price);
      }
      this.counted(price);
      return;
    }
    if (opposite.length) {
      this.closeTrades(null, price, o.id, o.comment);
    } else if (this.open.length >= Math.max(1, this.config.pyramiding)) {
      return;
    }
    const { allowEntryIn, maxPositionSize } = this.risk;
    const room = maxPositionSize - Math.abs(this.positionSize);
    if ((allowEntryIn === 0 || allowEntryIn === o.direction) && room > 0) {
      this.openTrade(o, Math.min(qty, room), price);
    } else if (!opposite.length) {
      return;
    }
    this.counted(price);
  }

  private openTrade(o: Order, qty: number, price: number) {
    const commission = this.fee(qty, price);
    this.commission += commission;
    this.open.push({
      entryId: o.id,
      entryComment: o.comment,
      direction: o.direction,
      qty,
      entryBar: this.bar,
      entryTime: this.time,
      entryPrice: price,
      commission,
    });
    this.fills.push({ price, direction: o.direction, text: o.comment || o.id });
  }

  private closeTrades(id: string | null, price: number, exitId: string, comment: string) {
    const trades = this.open.filter((x) => id === null || x.entryId === id);
    for (const t of trades) {
      this.closeTrade(t, t.qty, price, exitId, comment);
    }
    return trades.length > 0;
  }

  private closeTrade(t: StrategyTrade, qty: number, price: number, exitId: string, comment: string) {
    const part = Math.min(qty, t.qty);
    if (!(part > 0)) {
      return;
    }
    const share = part / t.qty;
    const entryFee = t.commission * share;
    const exitFee = this.fee(part, price);
    this.commission += exitFee;
    const profit = (price - t.entryPrice) * part * t.direction - entryFee - exitFee;
    this.netProfit += profit;
    this.closed.push({
      ...t,
      qty: part,
      commission: entryFee + exitFee,
      exitId,
      exitComment: comment,
      exitBar: this.bar,
      exitTime: this.time,
      exitPrice: price,
      profit,
    });
    if (part >= t.qty) {
      this.open = this.open.filter((x) => x !== t);
    } else {
      t.qty -= part;
      t.commission -= entryFee;
    }
    this.fills.push({ price, direction: t.direction === 1 ? -1 : 1, text: comment || exitId });
  }

  report(): StrategyReport {
    return { trades: this.closed, open: this.open, equity: this.equityCurve, metrics: this.metrics() };
  }

  private metrics(): StrategyMetrics {
    const initial = this.config.initialCapital;
    const wins = this.closed.filter((t) => (t.profit ?? 0) > 0);
    const losses = this.closed.filter((t) => (t.profit ?? 0) < 0);
    const sum = (ts: readonly StrategyTrade[]) => ts.reduce((s, t) => s + (t.profit ?? 0), 0);
    const grossProfit = sum(wins);
    const grossLoss = -sum(losses);
    let peak = initial;
    let maxDrawdown = 0;
    let maxDrawdownPct = 0;
    for (const { equity } of this.equityCurve) {
      peak = Math.max(peak, equity);
      if (peak - equity > maxDrawdown) {
        maxDrawdown = peak - equity;
        maxDrawdownPct = (100 * maxDrawdown) / peak;
      }
    }
    const n = this.closed.length;
    const bars = this.closed.reduce((s, t) => s + ((t.exitBar ?? t.entryBar) - t.entryBar), 0);
    const buyHold = Number.isFinite(this.firstClose) && this.firstClose > 0 ? (this.lastClose / this.firstClose - 1) * 100 : NaN;
    return {
      initialCapital: initial,
      netProfit: this.netProfit,
      netProfitPct: (100 * this.netProfit) / initial,
      openProfit: Number.isFinite(this.lastClose) ? this.openProfit : 0,
      grossProfit,
      grossLoss,
      profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : NaN,
      trades: n,
      wins: wins.length,
      losses: losses.length,
      winRate: n ? (100 * wins.length) / n : NaN,
      avgTrade: n ? this.netProfit / n : NaN,
      avgWin: wins.length ? grossProfit / wins.length : NaN,
      avgLoss: losses.length ? grossLoss / losses.length : NaN,
      largestWin: wins.length ? Math.max(...wins.map((t) => t.profit ?? 0)) : NaN,
      largestLoss: losses.length ? Math.min(...losses.map((t) => t.profit ?? 0)) : NaN,
      maxDrawdown,
      maxDrawdownPct,
      commission: this.commission,
      avgBarsInTrade: n ? bars / n : NaN,
      buyHoldPct: buyHold,
      riskFreeRate: this.config.riskFreeRate,
    };
  }
}
