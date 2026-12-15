import {
  ALERT_LOG_LIMIT,
  AlertEngine,
  CONTINUOUS,
  TradingClocks,
  alertLevel,
  expire,
  fireAlert,
  nextExpiry,
  onBars,
  type Alert,
  type AlertChange,
  type AlertEvent,
  type AlertTerm,
  type ClockFor,
} from './alerts';
import { formatPrice, pricePrecision } from './chart/format';
import { serverStream } from './data/serverStream';
import { tickerOf } from './data/symbols';
import type { DataFeed } from './data/types';
import { KEYS } from './keys';
import { read, write } from './storage';
import { loadAlertLog, loadAlerts, saveAlertLog, saveAlerts } from './store';
import type { StudyAlerts } from './studyAlerts';

export interface AlertSyncHandlers {
  onChange(alerts: Alert[], log: AlertEvent[]): void;
  onFire(event: AlertEvent): void;
  onError(message: string): void;
  onValues(): void;
  onServer(): void;
  scriptSource(hash: string): Promise<string | undefined>;
}

const API = '/api/alerts';
const RETRY_MS = 5000;

interface Snapshot {
  alerts: Alert[];
  log: AlertEvent[];
  values?: Record<string, number>;
}

const format = (p: number) => formatPrice(p, pricePrecision(p));

async function sendJson(method: string, url: string, body: unknown) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) {
    throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
  }
  return res;
}

function changeOf(before: Alert[], next: Alert[]): AlertChange {
  const old = new Map(before.map((a) => [a.id, a]));
  const kept = new Set(next.map((a) => a.id));
  return { set: next.filter((a) => old.get(a.id) !== a), remove: before.filter((a) => !kept.has(a.id)).map((a) => a.id) };
}

function base64UrlToBytes(value: string) {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export class AlertSync {
  alerts: Alert[] = loadAlerts();
  log: AlertEvent[] = loadAlertLog();
  mode: 'local' | 'server' = 'local';
  pushActive = false;
  private readonly engine = new AlertEngine((alert, price, now, level) => this.fireLocally(alert, price, now, level));
  private readonly clocks = new TradingClocks((symbol, from, to) => this.feed.sessions?.(symbol, from, to) ?? null);
  private readonly clockFor: ClockFor = (symbol, line) => this.clocks.clockFor(symbol, line);
  private studyAlerts: typeof import('./studyAlerts') | null = null;
  private loadingStudies = false;
  private studies: StudyAlerts | null = null;
  private values: Record<string, number> = {};
  private valuesTimer: ReturnType<typeof setInterval> | undefined;
  private feedKey = '';
  private unsubscribe = () => {};
  private readonly touched = new Set<string>();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private connecting: Promise<void> | null = null;
  private readonly held = new Set<string>();

  constructor(
    private readonly feed: DataFeed,
    private readonly handlers: AlertSyncHandlers,
  ) {}

  start() {
    this.changed();
    return this.connect();
  }

  private connect() {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.connecting ??= this.tryServer().finally(() => (this.connecting = null));
    return this.connecting;
  }

  private async tryServer() {
    const res = await fetch(API, { cache: 'no-store' }).catch(() => null);
    const snapshot = res?.ok ? ((await res.json().catch(() => null)) as Snapshot | null) : null;
    if (snapshot && Array.isArray(snapshot.alerts)) {
      await this.useServer(snapshot);
      return;
    }
    this.watchLocally();
    // No answer, or a proxy's 5xx, means the server is away for now; a 404 or a page in place of JSON means there is
    // none (a static deploy).
    if (!res || res.status >= 500) {
      this.retryTimer = setTimeout(() => void this.connect(), RETRY_MS);
    }
  }

  // Carries over what this tab changed while it evaluated alone, so an alert is never checked in both places.
  private async useServer(snapshot: Snapshot) {
    this.mode = 'server';
    this.stopLocal();
    this.values = snapshot.values ?? {};
    const server = new Set(snapshot.alerts.map((a) => a.id));
    const carry = new Set(this.touched);
    if (!read(KEYS.alertsMigrated)) {
      this.alerts.filter((a) => !server.has(a.id)).forEach((a) => carry.add(a.id));
    }
    this.touched.clear();
    let alerts = snapshot.alerts;
    if (carry.size) {
      const mine = new Map(this.alerts.map((a) => [a.id, a]));
      const merged = [
        ...snapshot.alerts.flatMap((a) => (carry.has(a.id) ? (mine.get(a.id) ?? []) : a)),
        ...this.alerts.filter((a) => carry.has(a.id) && !server.has(a.id)),
      ];
      const change = {
        set: this.alerts.filter((a) => carry.has(a.id)),
        remove: [...carry].filter((id) => !mine.has(id) && server.has(id)),
      };
      if (await this.push(change)) {
        alerts = merged;
      }
    }
    write(KEYS.alertsMigrated, 1);
    this.apply(alerts, snapshot.log);
    this.listen();
    this.handlers.onServer();
    void this.enablePush();
  }

  private stopLocal() {
    clearTimeout(this.retryTimer);
    this.unsubscribe();
    this.unsubscribe = () => {};
    this.feedKey = '';
    this.studies?.close();
    this.studies = null;
    clearInterval(this.valuesTimer);
    this.valuesTimer = undefined;
    clearTimeout(this.expiryTimer);
  }

  set(next: Alert[]) {
    const change = changeOf(this.alerts, next);
    if (this.mode === 'local') {
      change.set.forEach((a) => this.touched.add(a.id));
      change.remove.forEach((id) => this.touched.add(id));
    }
    this.alerts = next;
    this.changed();
    if (this.mode === 'server') {
      void this.push(change);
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

  private async push(change: AlertChange) {
    try {
      const res = await sendJson('PATCH', API, change);
      const { missingScripts = [] } = (await res.json()) as { missingScripts?: string[] };
      await this.uploadScripts(missingScripts);
      return true;
    } catch (e) {
      this.handlers.onError(`Couldn't save alerts: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  private async uploadScripts(hashes: string[]) {
    for (const hash of hashes) {
      const source = await this.handlers.scriptSource(hash).catch(() => undefined);
      if (source === undefined) {
        this.handlers.onError("A script alert can't run: that version of its script is no longer in this browser. Recreate the alert.");
        continue;
      }
      await sendJson('PUT', `/api/scripts/${hash}`, { source });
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

  // Fetched while the server still answers, since the tab evaluates these alerts itself once it doesn't.
  private loadStudies() {
    if (this.studyAlerts || this.loadingStudies || !this.alerts.some(onBars)) {
      return;
    }
    this.loadingStudies = true;
    void import('./studyAlerts')
      .then((m) => {
        this.studyAlerts = m;
        this.watchLocally();
      })
      .catch(() => {})
      .finally(() => (this.loadingStudies = false));
  }

  private changed() {
    this.loadStudies();
    saveAlerts(this.alerts);
    saveAlertLog(this.log);
    this.handlers.onChange(this.alerts, this.log);
  }

  private watchLocally() {
    if (this.mode !== 'local') {
      return;
    }
    clearTimeout(this.expiryTimer);
    const next = nextExpiry(this.alerts);
    if (next !== Infinity) {
      const wait = Math.min(Math.max(0, next - Date.now()), 2 ** 31 - 1);
      this.expiryTimer = setTimeout(() => this.set(expire(this.alerts, Date.now())), wait);
    }
    this.loadStudies();
    if (this.studyAlerts && (this.studies || this.alerts.some(onBars))) {
      this.studies ??= new this.studyAlerts.StudyAlerts(this.feed, {
        onFire: (alert, price, now, value) => this.fireLocally(alert, price, now, value),
        clockFor: this.clockFor,
      });
      this.studies.setAlerts(this.alerts);
    }
    const watching = this.alerts.some((a) => a.active && onBars(a));
    if (watching && !this.valuesTimer) {
      this.valuesTimer = setInterval(() => this.handlers.onValues(), 5000);
    }
    if (!watching && this.valuesTimer) {
      clearInterval(this.valuesTimer);
      this.valuesTimer = undefined;
    }
    const symbols = [...new Set(this.alerts.filter((a) => a.active && !onBars(a)).map((a) => a.symbol))].sort();
    if (symbols.join() === this.feedKey) {
      return;
    }
    this.feedKey = symbols.join();
    this.unsubscribe();
    for (const s of symbols) {
      this.engine.forget(s);
    }
    this.unsubscribe = this.feed.subscribeTickers(symbols, (t) =>
      this.engine.check(this.alerts, t.symbol, t.price, Date.now(), this.clockFor),
    );
  }

  levelOf(alert: Alert, now = Date.now()) {
    if (alert.study) {
      return this.mode === 'server' ? (this.values[alert.id] ?? NaN) : (this.studies?.value(alert) ?? NaN);
    }
    return this.termLevel(alert.symbol, alert, now);
  }

  termLevel(symbol: string, term: AlertTerm, now = Date.now()) {
    return alertLevel(term, now, (term.line && this.clocks.clockFor(symbol, term.line, now)) ?? CONTINUOUS);
  }

  // While the server is expected back, the tab asks it first: if it answers, it evaluates from then on and fires
  // this alert itself, so the two never both fire.
  private fireLocally(alert: Alert, price: number, now: number, level: number) {
    if (this.retryTimer === undefined && !this.connecting) {
      return this.fireNow(alert, price, now, level);
    }
    if (this.held.has(alert.id)) {
      return;
    }
    this.held.add(alert.id);
    void this.connect().then(() => {
      this.held.delete(alert.id);
      const current = this.alerts.find((a) => a.id === alert.id && a.active);
      if (this.mode === 'local' && current && current.fired === alert.fired) {
        this.fireNow(current, price, now, level);
      }
    });
  }

  private fireNow(alert: Alert, price: number, now: number, level: number) {
    const fired = fireAlert(alert, price, now, tickerOf(alert.symbol), format, level);
    this.log = [fired.event, ...this.log].slice(0, ALERT_LOG_LIMIT);
    this.set(this.alerts.map((a) => (a.id === alert.id ? fired.alert : a)));
    this.handlers.onFire(fired.event);
  }
}
