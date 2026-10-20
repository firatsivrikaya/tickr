import {
  ALERT_LOG_LIMIT,
  AlertEngine,
  CONTINUOUS,
  TradingClocks,
  alertLevel,
  fireAlert,
  type Alert,
  type AlertEvent,
} from './alerts';
import { formatPrice, pricePrecision } from './chart/format';
import { serverStream } from './data/serverStream';
import { tickerOf } from './data/symbols';
import type { DataFeed } from './data/types';
import { loadAlertLog, loadAlerts, saveAlertLog, saveAlerts } from './store';
import type { StudyAlerts } from './studyAlerts';

export interface AlertSyncHandlers {
  onChange(alerts: Alert[], log: AlertEvent[]): void;
  onFire(event: AlertEvent): void;
  onError(message: string): void;
  // Indicator alerts' latest values changed; only the alerts list needs redrawing.
  onValues(): void;
  // The source of a user script by the hash an alert names, if this browser still has that version.
  scriptSource(hash: string): Promise<string | undefined>;
}

const MIGRATED_KEY = 'tickr:alerts:migrated';
const API = '/api/alerts';

const format = (p: number) => formatPrice(p, pricePrecision(p));

async function putJson(url: string, body: unknown) {
  const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) {
    throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
  }
  return res;
}

function base64UrlToBytes(value: string) {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

function readFlag() {
  try {
    return localStorage.getItem(MIGRATED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeFlag() {
  try {
    localStorage.setItem(MIGRATED_KEY, '1');
  } catch {}
}

export class AlertSync {
  alerts: Alert[] = loadAlerts();
  log: AlertEvent[] = loadAlertLog();
  mode: 'local' | 'server' = 'local';
  pushActive = false;
  private readonly engine = new AlertEngine((alert, price, now, level) => this.fireLocally(alert, price, now, level));
  private readonly clocks = new TradingClocks((symbol, from, to) => this.feed.sessions?.(symbol, from, to) ?? null);
  // Indicator alerts evaluated here, only without the server; loaded when the first one needs it.
  private studies: StudyAlerts | null = null;
  private studiesLoading = false;
  private values: Record<string, number> = {};
  private valuesTimer: ReturnType<typeof setInterval> | undefined;
  private feedKey = '';
  private unsubscribe = () => {};

  constructor(
    private readonly feed: DataFeed,
    private readonly handlers: AlertSyncHandlers,
  ) {}

  async start() {
    this.changed();
    const snapshot = await fetch(API, { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<{ alerts: Alert[]; log: AlertEvent[]; values?: Record<string, number> }>) : null))
      .catch(() => null);
    if (!snapshot || !Array.isArray(snapshot.alerts)) {
      this.watchLocally();
      return;
    }
    this.mode = 'server';
    this.values = snapshot.values ?? {};
    let alerts = snapshot.alerts;
    if (!readFlag()) {
      const known = new Set(alerts.map((a) => a.id));
      const local = this.alerts.filter((a) => !known.has(a.id));
      if (local.length && (await this.push([...alerts, ...local]))) {
        alerts = [...alerts, ...local];
      }
      writeFlag();
    }
    this.apply(alerts, snapshot.log);
    this.listen();
    void this.enablePush();
  }

  set(next: Alert[]) {
    this.alerts = next;
    this.changed();
    if (this.mode === 'server') {
      void this.push(next);
    } else {
      this.watchLocally();
    }
  }

  clearLog() {
    this.log = [];
    this.changed();
    if (this.mode === 'server') {
      void fetch(`${API}/log`, { method: 'DELETE' }).catch(() => {});
    }
  }

  async enablePush() {
    if (this.mode !== 'server' || this.pushActive) {
      return;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || Notification.permission !== 'granted') {
      return;
    }
    try {
      const registration = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const { key } = (await (await fetch('/api/push/key')).json()) as { key: string };
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(key) }));
      const res = await fetch('/api/push/subscription', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subscription.toJSON()),
      });
      this.pushActive = res.ok;
    } catch {
      this.pushActive = false;
    }
  }

  private async push(alerts: Alert[]) {
    try {
      const res = await putJson(API, alerts);
      const { missingScripts = [] } = (await res.json()) as { missingScripts?: string[] };
      await this.uploadScripts(missingScripts);
      return true;
    } catch (e) {
      this.handlers.onError(`Couldn't save alerts: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  // The server keeps only the scripts its alerts run, and asks for any it doesn't have yet.
  private async uploadScripts(hashes: string[]) {
    for (const hash of hashes) {
      const source = await this.handlers.scriptSource(hash).catch(() => undefined);
      if (source === undefined) {
        this.handlers.onError("A script alert can't run: that version of its script is no longer in this browser. Recreate the alert.");
        continue;
      }
      await putJson(`/api/scripts/${hash}`, { source });
    }
  }

  private listen() {
    serverStream.wantAlerts();
    serverStream.on('snapshot', (data: { alerts: Alert[]; log: AlertEvent[] }) => this.apply(data.alerts, data.log));
    serverStream.on('alerts', (alerts: Alert[]) => this.apply(alerts, this.log));
    serverStream.on('log', (log: AlertEvent[]) => this.apply(this.alerts, log));
    serverStream.on('values', (values: Record<string, number>) => {
      this.values = values;
      this.handlers.onValues();
    });
    serverStream.on('fired', (event: AlertEvent) => {
      this.apply(this.alerts, [event, ...this.log.filter((l) => l.time !== event.time || l.alertId !== event.alertId || l.symbol !== event.symbol)]);
      this.handlers.onFire(event);
    });
  }

  private apply(alerts: Alert[], log: AlertEvent[]) {
    this.alerts = alerts;
    this.log = log.slice(0, ALERT_LOG_LIMIT);
    this.changed();
  }

  private changed() {
    saveAlerts(this.alerts);
    saveAlertLog(this.log);
    this.handlers.onChange(this.alerts, this.log);
  }

  private watchLocally() {
    if (this.mode !== 'local') {
      return;
    }
    if (this.studies) {
      this.studies.setAlerts(this.alerts);
    } else if (this.alerts.some((a) => a.study) && !this.studiesLoading) {
      this.studiesLoading = true;
      void import('./studyAlerts')
        .then(({ StudyAlerts }) => {
          this.studies = new StudyAlerts(this.feed, { onFire: (alert, price, now, value) => this.fireLocally(alert, price, now, value) });
          if (this.mode === 'local') {
            this.studies.setAlerts(this.alerts);
          }
        })
        .catch(() => {})
        .finally(() => (this.studiesLoading = false));
    }
    const watching = this.alerts.some((a) => a.study && a.active);
    if (watching && !this.valuesTimer) {
      this.valuesTimer = setInterval(() => this.handlers.onValues(), 5000);
    }
    if (!watching && this.valuesTimer) {
      clearInterval(this.valuesTimer);
      this.valuesTimer = undefined;
    }
    const symbols = [...new Set(this.alerts.filter((a) => a.active && !a.study).map((a) => a.symbol))].sort();
    if (symbols.join() === this.feedKey) {
      return;
    }
    this.feedKey = symbols.join();
    this.unsubscribe();
    for (const s of symbols) {
      this.engine.forget(s);
    }
    this.unsubscribe = this.feed.subscribeTickers(symbols, (t) =>
      this.engine.check(this.alerts, t.symbol, t.price, Date.now(), (a) => this.clocks.clockFor(a)),
    );
  }

  // Where an alert's level is now; for line alerts that's the line's price at this moment, measured on the
  // symbol's trading clock (wall time until its calendar has loaded).
  levelOf(alert: Alert, now = Date.now()) {
    if (alert.study) {
      return this.mode === 'server' ? (this.values[alert.id] ?? NaN) : (this.studies?.value(alert) ?? NaN);
    }
    return alertLevel(alert, now, this.clocks.clockFor(alert, now) ?? CONTINUOUS);
  }

  private fireLocally(alert: Alert, price: number, now: number, level: number) {
    const fired = fireAlert(alert, price, now, tickerOf(alert.symbol), format, level);
    this.log = [fired.event, ...this.log].slice(0, ALERT_LOG_LIMIT);
    this.set(this.alerts.map((a) => (a.id === alert.id ? fired.alert : a)));
    this.handlers.onFire(fired.event);
  }
}
