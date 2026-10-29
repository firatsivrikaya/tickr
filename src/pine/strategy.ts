import type { StrategyTrade } from '../indicators/registry.ts';
import { fn, type Builtin, type BuiltinValue } from './builtins.ts';
import type { RiskRules } from './broker.ts';
import type { Runtime } from './runtime.ts';
import { NA, isNa, num, toText, truthy } from './values.ts';

// Orders only go in when a bar closes and the script runs as a strategy; previews of the forming bar don't trade.
const acting = (rt: Runtime, when: unknown) => rt.commit && rt.broker !== null && (when === undefined || truthy(when));

// Pine v4 passes a bool for long, and a script may write it as 0 or 1.
const isShort = (v: unknown) => v === 'short' || v === false || v === 0;

function direction(a: unknown, long: unknown): 1 | -1 {
  if (isShort(a) || (a === undefined && isShort(long))) {
    return -1;
  }
  return 1;
}

const price = (v: unknown) => (v === undefined || isNa(v) ? NaN : num(v));
const text = (v: unknown) => (v === undefined || isNa(v) ? '' : toText(v));

const ORDER_PARAMS = [
  'id', 'direction', 'qty', 'limit', 'stop', 'oca_name', 'oca_type', 'comment', 'when', 'alert_message', 'disable_alert', 'long',
];

const order = (raw: boolean): Builtin =>
  fn(
    ORDER_PARAMS,
    (a, rt) => {
      if (!acting(rt, a[8])) {
        return NA;
      }
      rt.broker!.entry(toText(a[0]), direction(a[1], a[11]), price(a[2]), price(a[3]), price(a[4]), text(a[7]), raw);
      return NA;
    },
    { required: 1 },
  );

const rule = (params: string[], set: (r: RiskRules, a: unknown[]) => void): Builtin =>
  fn(
    params,
    (a, rt) => {
      if (acting(rt, undefined)) {
        set(rt.broker!.risk, a);
      }
      return NA;
    },
    { required: 1 },
  );

const limit = (v: unknown) => (isNa(v) ? Infinity : num(v));
const loss = (a: unknown[]) => ({ value: limit(a[0]), percent: a[1] !== 'cash' });

const RISK: Record<string, Builtin> = {
  allow_entry_in: rule(['value'], (r, a) => {
    r.allowEntryIn = a[0] === 'long' ? 1 : a[0] === 'short' ? -1 : 0;
  }),
  max_position_size: rule(['contracts'], (r, a) => {
    r.maxPositionSize = limit(a[0]);
  }),
  max_drawdown: rule(['value', 'type', 'alert_message'], (r, a) => {
    r.maxDrawdown = loss(a);
  }),
  max_intraday_loss: rule(['value', 'type', 'alert_message'], (r, a) => {
    r.maxIntradayLoss = loss(a);
  }),
  max_intraday_filled_orders: rule(['count', 'alert_message'], (r, a) => {
    r.maxIntradayFilledOrders = limit(a[0]);
  }),
  max_cons_loss_days: rule(['count', 'alert_message'], (r, a) => {
    r.maxConsLossDays = limit(a[0]);
  }),
};

type Field = (t: StrategyTrade, rt: Runtime) => unknown;

const trade = (list: (rt: Runtime) => readonly StrategyTrade[] | undefined, read: Field): Builtin =>
  fn(['trade_num'], (a, rt) => {
    const t = list(rt)?.[Math.trunc(num(a[0]))];
    return t === undefined ? NA : (read(t, rt) ?? NA);
  });

const closed = (rt: Runtime) => rt.broker?.closedTrades;
const open = (rt: Runtime) => rt.broker?.openTrades;
const TRADE_FIELDS: Record<string, Field> = {
  entry_price: (t) => t.entryPrice,
  entry_time: (t) => t.entryTime,
  entry_bar_index: (t) => t.entryBar,
  entry_id: (t) => t.entryId,
  entry_comment: (t) => t.entryComment,
  size: (t) => t.direction * t.qty,
  commission: (t) => t.commission,
};
const CLOSED_FIELDS: Record<string, Field> = {
  ...TRADE_FIELDS,
  exit_price: (t) => t.exitPrice,
  exit_time: (t) => t.exitTime,
  exit_bar_index: (t) => t.exitBar,
  exit_id: (t) => t.exitId,
  exit_comment: (t) => t.exitComment,
  profit: (t) => t.profit,
};
const OPEN_FIELDS: Record<string, Field> = {
  ...TRADE_FIELDS,
  profit: (t, rt) => (rt.bar.close - t.entryPrice) * t.qty * t.direction,
};

export const STRATEGY: Record<string, Builtin> = {
  entry: order(false),
  order: order(true),
  exit: fn(
    [
      'id', 'from_entry', 'qty', 'qty_percent', 'profit', 'limit', 'loss', 'stop', 'trail_price', 'trail_points', 'trail_offset',
      'oca_name', 'comment', 'comment_profit', 'comment_loss', 'comment_trailing', 'alert_message', 'alert_profit',
      'alert_loss', 'alert_trailing', 'disable_alert', 'when',
    ],
    (a, rt) => {
      if (!acting(rt, a[21])) {
        return NA;
      }
      rt.broker!.exit({
        id: toText(a[0]),
        fromEntry: text(a[1]),
        qtyPercent: a[3] === undefined || isNa(a[3]) ? 100 : num(a[3]),
        profit: price(a[4]),
        limit: price(a[5]),
        loss: price(a[6]),
        stop: price(a[7]),
        trailPrice: price(a[8]),
        trailPoints: price(a[9]),
        trailOffset: price(a[10]),
        comment: text(a[12]),
      });
      return NA;
    },
    { required: 1 },
  ),
  close: fn(
    ['id', 'comment', 'qty', 'qty_percent', 'alert_message', 'immediately', 'disable_alert', 'when'],
    (a, rt) => {
      if (acting(rt, a[7])) {
        rt.broker!.close(toText(a[0]), text(a[1]));
      }
      return NA;
    },
    { required: 1 },
  ),
  close_all: fn(
    ['comment', 'alert_message', 'immediately', 'disable_alert', 'when'],
    (a, rt) => {
      if (acting(rt, a[4])) {
        rt.broker!.close(null, text(a[0]));
      }
      return NA;
    },
    { required: 0 },
  ),
  cancel: fn(
    ['id', 'when'],
    (a, rt) => {
      if (acting(rt, a[1])) {
        rt.broker!.cancel(toText(a[0]));
      }
      return NA;
    },
    { required: 1 },
  ),
  cancel_all: fn(
    ['when'],
    (a, rt) => {
      if (acting(rt, a[0])) {
        rt.broker!.cancel(null);
      }
      return NA;
    },
    { required: 0 },
  ),
  ...Object.fromEntries(Object.entries(RISK).map(([k, f]) => [`risk.${k}`, f])),
  ...Object.fromEntries(Object.entries(CLOSED_FIELDS).map(([k, read]) => [`closedtrades.${k}`, trade(closed, read)])),
  ...Object.fromEntries(Object.entries(OPEN_FIELDS).map(([k, read]) => [`opentrades.${k}`, trade(open, read)])),
};

const series = (get: (rt: Runtime) => unknown): BuiltinValue => ({ get });
const constant = (value: unknown): BuiltinValue => ({ value });
const broker = <T>(read: (b: NonNullable<Runtime['broker']>) => T, fallback: T) => series((rt) => (rt.broker ? read(rt.broker) : fallback));
const count = (pick: (t: StrategyTrade) => boolean) => broker((b) => b.closedTrades.filter(pick).length, 0);

export const STRATEGY_VALUES: Record<string, BuiltinValue> = {
  long: constant('long'),
  short: constant('short'),
  fixed: constant('fixed'),
  cash: constant('cash'),
  percent_of_equity: constant('percent_of_equity'),
  'commission.percent': constant('percent'),
  'commission.cash_per_contract': constant('cash_per_contract'),
  'commission.cash_per_order': constant('cash_per_order'),
  'direction.all': constant('all'),
  'direction.long': constant('long'),
  'direction.short': constant('short'),
  'oca.none': constant('none'),
  'oca.cancel': constant('cancel'),
  'oca.reduce': constant('reduce'),
  position_size: broker((b) => b.positionSize, 0),
  position_avg_price: broker((b) => b.positionAvgPrice, NA),
  position_entry_name: broker((b) => b.openTrades[0]?.entryId ?? '', ''),
  equity: broker((b) => b.equity, NA),
  netprofit: broker((b) => b.netprofit, 0),
  openprofit: broker((b) => b.openProfit, 0),
  initial_capital: broker((b) => b.config.initialCapital, NA),
  grossprofit: broker((b) => b.closedTrades.reduce((s, t) => s + Math.max(0, t.profit ?? 0), 0), 0),
  grossloss: broker((b) => -b.closedTrades.reduce((s, t) => s + Math.min(0, t.profit ?? 0), 0), 0),
  closedtrades: broker((b) => b.closedTrades.length, 0),
  opentrades: broker((b) => b.openTrades.length, 0),
  wintrades: count((t) => (t.profit ?? 0) > 0),
  losstrades: count((t) => (t.profit ?? 0) < 0),
  eventrades: count((t) => t.profit === 0),
};
