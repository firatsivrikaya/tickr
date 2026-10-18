import { join } from 'node:path';
import {
  ALERT_LOG_LIMIT,
  AlertEngine,
  TradingClocks,
  fireAlert,
  type Alert,
  type AlertEvent,
  type SessionLoader,
} from '../shared/alerts.ts';
import { formatPrice, pricePrecision } from '../src/chart/format.ts';
import { parseSymbol, tickerOf, type Market } from '../src/data/symbols.ts';
import { JsonFile } from './jsonFile.ts';
import type { PriceListener, PriceSource } from './prices.ts';

export type AlertBroadcast = (event: 'alerts' | 'fired' | 'log', data: unknown) => void;

export interface AlertServiceOptions {
  dataDir: string;
  sources: Partial<Record<Market, (onPrice: PriceListener) => PriceSource>>;
  notify?: () => Promise<unknown>;
  sessions?: SessionLoader;
}

export type { SessionLoader };

export class AlertService {
  private alerts: Alert[];
  private log: AlertEvent[];
  private readonly alertsFile: JsonFile<Alert[]>;
  private readonly logFile: JsonFile<AlertEvent[]>;
  private readonly engine: AlertEngine;
  private readonly sources: Partial<Record<Market, PriceSource>> = {};
  private readonly listeners = new Set<AlertBroadcast>();
  private readonly notify?: () => Promise<unknown>;
  private watched = new Set<string>();
  private readonly onPrice: PriceListener;
  private clocks: TradingClocks;

  constructor(options: AlertServiceOptions) {
    this.alertsFile = new JsonFile(join(options.dataDir, 'alerts.json'));
    this.logFile = new JsonFile(join(options.dataDir, 'alert-log.json'));
    this.alerts = this.alertsFile.read([]);
    this.log = this.logFile.read([]);
    this.notify = options.notify;
    this.engine = new AlertEngine((alert, price, now, level) => this.fire(alert, price, now, level));
    this.clocks = new TradingClocks(options.sessions ?? (() => null));
    this.onPrice = (symbol, price) => this.engine.check(this.alerts, symbol, price, Date.now(), (a) => this.clocks.clockFor(a));
    for (const [market, create] of Object.entries(options.sources) as [Market, (onPrice: PriceListener) => PriceSource][]) {
      this.sources[market] = create(this.onPrice);
    }
    this.resubscribe();
  }

  setSource(market: Market, create: ((onPrice: PriceListener) => PriceSource) | null) {
    this.sources[market]?.close();
    if (create) this.sources[market] = create(this.onPrice);
    else delete this.sources[market];
    this.resubscribe();
  }

  setSessions(load: SessionLoader) {
    this.clocks = new TradingClocks(load);
  }

  snapshot() {
    return { alerts: this.alerts, log: this.log };
  }

  latest() {
    return this.log[0] ?? null;
  }

  replace(next: Alert[]) {
    this.alerts = next;
    void this.alertsFile.write(this.alerts);
    this.resubscribe();
    this.broadcast('alerts', this.alerts);
    return this.alerts;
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
    return Promise.all([this.alertsFile.write(this.alerts), this.logFile.write(this.log)]);
  }

  close() {
    for (const source of Object.values(this.sources)) source.close();
  }

  private fire(alert: Alert, price: number, now: number, level: number) {
    const fired = fireAlert(alert, price, now, tickerOf(alert.symbol), (p) => formatPrice(p, pricePrecision(p)), level);
    this.alerts = this.alerts.map((a) => (a.id === alert.id ? fired.alert : a));
    this.log = [fired.event, ...this.log].slice(0, ALERT_LOG_LIMIT);
    void this.alertsFile.write(this.alerts);
    void this.logFile.write(this.log);
    this.broadcast('fired', fired.event);
    this.broadcast('alerts', this.alerts);
    this.resubscribe();
    void this.notify?.();
  }

  private broadcast(event: 'alerts' | 'fired' | 'log', data: unknown) {
    for (const listener of this.listeners) listener(event, data);
  }

  private resubscribe() {
    const active = new Set(this.alerts.filter((a) => a.active).map((a) => a.symbol));
    for (const symbol of this.watched) if (!active.has(symbol)) this.engine.forget(symbol);
    this.watched = active;
    const byMarket: Partial<Record<Market, string[]>> = {};
    for (const symbol of active) (byMarket[parseSymbol(symbol).market] ??= []).push(symbol);
    for (const [market, source] of Object.entries(this.sources) as [Market, PriceSource][]) {
      source.setSymbols(byMarket[market] ?? []);
    }
  }
}
