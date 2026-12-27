import { Chart, type AlertBell, type AlertLine, type ChartContextInfo, type ChartType, type ExtendedPhase } from './chart/Chart';
import type { Drawing, Tool } from './chart/drawings';
import { formatCrosshairTime } from './chart/format';
import { LOCAL_ZONE, monthIndex, UTC_ZONE, zoneById, type TimeZone, type ZonePreference } from './chart/timeZone';
import type { LegendAction } from './chart/legend';
import { chartKey, PAGE_SIZE, rescaled, servedInterval, type ChartData, type ChartRequest } from './data/chartData';
import { indexEtf, indexInfo, indexNote, marketDay, marketZone } from './data/indices';
import type { StocksFeed } from './data/stocks';
import { parseSymbol } from './data/symbols';
import { intervalLabel, intervalMs, intervalUnit, isTicks, NEW_YORK_CALENDAR, periodStart, UTC_CALENDAR } from './data/intervals';
import { isIntraday } from './data/regularHours';
import { extendedQuote, marketState, type ExtendedQuote } from './data/marketHours';
import {
  FeedError,
  feedErrorKind,
  type Candle,
  type ConnectionState,
  type AppFeed,
  type DerivativeKind,
  type DerivativePoint,
  type FundamentalPoint,
  type Interval,
  type Liquidation,
  type TradingSession,
} from './data/types';
import { addLiquidation, bucketLiquidations, type Liquidations } from './chart/liquidations';
import { indicatorById, type ComputeContext, type IndicatorInstance } from './indicators/registry';
import { keepSourced } from './indicators/sources';
import { supportsTimeframe } from './indicators/timeframe';
import { loadDrawings, type PaneSettings } from './store';
import { canvasBlob, copyImage, download, fileStem, toCsv } from './export';
import { escapeHtml } from './ui/html';
import { KEYS } from './keys';
import { read, write } from './storage';
import { setHtml, setText } from './ui/dom';
import { lazy } from './ui/lazy';
import { summary } from './ui/strategySummary';
import { dateText } from '../shared/localeText';

const PHASES: Record<ExtendedQuote['label'], ExtendedPhase> = { 'Pre-market': 'pre', 'After hours': 'post', Overnight: 'overnight' };

const HIGHER_BARS = 500;
const RETRY_MIN_MS = 2000;
const DERIVATIVES_REFRESH_MS = 60_000;
const WAIT_NOTICE_MS = 3000;
const MAX_LIQUIDATIONS = 50_000;
const SLOW_NOTICE_MS = 15_000;
const RETRY_MAX_MS = 60_000;
const GAP_RETRY_MS = 15_000;
const DAY_MS = 86_400_000;
const GO_TO_BARS = 50_000;
const KEEP_PLACE_BARS = 20_000;
const COMPARE_COLORS = ['#f0883e', '#a78bfa', '#2fa4a9', '#e05fa0', '#f0b429', '#5b8def', '#33c48d'];

export type PaneStatus = ConnectionState | 'unavailable';

interface ErrorAction {
  label: string;
  run: () => void;
}

export interface PaneHost {
  feed: AppFeed;
  data: ChartData;
  stocks: StocksFeed;
  persist(): void;
  activate(pane: Pane): void;
  onStatus(pane: Pane): void;
  onTitle(pane: Pane, candle: Candle): void;
  onLoaded(pane: Pane): void;
  onShown(pane: Pane): void;
  onContextMenu(pane: Pane, info: ChartContextInfo): void;
  onIndicatorAction(pane: Pane, uid: string, action: LegendAction, x: number, y: number): void;
  onToolChange(pane: Pane, tool: Tool): void;
  onHistoryChange(pane: Pane): void;
  onDrawingsChange(pane: Pane, drawings: Drawing[]): void;
  onDrawingAdded(pane: Pane, drawing: Drawing): void;
  onObjectsChange(pane: Pane): void;
  onSelectionChange(pane: Pane, drawingIds: string[]): void;
  onPricePlus(pane: Pane, price: number, x: number, y: number): void;
  onAlertMove(id: string, price: number): void;
  onTradeMove(id: string, price: number): void;
  onAlertBell(drawingId: string): void;
  onAlertOpen(id: string): void;
  onAlertDelete(id: string): void;
  onDrawingEdit(pane: Pane, id: string): void;
  onCrosshair(pane: Pane, time: number | null): void;
  onViewChange(pane: Pane, from: number, to: number): void;
  onReplayChange(pane: Pane): void;
  onSessions(pane: Pane): void;
  alertLines(symbol: string): AlertLine[];
  alertBells(symbol: string): Map<string, AlertBell>;
  connectStocks(): void;
  searchSymbol(query: string): void;
  closePane(pane: Pane): void;
  maximizePane(pane: Pane): void;
  onStrategy(pane: Pane, open: boolean): void;
  toast(title: string, body: string): void;
}

export class Pane {
  readonly root: HTMLElement;
  readonly chart: Chart;
  private readonly loadFailed = () => this.host.toast('Couldn’t load part of tickr', 'Check your connection and reload the chart.');
  private readonly series = lazy(
    async () => new (await import('./scriptSeries')).ScriptSeries(this.host.feed, this.chart),
    this.loadFailed,
  );
  private readonly replay = lazy(async () => {
    const [{ Replay }, { ReplayTrading }] = await Promise.all([import('./ui/replay'), import('./ui/replayTrading')]);
    const bar = this.root.querySelector<HTMLElement>('.replay-bar')!;
    const host = {
      snapshot: () => this.chart.candlesSnapshot(),
      restart: (candles: Candle[]) => {
        this.chart.setData(candles, this.context());
        this.renderStrategy(true);
      },
      push: (candle: Candle) => {
        this.chart.update(candle);
        this.renderStrategy();
      },
      pick: (onPick: ((index: number) => void) | null) => this.chart.pickBar(onPick),
      exit: () => {
        this.host.onReplayChange(this);
        void this.load();
      },
      describe: (time: number) => this.describeTime(time),
    };
    return new Replay(bar, host, new ReplayTrading(bar, this.chart, this.host.toast));
  }, this.loadFailed);
  status: PaneStatus = 'connecting';
  sessions: TradingSession[] | null = null;
  private showEvents = false;
  private eventsSymbol = '';
  private sourceSymbol = '';
  canUndo = false;
  canRedo = false;
  private readonly errorEl: HTMLElement;
  private readonly waitingEl: HTMLElement;
  private readonly strategyEl: HTMLElement;
  private strategyKey = '';
  private strategyUid = '';
  private waitTimers: ReturnType<typeof setTimeout>[] = [];
  private loadToken = 0;
  private loading = new AbortController();
  private zonePreference: ZonePreference = 'exchange';
  private zone: TimeZone = UTC_ZONE;
  private unsubscribeLive = () => {};
  private unwatchExtended = () => {};
  private stopFootprint = () => {};
  private showLiquidations = false;
  private liquidationsSymbol = '';
  private liquidationList: Liquidation[] = [];
  private liquidationBars: Liquidations | null = null;
  private stopLiquidations = () => {};
  private stopFunding = () => {};
  private showOrderBook = false;
  private orderBookKey = '';
  private stopOrderBook = () => {};
  private fundingSymbol = '';
  private shown: ChartRequest | null = null;
  private unsubscribeComparisons: (() => void)[] = [];
  private historyBusy = false;
  private historyDone = false;
  private historyLoad: Promise<void> | null = null;
  private backfilling = false;
  private waiting: Candle | null = null;
  // The interval picked before a symbol that doesn't have it, such as the daily-only VIX, put another in its place.
  private picked: Interval | null = null;
  private pricedDay = 0;
  // The time to come back to once an interval picked while scrolled back has loaded.
  private place: number | null = null;
  private barMs = 1000;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryDelay = RETRY_MIN_MS;
  private derivatives = new Map<DerivativeKind, DerivativePoint[]>();
  private derivativesLoading = new Set<DerivativeKind>();
  private fundamentals: FundamentalPoint[] | null = null;
  private fundamentalsLoading = false;
  private higher = new Map<Interval, Candle[]>();
  private higherLoading = new Set<Interval>();
  private derivativeTimer: ReturnType<typeof setInterval> | undefined;

  constructor(
    parent: HTMLElement,
    readonly settings: PaneSettings,
    private readonly host: PaneHost,
  ) {
    const template = document.querySelector<HTMLTemplateElement>('#pane-template')!;
    this.root = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
    parent.appendChild(this.root);
    this.errorEl = this.root.querySelector('.error')!;
    this.waitingEl = this.root.querySelector('.waiting')!;
    this.strategyEl = this.root.querySelector('.strategy-strip')!;
    this.strategyEl.querySelector('[data-act=report]')!.addEventListener('click', () => host.onStrategy(this, true));
    const fold = this.strategyEl.querySelector('.ss-fold')!;
    const setFolded = (folded: boolean) => {
      this.strategyEl.classList.toggle('folded', folded);
      fold.setAttribute('aria-expanded', String(!folded));
    };
    setFolded(read<boolean>(KEYS.strategyFolded) === true);
    fold.addEventListener('click', () => {
      const folded = !this.strategyEl.classList.contains('folded');
      setFolded(folded);
      write(KEYS.strategyFolded, folded);
    });
    const pick = this.strategyEl.querySelector<HTMLSelectElement>('.ss-pick')!;
    pick.addEventListener('change', () => {
      this.strategyUid = pick.value;
      this.renderStrategy(true);
    });
    this.root.addEventListener('pointerdown', () => host.activate(this), true);
    this.root.querySelector('.pane-max')!.addEventListener('click', () => host.maximizePane(this));
    this.root.querySelector('.pane-close')!.addEventListener('click', () => host.closePane(this));
    this.chart = new Chart(this.root.querySelector<HTMLElement>('.chart')!, {
      onNeedHistory: () => void this.loadHistory(),
      onDrawingsChange: (d) => host.onDrawingsChange(this, d),
      onDrawingAdded: (d) => host.onDrawingAdded(this, d),
      onPaneSizes: (sizes) =>
        this.setIndicators(this.settings.indicators.map((i) => (i.uid in sizes ? { ...i, size: sizes[i.uid] } : i))),
      onSelectionChange: (ids) => host.onSelectionChange(this, ids),
      onViewChange: (from, to) => host.onViewChange(this, from, to),
      onToolChange: (t) => host.onToolChange(this, t),
      onContextMenu: (info) => host.onContextMenu(this, info),
      onIndicatorAction: (uid, action, x, y) => host.onIndicatorAction(this, uid, action, x, y),
      onScaleModeChange: (mode) => {
        this.settings.scaleMode = mode;
        host.persist();
      },
      onScaleFlip: (flipped) => {
        this.settings.scaleFlipped = flipped;
        host.persist();
      },
      onPricePlus: (price, x, y) => host.onPricePlus(this, price, x, y),
      onAlertMove: (id, price) => host.onAlertMove(id, price),
      onTradeMove: (id, price) => (this.replaying ? this.replay.current?.trading.move(id, price) : host.onTradeMove(id, price)),
      onAlertBell: (drawingId) => host.onAlertBell(drawingId),
      onAlertOpen: (id) => host.onAlertOpen(id),
      onAlertDelete: (id) => host.onAlertDelete(id),
      onDrawingEdit: (id) => host.onDrawingEdit(this, id),
      onHistoryChange: (canUndo, canRedo) => {
        [this.canUndo, this.canRedo] = [canUndo, canRedo];
        host.onHistoryChange(this);
      },
      onCrosshair: (time) => host.onCrosshair(this, time),
      onExtendedHoursToggle: () => this.setExtendedHours(!this.settings.showExtendedHours),
      onStudiesReady: () => {
        this.renderStrategy(true);
        this.watchSeries();
      },
      onLegendCollapse: (collapsed) => {
        this.settings.legendCollapsed = collapsed;
        host.persist();
      },
    });
    this.chart.setRenkoBox(settings.renkoBox);
    this.chart.setChartType(settings.chartType);
    this.chart.setScaleMode(settings.scaleMode);
    this.chart.setScaleFlipped(settings.scaleFlipped);
    this.chart.setLegendCollapsed(settings.legendCollapsed);
    this.chart.setIndicators(settings.indicators);
  }

  get symbol() {
    return this.settings.symbol;
  }

  setLiquidationsShown(on: boolean) {
    this.showLiquidations = on;
    this.watchLiquidations();
  }

  private watchLiquidations() {
    const { symbol, interval } = this.settings;
    const shown = this.showLiquidations && !isTicks(interval);
    if (!shown || symbol !== this.liquidationsSymbol) {
      this.stopLiquidations();
      this.stopLiquidations = () => {};
      this.liquidationsSymbol = '';
      this.liquidationList = [];
      this.liquidationBars = null;
      this.chart.setLiquidations(null);
    }
    if (!shown) {
      return;
    }
    if (!this.liquidationsSymbol) {
      this.liquidationsSymbol = symbol;
      const stop = this.host.feed.liquidations(symbol, (l) => this.onLiquidation(l));
      if (!stop) {
        return;
      }
      this.stopLiquidations = stop;
    }
    this.liquidationBars = bucketLiquidations(this.liquidationList, interval);
    this.chart.setLiquidations(this.liquidationBars);
  }

  setOrderBookShown(on: boolean) {
    this.showOrderBook = on;
    this.watchOrderBook();
  }

  private watchOrderBook() {
    const { symbol, interval } = this.settings;
    const key = this.showOrderBook && !isTicks(interval) ? `${symbol}|${interval}` : '';
    if (key === this.orderBookKey) {
      return;
    }
    this.orderBookKey = key;
    this.stopOrderBook();
    this.stopOrderBook = () => {};
    this.chart.setBookHeat(null);
    if (!key) {
      return;
    }
    void import('./chart/bookHeat').then(({ addBookSample, newBookHeat }) => {
      if (key !== this.orderBookKey) {
        return;
      }
      const heat = newBookHeat();
      const stop = this.host.feed.orderBook(symbol, (book) => {
        addBookSample(heat, book, interval);
        this.chart.setBookHeat(heat);
      });
      this.stopOrderBook = stop ?? (() => {});
    }, () => (this.orderBookKey = ''));
  }

  private watchFunding() {
    const { symbol } = this.settings;
    if (symbol === this.fundingSymbol) {
      return;
    }
    this.stopFunding();
    this.fundingSymbol = symbol;
    this.chart.setFunding(null);
    this.stopFunding = this.host.feed.funding(symbol, (f) => this.chart.setFunding(f)) ?? (() => {});
  }

  private onLiquidation(l: Liquidation) {
    if (this.liquidationList.length >= MAX_LIQUIDATIONS) {
      this.liquidationList.splice(0, MAX_LIQUIDATIONS / 2);
    }
    this.liquidationList.push(l);
    if (this.liquidationBars) {
      addLiquidation(this.liquidationBars, l, this.settings.interval);
      this.chart.setLiquidations(this.liquidationBars);
    }
  }

  setEventsShown(on: boolean) {
    this.showEvents = on;
    this.eventsSymbol = '';
    if (on) {
      void this.loadEvents();
    } else {
      this.chart.setEvents([]);
    }
  }

  private async loadSourceChange() {
    const { symbol } = this.settings;
    if (symbol === this.sourceSymbol) {
      return;
    }
    this.sourceSymbol = symbol;
    this.chart.setSourceChange(null);
    const change = await Promise.resolve(this.host.feed.sourceChange?.(symbol)).catch(() => null);
    if (symbol === this.settings.symbol) {
      this.chart.setSourceChange(change ?? null);
    }
  }

  private async loadEvents() {
    const { symbol } = this.settings;
    if (!this.showEvents || symbol === this.eventsSymbol) {
      return;
    }
    this.eventsSymbol = symbol;
    this.chart.setEvents([]);
    const events = await this.host.feed.fetchEvents(symbol).catch(() => []);
    if (symbol === this.settings.symbol && this.showEvents) {
      this.chart.setEvents(events);
    }
  }

  setCountdown(on: boolean) {
    this.chart.setBarClose(on ? (time) => this.barClose(time) : null);
  }

  barClose(time: number): number | null {
    const { interval, showExtendedHours } = this.settings;
    if (this.replaying || isTicks(interval)) {
      return null;
    }
    const ms = intervalMs(interval);
    if (this.sessions) {
      const session = this.sessions.find((s) => s.postClose > time);
      if (!session || (showExtendedHours ? session.nightOpen : session.preOpen) > time + ms || ms > DAY_MS) {
        return null;
      }
      if (ms === DAY_MS) {
        return session.close;
      }
      return Math.min(time + ms, showExtendedHours ? session.postClose : session.close);
    }
    return ms >= 7 * DAY_MS ? periodStart(time + ms + 3 * DAY_MS, interval, this.context().calendar!) : time + ms;
  }

  context(): ComputeContext {
    return {
      intervalMs: isTicks(this.settings.interval) ? this.barMs : intervalMs(this.settings.interval),
      symbol: this.settings.symbol,
      sessionOf: marketDay(this.settings.symbol),
      calendar: marketZone(this.settings.symbol) === 'new-york' ? NEW_YORK_CALENDAR : UTC_CALENDAR,
      zone: marketZone(this.settings.symbol),
      regularHours: this.regularHours,
      derivatives: (kind) => this.derivatives.get(kind) ?? null,
      fundamentals: () => this.fundamentals,
      history: (interval) => this.higher.get(interval) ?? null,
    };
  }

  setSymbol(symbol: string) {
    this.place = null;
    if (symbol !== this.settings.symbol) {
      this.settings.renkoBox = null;
      this.chart.setRenkoBox(null);
      this.chart.cancelDraft();
    }
    this.settings.symbol = symbol;
    this.settings.interval = this.picked ?? this.settings.interval;
    this.picked = null;
    this.host.persist();
    void this.load();
  }

  setInterval(interval: Interval) {
    this.picked = null;
    if (this.shown) {
      this.place = this.replaying ? null : this.chart.heldTime;
    }
    this.settings.interval = interval;
    this.host.persist();
    void this.load();
  }

  setChartType(type: ChartType) {
    this.settings.chartType = type;
    this.host.persist();
    this.chart.setChartType(type);
    this.watchFootprint();
  }

  private watchFootprint() {
    this.stopFootprint();
    this.stopFootprint = () => {};
    const first = this.chart.firstCandle();
    if (this.settings.chartType !== 'footprint' || !first) {
      this.chart.setFootprint(null);
      return;
    }
    const { symbol, interval } = this.settings;
    const stop = !isTicks(interval) && this.host.feed.footprint(symbol, interval, first.time, (fp) => this.chart.setFootprint(fp));
    if (stop) {
      this.stopFootprint = stop;
    } else {
      this.chart.setFootprint(null, 'Footprints need a time interval and every trade, which only crypto pairs have here');
    }
  }

  setRenkoBox(box: number | null) {
    this.settings.renkoBox = box;
    this.host.persist();
    this.chart.setRenkoBox(box);
  }

  setIndicators(all: IndicatorInstance[]) {
    const list = keepSourced(all);
    this.settings.indicators = list;
    this.host.persist();
    this.chart.setIndicators(list);
    this.host.onObjectsChange(this);
    this.renderStrategy(true);
    void this.loadDerivatives(this.loadToken);
    void this.loadFundamentals(this.loadToken);
    void this.loadHigher(this.loadToken);
    this.watchSeries();
  }

  private watchSeries() {
    if (this.series.current || this.chart.wantedIntrabars().length) {
      const token = this.loadToken;
      void this.series.use((s) => token === this.loadToken && s.watch(this.request()));
    }
  }

  renderStrategy(force = false) {
    const all = this.chart.strategies();
    const strategy = this.pickStrategy(all);
    const names = all.map((s) => `${s.uid}:${s.name}`).join(',');
    const key = strategy ? `${names}|${strategy.uid}|${this.chart.lastCandle()?.time}` : '';
    if (!force && key === this.strategyKey) {
      return;
    }
    this.strategyKey = key;
    this.strategyEl.hidden = !strategy;
    if (!strategy) {
      return;
    }
    const name = this.strategyEl.querySelector<HTMLElement>('.ss-name')!;
    const pick = this.strategyEl.querySelector<HTMLElement>('.ss-pick')!;
    name.hidden = all.length > 1;
    pick.hidden = all.length < 2;
    setText(name, strategy.name);
    const option = (s: (typeof all)[number]) =>
      `<option value="${escapeHtml(s.uid)}"${s === strategy ? ' selected' : ''}>${escapeHtml(s.name)}</option>`;
    setHtml(pick, all.map(option).join(''));
    this.strategyEl.querySelector('.ss-figures')!.innerHTML = summary(strategy.report.metrics)
      .map((f) => `<span>${f.label} <b class="${f.tone}">${escapeHtml(f.value)}</b></span>`)
      .join('');
    this.host.onStrategy(this, false);
  }

  strategyReport() {
    return this.pickStrategy(this.chart.strategies()) ?? null;
  }

  private pickStrategy(all: ReturnType<Chart['strategies']>) {
    return all.find((s) => s.uid === this.strategyUid) ?? all[0];
  }

  describeTime(time: number) {
    return formatCrosshairTime(time, intervalMs(this.settings.interval), this.zone);
  }

  monthOf(time: number) {
    return monthIndex(Math.floor((time + this.zone.offset(time)) / DAY_MS));
  }

  private get stem() {
    return fileStem(parseSymbol(this.settings.symbol).ticker, this.settings.interval);
  }

  exportCsv() {
    const { header, rows } = this.chart.exportTable();
    download(`${this.stem}.csv`, new Blob([toCsv(header, rows)], { type: 'text/csv' }));
  }

  async snapshot(target: 'download' | 'clipboard') {
    const { ticker } = parseSymbol(this.settings.symbol);
    const caption = `tickr · ${ticker} · ${this.settings.interval} · ${new Date().toLocaleString()}`;
    const blob = await canvasBlob(this.chart.snapshot(caption));
    if (target === 'download') {
      download(`${this.stem}.png`, blob);
    } else {
      await copyImage(blob);
    }
  }

  get replaying() {
    return this.replay.current?.active ?? false;
  }

  stepReplay() {
    this.replay.current?.stepOnce();
  }

  toggleReplay() {
    if (this.replaying) {
      this.replay.current?.stop();
      return;
    }
    const token = this.loadToken;
    void this.replay.use((r) => {
      if (token === this.loadToken) {
        r.start();
        this.host.onReplayChange(this);
      }
    });
  }

  destroy() {
    if (this.shown && !this.replaying) {
      this.host.data.keep(this.shown, this.chart.candlesSnapshot());
    }
    this.loadToken++;
    this.loading.abort();
    clearTimeout(this.retryTimer);
    this.showWaiting(null);
    this.unsubscribeLive();
    this.unwatchExtended();
    this.stopFootprint();
    this.stopLiquidations();
    this.stopFunding();
    this.orderBookKey = '';
    this.stopOrderBook();
    this.series.current?.stop();
    this.unsubscribeComparisons.forEach((u) => u());
    clearInterval(this.derivativeTimer);
    this.replay.current?.reset();
    this.chart.destroy();
    this.root.remove();
  }

  retryNow() {
    if (this.retryTimer === undefined) {
      return;
    }
    this.retryDelay = RETRY_MIN_MS;
    void this.load(true);
  }

  request(symbol = this.settings.symbol, interval = this.settings.interval): ChartRequest {
    return { symbol, interval, ...this.prices };
  }

  prefetch(symbol: string, interval = this.settings.interval) {
    const req = this.request(symbol, interval);
    return this.shown && chartKey(this.shown) === chartKey(req) ? Promise.resolve(true) : this.host.data.prefetch(req);
  }

  async load(retrying = false) {
    if (this.shown && !this.replaying) {
      this.host.data.keep(this.shown, this.chart.candlesSnapshot());
    }
    this.shown = null;
    const token = ++this.loadToken;
    this.loading.abort();
    this.loading = new AbortController();
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    if (!retrying) {
      this.retryDelay = RETRY_MIN_MS;
    }
    const served = servedInterval(this.host.feed, this.settings.symbol, this.settings.interval);
    if (served && served !== this.settings.interval) {
      this.picked ??= this.settings.interval;
      this.settings.interval = served;
      this.host.persist();
    }
    const { symbol, interval } = this.settings;
    if (this.replaying) {
      this.replay.current?.reset();
      this.host.onReplayChange(this);
    }
    this.unsubscribeLive();
    this.unwatchExtended();
    this.stopFootprint();
    this.stopFootprint = () => {};
    this.chart.setFootprint(null);
    this.series.current?.stop();
    this.chart.setExtendedPrice(null);
    this.applyZone();
    this.historyBusy = false;
    this.historyDone = false;
    this.backfilling = false;
    this.waiting = null;
    this.showError(null);
    this.sessions = null;
    this.renderMarketNote();
    this.chart.setSessions(null);
    this.chart.setExtendedHours(null);
    this.setStatus('connecting');
    const { ticker, exchange, market } = parseSymbol(symbol);
    const label = intervalLabel(interval);
    const index = indexInfo(symbol);
    this.chart.setSymbolLabel(index?.alias ?? ticker);
    this.chart.setTitle(
      index
        ? `${index.alias} · ${indexNote(index)} · ${label}`
        : market === 'us'
          ? `${ticker} · ${exchange} · ${label}${this.dividends ? ' · Dividend-adjusted' : ''}`
          : `${ticker} · ${label}`,
    );
    this.derivatives = new Map();
    this.derivativesLoading = new Set();
    this.fundamentals = null;
    this.fundamentalsLoading = false;
    this.higher = new Map();
    this.higherLoading = new Set();
    clearInterval(this.derivativeTimer);
    this.derivativeTimer = undefined;
    this.chart.setInterval(interval);
    this.chart.setData([], this.context());
    this.chart.setDrawings(loadDrawings(symbol));
    this.host.onObjectsChange(this);
    this.chart.setAlertLines(this.host.alertLines(symbol));
    this.chart.setAlertBells(this.host.alertBells(symbol));
    this.host.onLoaded(this);
    this.showWaiting(null);
    this.waitTimers = [
      setTimeout(() => this.showWaiting('waiting'), WAIT_NOTICE_MS),
      setTimeout(() => this.showWaiting('slow'), SLOW_NOTICE_MS),
    ];

    const opening = this.host.data.open(this.request(), this.loading.signal);
    const early = await opening.early;
    if (token !== this.loadToken) {
      return;
    }
    if (early) {
      this.show(early, token);
    }
    try {
      const recent = await opening.latest;
      if (token !== this.loadToken) {
        return;
      }
      this.showWaiting(null);
      if (recent.length === 0) {
        throw new FeedError('not-found', 'No data returned for this symbol.');
      }
      if (!early) {
        this.show(recent, token);
      } else if (recent !== early) {
        this.catchUp(recent, token);
      }
      this.place = null;
      this.subscribeLive();
    } catch (err) {
      if (token !== this.loadToken) {
        return;
      }
      this.showWaiting(null);
      if (this.shown) {
        return this.subscribeLive();
      }
      const problem = market === 'us' || indexEtf(symbol) ? await this.host.stocks.problem() : null;
      if (token !== this.loadToken) {
        return;
      }
      this.onLoadError(err, ticker, problem);
    }
  }

  openChart(): [ChartRequest, Candle[]] | null {
    if (!this.shown || this.replaying) {
      return null;
    }
    return [this.shown, this.chart.candlesSnapshot()];
  }

  private show(candles: Candle[], token: number) {
    this.showWaiting(null);
    this.historyDone = false;
    this.barMs = Math.max(1000, (candles[candles.length - 1].time - candles[0].time) / candles.length);
    this.chart.setData(candles, this.context());
    this.shown = this.request();
    if (this.place !== null) {
      void this.keepPlace(this.place, token);
    }
    this.pricedDay = this.today();
    this.host.onTitle(this, candles[candles.length - 1]);
    this.host.onShown(this);
    this.renderStrategy(true);
    this.watchFootprint();
    this.watchLiquidations();
    this.watchFunding();
    this.watchOrderBook();
    this.watchSeries();
    void this.loadComparisons();
    void this.loadSessions(token);
    void this.loadEvents();
    void this.loadSourceChange();
    void this.loadDerivatives(token);
    void this.loadFundamentals(token);
    void this.loadHigher(token);
    clearInterval(this.derivativeTimer);
    this.derivativeTimer = setInterval(() => {
      const last = this.chart.lastCandle();
      if (last) {
        void this.loadDerivatives(token, last.time - intervalMs(this.settings.interval), Infinity);
      }
    }, DERIVATIVES_REFRESH_MS);
  }

  private async loadDerivatives(token: number, from?: number, to?: number) {
    const first = this.chart.firstCandle();
    const kinds = new Set(this.settings.indicators.flatMap((i) => indicatorById(i.id)?.derivative ?? []));
    if (!first || kinds.size === 0) {
      return;
    }
    const { symbol, interval } = this.settings;
    const now = Date.now();
    const loaded = await Promise.all(
      [...kinds].map(async (kind) => {
        const known = this.derivatives.has(kind);
        if (known ? from === undefined : this.derivativesLoading.has(kind)) {
          return null;
        }
        const start = known && from !== undefined ? from : first.time;
        const end = known ? (to ?? Infinity) : Infinity;
        const loading = this.derivativesLoading;
        if (!known) {
          loading.add(kind);
        }
        const points = await this.host.feed.fetchDerivatives(symbol, kind, interval, start, Math.min(end, now)).catch(() => null);
        loading.delete(kind);
        return points && { kind, start, end, points };
      }),
    );
    if (token !== this.loadToken) {
      return;
    }
    let changed = false;
    for (const r of loaded) {
      if (!r) {
        continue;
      }
      const held = this.derivatives.get(r.kind) ?? [];
      const before = held.filter((p) => p.time < r.start);
      const after = held.filter((p) => p.time > r.end);
      this.derivatives.set(r.kind, [...before, ...r.points, ...after]);
      changed = true;
    }
    if (changed) {
      this.chart.refreshFetched();
    }
  }

  private async loadFundamentals(token: number) {
    const wanted = this.settings.indicators.some((i) => indicatorById(i.id)?.fundamental);
    if (!wanted || this.fundamentals || this.fundamentalsLoading) {
      return;
    }
    this.fundamentalsLoading = true;
    const points = await this.host.feed.fetchFundamentals(this.settings.symbol).catch(() => null);
    this.fundamentalsLoading = false;
    if (token !== this.loadToken) {
      return;
    }
    if (points) {
      this.fundamentals = points;
      this.chart.refreshFetched();
    }
  }

  private async loadHigher(token: number) {
    const first = this.chart.firstCandle();
    if (!first) {
      return;
    }
    const chartMs = intervalMs(this.settings.interval);
    const wanted = new Set(
      this.settings.indicators.flatMap((i) => {
        const def = indicatorById(i.id);
        return i.timeframe && def && supportsTimeframe(def) && intervalMs(i.timeframe) > chartMs ? [i.timeframe] : [];
      }),
    );
    const { symbol } = this.settings;
    const loaded = await Promise.all(
      [...wanted]
        .filter((tf) => !this.higher.has(tf) && !this.higherLoading.has(tf))
        .map(async (tf) => {
          this.higherLoading.add(tf);
          const request = { endTime: first.time - 1, limit: HIGHER_BARS, ...this.prices };
          const bars = await this.host.feed.fetchCandles(symbol, tf, request).catch(() => null);
          this.higherLoading.delete(tf);
          return bars && ([tf, bars.filter((c) => c.time < first.time)] as const);
        }),
    );
    if (token !== this.loadToken) {
      return;
    }
    const got = loaded.filter((x) => x !== null);
    for (const [tf, bars] of got) {
      this.higher.set(tf, bars);
    }
    if (got.length) {
      this.chart.refreshTimeframes(got.map(([tf]) => tf));
    }
  }

  private catchUp(recent: Candle[], token: number) {
    const last = this.chart.lastCandle();
    if (!last || recent[0].time > last.time || isTicks(this.settings.interval) || rescaled(this.chart.candlesSnapshot(), recent)) {
      return this.show(recent, token);
    }
    for (const c of recent) {
      if (c.time >= last.time) {
        this.chart.update(c);
      }
    }
    this.host.onTitle(this, this.chart.lastCandle()!);
    this.renderStrategy();
  }

  private subscribeLive() {
    const { symbol, interval } = this.settings;
    this.unsubscribeLive = this.host.feed.subscribeCandles(
      symbol,
      interval,
      (c) => this.onLiveCandle(c),
      (s) => this.setStatus(s),
      this.chart.lastCandle(),
      { ...this.prices, onGap: () => void this.load() },
    );
  }

  private onLoadError(err: unknown, ticker: string, problem: { message: string; connect: boolean } | null) {
    const kind = feedErrorKind(err);
    this.setStatus(kind === 'network' ? 'closed' : 'unavailable');
    if (problem?.connect) {
      this.showError(
        `${ticker} needs US stock data`,
        problem.message,
        [
          { label: 'Connect US stocks…', run: () => this.host.connectStocks() },
          { label: 'Show the S&P 500', run: () => this.setSymbol('INDEX:SPX') },
        ],
        'setup',
      );
      return;
    }
    if (kind === 'not-found') {
      this.showError(
        `${ticker} isn't available`,
        `There's no ${this.settings.interval} data for this symbol. Check the spelling or pick another one.`,
        [{ label: 'Search symbols', run: () => this.host.searchSymbol(ticker) }],
      );
      return;
    }
    const detail = kind === 'network' ? 'Check your connection.' : err instanceof Error ? err.message : '';
    this.showError(
      kind === 'network' ? "Can't reach the market data" : `Couldn't load ${ticker}`,
      `${detail} Retrying automatically…`,
      [{ label: 'Retry now', run: () => this.retryNow() }],
    );
    this.retryTimer = setTimeout(() => void this.load(true), this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, RETRY_MAX_MS);
  }

  addComparison(id: string) {
    if (id === this.settings.symbol || this.settings.comparisons.some((c) => c.id === id)) {
      return;
    }
    this.settings.comparisons = [...this.settings.comparisons, { id }];
    this.host.persist();
    if (this.chart.scaleMode !== 'indexed') {
      this.chart.setScaleMode('percent');
    }
    void this.loadComparisons();
  }

  removeComparison(id: string) {
    this.settings.comparisons = this.settings.comparisons.filter((c) => c.id !== id);
    this.host.persist();
    void this.loadComparisons();
  }

  toggleComparison(id: string) {
    this.settings.comparisons = this.settings.comparisons.map((c) => (c.id === id ? { ...c, hidden: !c.hidden } : c));
    this.host.persist();
    this.chart.setComparisonHidden(id, !!this.settings.comparisons.find((c) => c.id === id)?.hidden);
  }

  get exchangeZoneName() {
    return this.host.feed.exchangeZone?.(this.settings.symbol) === 'new-york' ? 'New York' : 'UTC';
  }

  get extendedHoursApplies() {
    return this.sessions !== null && isIntraday(this.settings.interval);
  }

  private get regularHours() {
    return !this.settings.showExtendedHours;
  }

  setExtendedHours(on: boolean) {
    if (on === this.settings.showExtendedHours) {
      return;
    }
    this.settings.showExtendedHours = on;
    this.host.persist();
    void this.load();
  }

  get dividends() {
    return this.settings.adjustDividends && parseSymbol(this.settings.symbol).market === 'us';
  }

  private get prices() {
    return { regularHours: this.regularHours, dividends: this.dividends };
  }

  toggleDividends() {
    this.settings.adjustDividends = !this.settings.adjustDividends;
    this.host.persist();
    void this.load();
  }

  setTimeZone(preference: ZonePreference) {
    this.zonePreference = preference;
    this.applyZone();
  }

  private applyZone() {
    const pref = this.zonePreference;
    const exchange = () => zoneById(this.host.feed.exchangeZone?.(this.settings.symbol) ?? 'utc');
    this.zone = pref === 'local' ? LOCAL_ZONE : pref === 'utc' ? UTC_ZONE : exchange();
    this.chart.setTimeZone(this.zone);
  }

  renderMarketNote() {
    const holiday = !!this.sessions && marketState(this.sessions, Date.now()).holiday;
    this.chart.setMarketNote(holiday ? 'Holiday' : null);
  }

  private async loadSessions(token: number) {
    const { feed } = this.host;
    const first = this.chart.firstCandle();
    if (!feed.sessions || !first) {
      return;
    }
    const sessions = await feed.sessions(this.settings.symbol, first.time, Date.now() + 14 * 86_400_000).catch(() => null);
    if (token !== this.loadToken || !sessions) {
      return;
    }
    this.sessions = sessions;
    this.renderMarketNote();
    this.chart.setSessions(this.settings.showExtendedHours ? sessions : null);
    this.chart.setExtendedHours(this.extendedHoursApplies ? this.settings.showExtendedHours : null);
    this.watchExtended(sessions);
    this.host.onSessions(this);
  }

  private watchExtended(sessions: TradingSession[]) {
    this.unwatchExtended();
    if (this.extendedHoursApplies && this.settings.showExtendedHours) {
      return;
    }
    const { symbol } = this.settings;
    this.unwatchExtended = this.host.feed.subscribeTickers([symbol], (t) => {
      if (t.symbol !== symbol) {
        return;
      }
      const quote = extendedQuote(sessions, t, Date.now());
      this.chart.setExtendedPrice(
        quote && { price: quote.price, phase: PHASES[quote.label], delayed: !!quote.delayed },
      );
    });
  }

  private setStatus(state: PaneStatus) {
    this.status = state;
    this.host.onStatus(this);
  }

  private onLiveCandle(c: Candle) {
    if (this.replaying) {
      return;
    }
    if (this.backfilling) {
      this.waiting = c;
      return;
    }
    const last = this.chart.lastCandle();
    const missing = last ? (c.time - last.time) / intervalMs(this.settings.interval) : 0;
    if (!['M', 'T'].includes(intervalUnit(this.settings.interval)) && missing > 1.5) {
      const crypto = parseSymbol(this.settings.symbol).market === 'crypto';
      void (crypto && missing > PAGE_SIZE - 10 ? this.load() : this.backfill(c));
      return;
    }
    if (this.dividends && this.pricedDay !== this.today()) {
      this.pricedDay = this.today();
      void this.backfill(c);
      return;
    }
    this.showLive(c);
  }

  private showLive(c: Candle) {
    this.chart.update(c);
    this.host.onTitle(this, c);
    this.renderStrategy();
  }

  private today() {
    return marketDay(this.settings.symbol)(Date.now());
  }

  // The live price is shown whatever the history says: just after the open it has no bar for the new day yet.
  private async backfill(live: Candle) {
    const token = this.loadToken;
    this.backfilling = true;
    this.waiting = live;
    try {
      const recent = await this.host.feed.fetchCandles(this.settings.symbol, this.settings.interval, {
        limit: PAGE_SIZE,
        ...this.prices,
      });
      if (token !== this.loadToken) {
        return;
      }
      if (this.dividends && rescaled(this.chart.candlesSnapshot(), recent)) {
        this.host.data.forget(this.settings.symbol);
        this.shown = null;
        void this.load();
        return;
      }
      for (const c of recent) {
        this.chart.update(c);
      }
    } catch {
      if (token === this.loadToken) {
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => {
          this.host.data.forget(this.settings.symbol);
          this.shown = null;
          void this.load();
        }, GAP_RETRY_MS);
      }
    } finally {
      if (token === this.loadToken) {
        this.backfilling = false;
        if (this.waiting) {
          this.showLive(this.waiting);
          this.waiting = null;
        }
      }
    }
  }

  get hasOlder() {
    return !this.replaying && !this.historyDone;
  }

  loadHistory(limit = PAGE_SIZE, since?: number) {
    this.historyLoad ??= this.loadHistoryPage(limit, since).finally(() => {
      this.historyLoad = null;
    });
    return this.historyLoad;
  }

  private async loadHistoryPage(limit: number, since?: number) {
    const first = this.chart.firstCandle();
    if (this.replaying || this.historyBusy || this.historyDone || !first) {
      return;
    }
    const token = this.loadToken;
    this.historyBusy = true;
    try {
      const older = await this.host.feed.fetchCandles(this.settings.symbol, this.settings.interval, {
        endTime: first.time - 1,
        limit,
        since,
        ...this.prices,
        signal: this.loading.signal,
      });
      if (token !== this.loadToken) {
        return;
      }
      if (older.length === 0) {
        this.historyDone = true;
      }
      this.chart.prependData(older);
      this.renderStrategy(true);
      this.watchSeries();
      if (older.length) {
        void this.loadDerivatives(token, older[0].time, first.time - 1);
      }
      if (this.sessions) {
        void this.loadSessions(token);
      }
      void this.loadComparisonHistory(older[0]?.time, token, limit, since);
      this.historyBusy = false;
    } catch {
      setTimeout(() => {
        if (token === this.loadToken) {
          this.historyBusy = false;
        }
      }, 5000);
    }
  }

  async goToTime(t: number): Promise<'shown' | 'short' | 'far' | 'failed'> {
    const token = this.loadToken;
    const starts = () => this.chart.firstCandle()?.time ?? -Infinity;
    let failed = false;
    while (token === this.loadToken && starts() > t && !this.historyDone && this.chart.loadedBars < GO_TO_BARS && !failed) {
      const before = starts();
      const missing = Math.ceil(((before - t) / this.barMs) * 1.1);
      await this.loadHistory(Math.max(PAGE_SIZE, Math.min(missing, GO_TO_BARS - this.chart.loadedBars)), t);
      failed = starts() === before && !this.historyDone;
    }
    this.chart.showTime(Math.max(t, starts()));
    return starts() <= t ? 'shown' : this.historyDone ? 'short' : failed ? 'failed' : 'far';
  }

  private async keepPlace(t: number, token: number) {
    if (this.chart.firstCandle()!.time <= t) {
      this.chart.showTime(t);
      return;
    }
    if ((Date.now() - t) / this.barMs > KEEP_PLACE_BARS) {
      this.place = null;
      const day = dateText(t, 'en-US', { year: 'numeric', month: 'short', day: 'numeric' });
      this.host.toast('Showing the newest bars', `${day} is too far back for ${intervalLabel(this.settings.interval)}. Go to date can load it.`);
      return;
    }
    await Promise.resolve();
    if (token === this.loadToken) {
      await this.goToTime(t);
    }
  }

  private async loadComparisons() {
    const token = this.loadToken;
    this.unsubscribeComparisons.forEach((u) => u());
    this.unsubscribeComparisons = [];
    const { feed } = this.host;
    const interval = this.settings.interval;
    const loaded = await Promise.all(
      this.settings.comparisons.map(async ({ id, hidden }, k) => {
        try {
          const candles = await feed.fetchCandles(id, interval, { limit: PAGE_SIZE, ...this.prices });
          return { id, label: parseSymbol(id).ticker, color: COMPARE_COLORS[k % COMPARE_COLORS.length], hidden: !!hidden, candles };
        } catch (e) {
          this.host.toast(`Couldn't compare ${parseSymbol(id).ticker}`, e instanceof Error ? e.message : String(e));
          return null;
        }
      }),
    );
    if (token !== this.loadToken) {
      return;
    }
    const ok = loaded.filter((c) => c !== null);
    this.chart.setComparisons(ok);
    this.unsubscribeComparisons = ok.map((c) =>
      feed.subscribeCandles(
        c.id,
        interval,
        (candle) => this.chart.updateComparison(c.id, candle),
        undefined,
        c.candles[c.candles.length - 1],
        this.prices,
      ),
    );
  }

  private async loadComparisonHistory(target: number | undefined, token: number, limit: number, since?: number) {
    if (target === undefined) {
      return;
    }
    await Promise.all(
      this.settings.comparisons.map(async ({ id }) => {
        const start = this.chart.comparisonStart(id);
        if (start === undefined || start <= target) {
          return;
        }
        const older = await this.host.feed
          .fetchCandles(id, this.settings.interval, { endTime: start - 1, limit, since, ...this.prices })
          .catch(() => []);
        if (token === this.loadToken) {
          this.chart.prependComparison(id, older);
        }
      }),
    );
  }

  private showWaiting(stage: 'waiting' | 'slow' | null) {
    if (!stage) {
      this.waitTimers.forEach(clearTimeout);
      this.waitTimers = [];
    }
    const el = this.waitingEl;
    el.hidden = !stage;
    if (!stage) {
      return;
    }
    el.innerHTML = '<span></span>';
    el.querySelector('span')!.textContent =
      stage === 'waiting'
        ? 'Still waiting for market data…'
        : 'The data source is slow to respond. tickr is still waiting, or you can retry now.';
    const retry = Object.assign(document.createElement('button'), { className: 'btn', textContent: 'Retry' });
    retry.addEventListener('click', () => void this.load(true));
    el.append(retry);
  }

  private showError(title: string | null, detail = '', actions: ErrorAction[] = [], tone: 'error' | 'setup' = 'error') {
    const el = this.errorEl;
    el.hidden = !title;
    el.classList.toggle('setup', tone === 'setup');
    if (!title) {
      return;
    }
    el.innerHTML = '<strong></strong><span></span>';
    el.querySelector('strong')!.textContent = title;
    el.querySelector('span')!.textContent = detail;
    for (const [i, action] of actions.entries()) {
      const button = document.createElement('button');
      button.className = i === 0 ? 'btn primary' : 'btn';
      button.textContent = action.label;
      button.addEventListener('click', action.run);
      el.append(button);
    }
  }
}
