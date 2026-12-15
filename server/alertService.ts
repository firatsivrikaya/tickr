import type { AlertCheck } from '../shared/health.ts';
import { join } from 'node:path';
import {
  ALERT_LOG_LIMIT,
  AlertEngine,
  TradingClocks,
  expire,
  fireAlert,
  isAlert,
  nextExpiry,
  onBars,
  studiesOf,
  type Alert,
  type AlertChange,
  type AlertEvent,
  type ClockFor,
  type SessionLoader,
} from '../shared/alerts.ts';
import { formatPrice, pricePrecision } from '../src/chart/format.ts';
import { parseSymbol, tickerOf, type Market } from '../src/data/symbols.ts';
import { evaluate, spreadOf, type Spread } from '../src/data/spreadFormula.ts';
import { indicatorById } from '../src/indicators/registry.ts';
import { StudyAlerts, type BarFeed, type StudyAlertsOptions } from '../src/studyAlerts.ts';
import { JsonFile } from './jsonFile.ts';
import type { PriceListener, PriceSource } from './prices.ts';
import { ScriptStore } from './scripts.ts';

export type AlertBroadcast = (event: 'alerts' | 'fired' | 'log' | 'values', data: unknown) => void;

const NO_BARS: BarFeed = { fetchCandles: () => Promise.resolve([]), subscribeCandles: () => () => {} };
const VALUES_MS = 5000;
const PRICES_MS = 30_000;
// A tab that evaluated alerts while the server was down retries every 5 s and then hands over what it fired. Firings
// in the first seconds after a start wait for that, so an alert the tab already fired doesn't fire twice.
const HANDOVER_MS = 10_000;

export interface AlertServiceOptions {
  dataDir: string;
  sources: Partial<Record<Market, (onPrice: PriceListener) => PriceSource>>;
  notify?: (event: AlertEvent) => Promise<unknown>;
  sessions?: SessionLoader;
  bars?: BarFeed;
  filings?: StudyAlertsOptions['filings'];
  handoverMs?: number;
}

export type { SessionLoader };

// A saved file can hold anything, and whatever it holds must not stop the server starting.
const table = (saved: unknown) => (saved && typeof saved === 'object' && !Array.isArray(saved) ? (saved as Record<string, number>) : {});

export class AlertService {
  private alerts: Alert[];
  private log: AlertEvent[];
  private readonly alertsFile: JsonFile<Alert[]>;
  private readonly logFile: JsonFile<AlertEvent[]>;
  private readonly pricesFile: JsonFile<Record<string, number>>;
  private readonly seenFile: JsonFile<Record<string, number>>;
  private readonly seen: Map<string, number>;
  private pricesTimer: ReturnType<typeof setInterval>;
  private readonly engine: AlertEngine;
  private readonly sources: Partial<Record<Market, PriceSource>> = {};
  private readonly listeners = new Set<AlertBroadcast>();
  private readonly notify?: (event: AlertEvent) => Promise<unknown>;
  private watched = new Set<string>();
  private spreads: { id: string; spread: Spread }[] = [];
  private readonly legPrices = new Map<string, number>();
  private readonly priced = new Map<string, number>();
  private readonly onPrice: PriceListener;
  private clocks: TradingClocks;
  private readonly clockFor: ClockFor = (symbol, line) => this.clocks.clockFor(symbol, line);
  private readonly studies: StudyAlerts;
  private readonly scripts: ScriptStore;
  private valuesTimer: ReturnType<typeof setInterval> | undefined;
  private readonly held = new Map<string, { alert: Alert; price: number; now: number; level: number }>();
  private handover: ReturnType<typeof setTimeout> | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;

  constructor(options: AlertServiceOptions) {
    const handoverMs = options.handoverMs ?? HANDOVER_MS;
    this.handover = handoverMs > 0 ? setTimeout(() => this.release(), handoverMs) : undefined;
    this.alertsFile = new JsonFile(join(options.dataDir, 'alerts.json'));
    this.logFile = new JsonFile(join(options.dataDir, 'alert-log.json'));
    this.alerts = this.loadAlerts();
    const log: unknown = this.logFile.read([]);
    this.log = Array.isArray(log) ? (log as AlertEvent[]) : [];
    this.notify = options.notify;
    this.pricesFile = new JsonFile(join(options.dataDir, 'alert-prices.json'));
    this.engine = new AlertEngine((alert, price, now, level) => this.fire(alert, price, now, level), table(this.pricesFile.read({})));
    this.pricesTimer = setInterval(() => this.savePrices(), PRICES_MS);
    this.pricesTimer.unref();
    this.clocks = new TradingClocks(options.sessions ?? (() => null));
    this.scripts = new ScriptStore(options.dataDir);
    this.seenFile = new JsonFile(join(options.dataDir, 'study-alert-seen.json'));
    this.seen = new Map(Object.entries(table(this.seenFile.read({}))));
    this.studies = new StudyAlerts(options.bars ?? NO_BARS, {
      seen: this.seen,
      filings: options.filings,
      clockFor: this.clockFor,
      onFire: (alert, price, now, value) => this.fire(alert, price, now, value),
      resolve: (study) => (study.script ? this.scripts.def(study.script, study.id) : indicatorById(study.id)),
    });
    this.onPrice = (symbol, price) => {
      const now = Date.now();
      this.priced.set(symbol, now);
      this.engine.check(this.alerts, symbol, price, now, this.clockFor);
      if (!this.spreads.length) {
        return;
      }
      this.legPrices.set(symbol, price);
      for (const { id, spread } of this.spreads) {
        if (!spread.legs.includes(symbol)) {
          continue;
        }
        const value = evaluate(spread.root, spread.legs.map((leg) => this.legPrices.get(leg) ?? NaN));
        if (Number.isFinite(value)) {
          this.priced.set(id, now);
          this.engine.check(this.alerts, id, value, now, this.clockFor);
        }
      }
    };
    for (const [market, create] of Object.entries(options.sources) as [Market, (onPrice: PriceListener) => PriceSource][]) {
      this.sources[market] = create(this.onPrice);
    }
    this.resubscribe();
  }

  setSource(market: Market, create: ((onPrice: PriceListener) => PriceSource) | null) {
    this.sources[market]?.close();
    if (create) {
      this.sources[market] = create(this.onPrice);
    } else {
      delete this.sources[market];
    }
    this.resubscribe();
  }

  setSessions(load: SessionLoader) {
    this.clocks = new TradingClocks(load);
  }

  setBars(bars: BarFeed) {
    this.studies.setFeed(bars, this.alerts);
  }

  checks(): AlertCheck[] {
    return this.alerts
      .filter((a) => a.active)
      .map((a) => ({
        id: a.id,
        kind: onBars(a) ? 'indicator' : 'price',
        subject: a.symbol,
        checked: onBars(a) ? this.studies.checked(a) : (this.priced.get(a.symbol) ?? null),
      }));
  }

  snapshot() {
    return { alerts: this.alerts, log: this.log, values: this.studies.values(this.alerts) };
  }

  change({ set, remove }: AlertChange) {
    const edited = new Map(set.map((a) => [a.id, a]));
    const gone = new Set(remove);
    const kept = this.alerts.filter((a) => !gone.has(a.id)).map((a) => edited.get(a.id) ?? a);
    const known = new Set(this.alerts.map((a) => a.id));
    return this.replace([...kept, ...set.filter((a) => !known.has(a.id))]);
  }

  replace(next: Alert[]) {
    this.alerts = next;
    void this.alertsFile.write(this.alerts);
    this.scripts.keepOnly(this.scriptHashes());
    this.resubscribe();
    this.broadcast('alerts', this.alerts);
    return this.alerts;
  }

  missingScripts() {
    return [...this.scriptHashes()].filter((h) => !this.scripts.has(h));
  }

  addScript(hash: string, source: unknown) {
    this.scripts.add(hash, source);
    this.resubscribe();
  }

  private scriptHashes() {
    return new Set(this.alerts.flatMap(studiesOf).flatMap((s) => s.script ?? []));
  }

  record(event: AlertEvent) {
    this.log = [event, ...this.log].slice(0, ALERT_LOG_LIMIT);
    void this.logFile.write(this.log);
    this.broadcast('fired', event);
    void this.notify?.(event);
  }

    clearLog() {
    this.log = [];
    void this.logFile.write(this.log);
    this.broadcast('log', this.log);
  }

  subscribe(listener: AlertBroadcast) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  flush() {
    return Promise.all([this.alertsFile.write(this.alerts), this.logFile.write(this.log), this.scripts.flush()]);
  }

  private savePrices() {
    void this.pricesFile.write(this.engine.seen);
    void this.seenFile.write(Object.fromEntries(this.seen));
  }

  close() {
    clearInterval(this.pricesTimer);
    this.savePrices();
    for (const source of Object.values(this.sources)) {
      source.close();
    }
    this.studies.close();
    clearInterval(this.valuesTimer);
    clearTimeout(this.handover);
    clearTimeout(this.expiry);
  }

  private release() {
    this.handover = undefined;
    for (const { alert, price, now, level } of this.held.values()) {
      const current = this.alerts.find((a) => a.id === alert.id);
      if (current?.fired === alert.fired) {
        this.fire(alert, price, now, level);
      }
    }
    this.held.clear();
  }

  private loadAlerts() {
    const saved: unknown = this.alertsFile.read([]);
    const rows: unknown[] = Array.isArray(saved) ? saved : [];
    const alerts = rows.filter((a): a is Alert => isAlert(a));
    if (alerts.length !== rows.length || !Array.isArray(saved)) {
      console.error(`[alerts] alerts.json holds ${rows.length - alerts.length} invalid alerts; ${this.alertsFile.keepCopy('invalid')}`);
    }
    return alerts;
  }

  private fire(stale: Alert, price: number, now: number, level: number) {
    const alert = this.alerts.find((a) => a.id === stale.id && a.active);
    if (!alert) {
      return;
    }
    if (this.handover !== undefined) {
      if (!this.held.has(alert.id)) {
        this.held.set(alert.id, { alert, price, now, level });
      }
      return;
    }
    const fired = fireAlert(alert, price, now, tickerOf(alert.symbol), (p) => formatPrice(p, pricePrecision(p)), level);
    this.alerts = this.alerts.map((a) => (a.id === alert.id ? fired.alert : a));
    this.log = [fired.event, ...this.log].slice(0, ALERT_LOG_LIMIT);
    void this.alertsFile.write(this.alerts);
    void this.logFile.write(this.log);
    this.broadcast('fired', fired.event);
    this.broadcast('alerts', this.alerts);
    this.resubscribe();
    void this.notify?.(fired.event);
  }

  private watchValues() {
    const watching = this.alerts.some((a) => a.active && onBars(a));
    if (watching && !this.valuesTimer) {
      this.valuesTimer = setInterval(() => this.broadcast('values', this.studies.values(this.alerts)), VALUES_MS);
    } else if (!watching && this.valuesTimer) {
      clearInterval(this.valuesTimer);
      this.valuesTimer = undefined;
    }
  }

  private broadcast(event: 'alerts' | 'fired' | 'log' | 'values', data: unknown) {
    for (const listener of this.listeners) {
      listener(event, data);
    }
  }

  // setTimeout takes at most about 24.8 days, so a later expiry is waited for in steps.
  private watchExpiry() {
    clearTimeout(this.expiry);
    const next = nextExpiry(this.alerts);
    if (next === Infinity) {
      return;
    }
    this.expiry = setTimeout(() => {
      const alerts = expire(this.alerts, Date.now());
      if (alerts !== this.alerts) {
        this.replace(alerts);
      } else {
        this.watchExpiry();
      }
    }, Math.min(Math.max(0, next - Date.now()), 2 ** 31 - 1));
  }

  private resubscribe() {
    this.watchExpiry();
    this.studies.setAlerts(this.alerts);
    this.watchValues();
    const active = new Set(this.alerts.filter((a) => a.active && !onBars(a)).map((a) => a.symbol));
    for (const symbol of this.watched) {
      if (!active.has(symbol)) {
        this.engine.forget(symbol);
      }
    }
    this.watched = active;
    this.spreads = [...active].flatMap((id) => {
      const spread = spreadOf(id);
      return spread ? [{ id, spread }] : [];
    });
    const legs = new Set(this.spreads.flatMap((s) => s.spread.legs));
    for (const leg of this.legPrices.keys()) {
      if (!legs.has(leg)) {
        this.legPrices.delete(leg);
      }
    }
    const byMarket: Partial<Record<Market, string[]>> = {};
    for (const symbol of new Set([...active, ...legs])) {
      (byMarket[parseSymbol(symbol).market] ??= []).push(symbol);
    }
    for (const [market, source] of Object.entries(this.sources) as [Market, PriceSource][]) {
      source.setSymbols(byMarket[market] ?? []);
    }
  }
}
