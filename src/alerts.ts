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
}

export const CONDITIONS: Record<AlertCondition, string> = {
  cross: 'Crossing',
  crossUp: 'Crossing up',
  crossDown: 'Crossing down',
  above: 'Greater than',
  below: 'Less than',
};

export const REPEAT_COOLDOWN_MS = 60_000;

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

export class AlertEngine {
  private readonly last = new Map<string, number>();

  constructor(private readonly onFire: (alert: Alert, price: number, now: number) => void) {}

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
