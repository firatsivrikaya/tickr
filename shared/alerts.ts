export type AlertCondition = 'cross' | 'crossUp' | 'crossDown' | 'above' | 'below';

export interface Alert {
  id: string;
  symbol: string;
  condition: AlertCondition;
  price: number;
  repeat: boolean;
  active: boolean;
  message?: string;
  created: number;
  fired?: number;
}

export interface AlertEvent {
  alertId: string;
  symbol: string;
  text: string;
  price: number;
  time: number;
  message?: string;
}

export const CONDITIONS: Record<AlertCondition, string> = {
  cross: 'Crossing',
  crossUp: 'Crossing up',
  crossDown: 'Crossing down',
  above: 'Greater than',
  below: 'Less than',
};

export const REPEAT_COOLDOWN_MS = 60_000;
export const ALERT_LOG_LIMIT = 100;

const SYMBOL_ID = /^[A-Z0-9]{1,12}:[A-Z0-9][A-Z0-9.\-]{0,19}$/;

export function triggered(condition: AlertCondition, level: number, prev: number | undefined, price: number) {
  if (condition === 'above') return price > level;
  if (condition === 'below') return price < level;
  if (prev === undefined) return false;
  const up = prev < level && price >= level;
  const down = prev > level && price <= level;
  if (condition === 'crossUp') return up;
  if (condition === 'crossDown') return down;
  return up || down;
}

export function fireAlert(alert: Alert, price: number, now: number, ticker: string, format: (price: number) => string) {
  const event: AlertEvent = {
    alertId: alert.id,
    symbol: alert.symbol,
    text: `${ticker} ${CONDITIONS[alert.condition].toLowerCase()} ${format(alert.price)}`,
    price,
    time: now,
    message: alert.message,
  };
  return { alert: { ...alert, fired: now, active: alert.repeat }, event };
}

export function isAlert(value: unknown): value is Alert {
  if (!value || typeof value !== 'object') return false;
  const a = value as Record<string, unknown>;
  return (
    typeof a.id === 'string' &&
    a.id.length > 0 &&
    a.id.length <= 64 &&
    typeof a.symbol === 'string' &&
    SYMBOL_ID.test(a.symbol) &&
    typeof a.condition === 'string' &&
    a.condition in CONDITIONS &&
    typeof a.price === 'number' &&
    Number.isFinite(a.price) &&
    a.price > 0 &&
    typeof a.repeat === 'boolean' &&
    typeof a.active === 'boolean' &&
    typeof a.created === 'number' &&
    (a.message === undefined || (typeof a.message === 'string' && a.message.length <= 500)) &&
    (a.fired === undefined || typeof a.fired === 'number')
  );
}

export class AlertEngine {
  private readonly last = new Map<string, number>();
  private readonly onFire: (alert: Alert, price: number, now: number) => void;

  constructor(onFire: (alert: Alert, price: number, now: number) => void) {
    this.onFire = onFire;
  }

  check(alerts: Alert[], symbol: string, price: number, now = Date.now()) {
    const prev = this.last.get(symbol);
    this.last.set(symbol, price);
    for (const alert of alerts) {
      if (!alert.active || alert.symbol !== symbol) continue;
      if (alert.repeat && alert.fired !== undefined && now - alert.fired < REPEAT_COOLDOWN_MS) continue;
      if (triggered(alert.condition, alert.price, prev, price)) this.onFire(alert, price, now);
    }
  }

  forget(symbol: string) {
    this.last.delete(symbol);
  }
}
