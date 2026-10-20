import type { Candle, Footprint, MarketEvent, TradingSession } from '../data/types';
import { utcDay } from '../data/sessions';
import {
  defaultParams,
  indicatorById,
  type ComputeContext,
  type Fill,
  type IndicatorDef,
  type IndicatorInstance,
  type Marker,
  type Params,
  type Ray,
  type ScriptBox,
  type ScriptDrawings,
  type ScriptLabel,
  type ScriptLine,
  type ScriptTable,
} from '../indicators/registry';
import { shiftHue } from '../indicators/hue';
import { onTimeframe, supportsTimeframe } from '../indicators/timeframe';
import { intervalMs } from '../data/intervals';
import { StudyRunner, type RunnerSeries } from '../indicators/runner';
import { WorkerRunner, workersAvailable } from '../indicators/workerRunner';
import {
  inkOn,
  isNote,
  isThreePoint,
  threePointKind,
  colorOf,
  moveDrawing,
  newId,
  offsetDrawing,
  positionOutcome,
  textFont,
  withAlpha,
  type Drawing,
  type DrawingKind,
  type DrawingStyle,
  type DrawingView,
  type Handle,
  type Note,
  type Brush,
  type Callout,
  type Position,
  type TextNote,
  type ThreePoint,
  type Tool,
  type TwoPoint,
} from './drawings';
import { AnchoredVwap } from './avwap';
import { History } from './history';
import { LOCAL_ZONE, type TimeZone } from './timeZone';
import { editText } from './textEditor';
import { TouchGestures } from './touch';
import { Legend, type LegendAction, type LegendRow, type LegendText } from './legend';
import {
  chooseTimeStep,
  formatCrosshairTime,
  formatDuration,
  formatPrice,
  formatTimeTick,
  formatVolume,
  pricePrecision,
  stepPrecision,
  timeBucket,
} from './format';
import { PriceScale, TimeScale, clamp, logTicks, priceTicks, type ScaleMode } from './scales';
import { volumeProfile, type VolumeProfile } from '../indicators/profile';
import { alignCloses, mergeCandle } from './compare';
import type { BarBuilder } from './priceBars';
import { heikinAshi } from './transforms';
import { darkTheme, type Theme } from './theme';
import { FONT, FONT_BOLD, FONT_FAMILY } from './fonts';

export type ChartType =
  | 'candles'
  | 'hollow'
  | 'heikin'
  | 'bars'
  | 'line'
  | 'area'
  | 'baseline'
  | 'renko'
  | 'linebreak'
  | 'range'
  | 'kagi'
  | 'pnf'
  | 'footprint';

// Chart types whose bars are built from price movement rather than time.
const BUILT = new Set<ChartType>(['renko', 'linebreak', 'range', 'kagi', 'pnf']);
// Those sized by a price box (all but line break, which counts lines).
export const BOXED = new Set<ChartType>(['renko', 'range', 'kagi', 'pnf']);

// Loaded the first time a chart switches to one of the BUILT types, which few charts use.
let priceBars: typeof import('./priceBars') | null = null;
// Drawing and hit-testing drawings, loaded with the first drawing or tool on any chart.
let kit: typeof import('./drawingRender') | null = null;
let kitLoad: Promise<unknown> | null = null;
// The footprint renderer, loaded the first time a chart shows one.
let footprintKit: typeof import('./footprint') | null = null;
// Bars can widen further for footprints, whose rows need room for two numbers each.
const MAX_SPACING = 80;
const FOOTPRINT_MAX_SPACING = 240;
const FOOTPRINT_SPACING = 90;

export interface ChartContextInfo {
  clientX: number;
  clientY: number;
  region: 'plot' | 'priceAxis' | 'timeAxis';
  mainPane: boolean;
  price?: number;
  precision: number;
  drawingId?: string;
  indicatorUid?: string;
  alertId?: string;
}

export interface ComparisonInput {
  id: string;
  label: string;
  color: string;
  hidden: boolean;
  candles: Candle[];
}

interface Comparison extends ComparisonInput {
  closes: number[];
  stale: boolean;
}

export interface AlertLine {
  id: string;
  price: number;
  active: boolean;
}

export interface DataRow {
  label: string;
  text: string;
  color: string;
}

// Every value at the crosshair (or the last bar): the bar itself, then each comparison and indicator.
export interface DataWindow {
  time: string;
  bar: DataRow[];
  sections: { label: string; hidden: boolean; rows: DataRow[] }[];
}

// A paper-trading position or order on the chart: its price, a short label, and which way it leans.
export interface TradeLine {
  price: number;
  label: string;
  tone: 'up' | 'down' | 'order';
  // A resting order's id: its line can be dragged to a new price.
  id?: string;
}

// A drawing's alert marker. `price` puts it on the level the alert watches, for alerts on one of several lines.
export interface AlertBell {
  active: boolean;
  title: string;
  price?: number;
}

export interface ChartCallbacks {
  onNeedHistory?: () => void;
  onDrawingsChange?: (drawings: Drawing[]) => void;
  onToolChange?: (tool: Tool) => void;
  onContextMenu?: (info: ChartContextInfo) => void;
  onIndicatorAction?: (uid: string, action: LegendAction, x: number, y: number) => void;
  onScaleModeChange?: (mode: ScaleMode) => void;
  onAlertMove?: (id: string, price: number) => void;
  onTradeMove?: (id: string, price: number) => void;
  onCrosshair?: (time: number | null) => void;
  onHistoryChange?: (canUndo: boolean, canRedo: boolean) => void;
  onExtendedHoursToggle?: () => void;
  onAlertBell?: (drawingId: string) => void;
  onLegendCollapse?: (collapsed: boolean) => void;
  onStudiesReady?: () => void;
  onSelectionChange?: (drawingId: string | null) => void;
  onViewChange?: (from: number, to: number) => void;
}

interface ActiveIndicator {
  key: string;
  uid: string;
  inst: IndicatorInstance;
  runner: StudyRunner | WorkerRunner;
  tipCost?: number;
  tippedAt?: number;
  pendingTip?: Candle | null;
  tipTimer?: ReturnType<typeof setTimeout>;
}

interface SubPane {
  ind: ActiveIndicator;
  scale: PriceScale;
}

type DragState =
  | { kind: 'pan'; lastX: number; lastY: number; scale: PriceScale }
  | { kind: 'priceAxis'; scale: PriceScale; lastY: number }
  | { kind: 'timeAxis'; lastX: number }
  | { kind: 'drawing'; drawing: Drawing; handle: Handle; startIdx: number; startPrice: number; orig: Drawing }
  | { kind: 'alert'; line: AlertLine }
  | { kind: 'trade'; line: TradeLine }
  | { kind: 'pinch'; anchor: number; spacing: number }
  | { kind: 'crosshair' };

type Region = { kind: 'plot'; scale: PriceScale } | { kind: 'priceAxis'; scale: PriceScale } | { kind: 'timeAxis' };

// Below this plot width the full OHLC line wraps over the candles, so the legend keeps only close and change.
const COMPACT_LEGEND_WIDTH = 480;
const DAY_MS = 86_400_000;
const TIME_AXIS_H = 28;
// The alpha of a #rrggbbaa colour, 1 for anything else.
const parseAlpha = (color: string) => (color.length === 9 && color[0] === '#' ? parseInt(color.slice(7), 16) / 255 : 1);

const SLOW_TIP_MS = 8;
const SLOW_TIP_EVERY_MS = 1000;
const FIRST_STUDY_SLICE_MS = 40;
const STUDY_SLICE_MS = 12;
const LABEL_SIZES = { auto: 11, tiny: 9, small: 10, normal: 12, large: 15, huge: 20 } as const;
const HISTORY_THRESHOLD = 40;

const crisp = (v: number) => Math.round(v) + 0.5;
const spans = (a: number[], b: number[], i: number) =>
  Number.isFinite(a[i]) && Number.isFinite(a[i + 1]) && Number.isFinite(b[i]) && Number.isFinite(b[i + 1]);
const sameCandle = (a: Candle, b: Candle) =>
  a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume;

export class Chart {
  private readonly canvas: HTMLCanvasElement;
  private readonly baseCtx: CanvasRenderingContext2D;
  // Crosshair, its axis tags, time-axis labels and replay shading live on a second canvas stacked on top, so
  // pointer moves repaint that thin layer instead of every candle and indicator underneath.
  private readonly overlay: HTMLCanvasElement;
  private readonly overlayCtx: CanvasRenderingContext2D;
  private ctx: CanvasRenderingContext2D;
  private baseDirty = true;
  private timeLabels: { x: number; label: string }[] = [];
  private priceLabels: { scale: PriceScale; ticks: number[]; label: (p: number) => string }[] = [];
  private readonly ro: ResizeObserver;
  private readonly legend: Legend;
  private dpr = 1;
  private width = 0;
  private height = 0;
  private axisW = 64;
  private plotW = 0;
  private plotH = 0;

  private candles: Candle[] = [];
  private ha: Candle[] = [];
  // On a chart built from price movement (Renko, Kagi…) the bars come from these, the feed's candles, which the
  // chart's callers still read and write. `builtCommitted` bars come from closed candles, the rest from the forming one.
  private raw: Candle[] | null = null;
  private builder: BarBuilder | null = null;
  private builtCommitted = 0;
  private renkoBox: number | null = null;
  // Kagi: per bar, whether its line starts thick, and the price where it changes thickness (NaN when it doesn't).
  private kagiThick: boolean[] = [];
  private footprint: Footprint | null = null;
  private footprintNote = '';
  private kagiSwitch: number[] = [];
  private readonly corner: HTMLDivElement;
  private cornerKey = '';
  private context: ComputeContext = { intervalMs: 3_600_000, sessionOf: utcDay };
  private instances: IndicatorInstance[] = [];
  private title = '';
  private precision = 2;
  private chartType: ChartType = 'candles';
  private wantedType: ChartType = 'candles';
  private theme: Theme = darkTheme;
  private showVolume = true;

  private readonly time = new TimeScale();
  private readonly main = new PriceScale(0.1, 0.14);
  private overlays: ActiveIndicator[] = [];
  private subs: SubPane[] = [];

  private drawings: Drawing[] = [];
  private tool: Tool = 'cursor';
  private draft: TwoPoint | ThreePoint | Brush | null = null;
  private draftOrigin: { x: number; y: number } | null = null;
  private draftTransient = false;
  private transient: Drawing | null = null;
  private magnet = false;
  private alertLines: AlertLine[] = [];
  private bells = new Map<string, AlertBell>();
  private sessions: TradingSession[] | null = null;
  private zone: TimeZone = LOCAL_ZONE;
  private comparisons: Comparison[] = [];
  private readonly profiles = new Map<string, { key: string; profile: VolumeProfile | null }>();
  private picking: ((index: number) => void) | null = null;
  private focused = true;
  private syncedTime: number | null = null;
  private hoverAlert: string | null = null;
  private hoverTrade: string | null = null;
  private selectedId: string | null = null;
  private reportedSelection: string | null = null;
  private tradeLines: TradeLine[] = [];
  private extendedPrice: { price: number; phase: ExtendedPhase; delayed: boolean } | null = null;
  private barClose: ((time: number) => number | null) | null = null;
  private events: MarketEvent[] = [];
  // Where each event marker was last drawn, for hovering.
  private eventSpots: { x: number; y: number; event: MarketEvent }[] = [];
  private readonly rangeProfiles = new Map<string, VolumeProfile | null>();
  private countdownTimer: ReturnType<typeof setInterval> | undefined;
  private countdownShown = false;
  private symbolLabel = '';
  private awaitingKit = false;
  private readonly reportedView = { from: NaN, to: NaN };
  private reportedCrosshair: number | null = null;
  private hoverHit: { drawing: Drawing; handle: Handle } | null = null;

  private hover: { x: number; y: number } | null = null;
  private keyIndex: number | null = null;
  private readonly announcer: HTMLDivElement;
  private announceTimer: ReturnType<typeof setTimeout> | undefined;
  private drag: DragState | null = null;
  private frame = 0;
  // Studies still working through history continue a slice at a time between frames, so the chart paints first and
  // stays responsive while a slow script computes.
  private readonly studyQueue = new MessageChannel();
  private studiesQueued = false;
  private readonly history = new History<Drawing[]>(100);
  private dragSnapshot: Drawing[] | null = null;
  private showDrawings = true;
  private defaults: Partial<Record<DrawingKind, DrawingStyle>> = {};
  // A channel or three-point drawing being placed: 1 while its second point follows the pointer, 2 for the third.
  private draftStage = 0;
  // Anchored VWAPs by anchor time, so live ticks only extend them.
  private readonly vwaps = new Map<number, AnchoredVwap>();
  private lastTouch = -Infinity;
  private menuFromTouch = false;
  private readonly touch = new TouchGestures({
    longPress: (x, y) => {
      if (this.drag && this.drag.kind !== 'pan') {
        return;
      }
      this.drag = { kind: 'crosshair' };
      this.hover = { x, y };
      this.invalidateOverlay();
    },
    longPressRelease: (x, y) => {
      if (this.drag?.kind !== 'crosshair') {
        return;
      }
      this.drag = null;
      this.hover = null;
      this.invalidateOverlay();
      this.menuFromTouch = true;
      const box = this.canvas.getBoundingClientRect();
      this.openMenuAt(x, y, box.left + x, box.top + y);
    },
    doubleTap: () => this.resetView(),
    pinchStart: (cx) => {
      this.drag = { kind: 'pinch', anchor: this.time.index(cx), spacing: this.time.barSpacing };
      this.hover = null;
    },
    pinch: (scale, cx) => {
      if (this.drag?.kind !== 'pinch') {
        return;
      }
      this.time.barSpacing = clamp(this.drag.spacing * scale, this.time.minSpacing, this.time.maxSpacing);
      this.time.rightIndex = this.drag.anchor + (this.time.width - cx) / this.time.barSpacing;
      this.time.constrain(this.candles.length);
      this.invalidate();
    },
    pinchEnd: (rest) => {
      this.drag = rest ? { kind: 'pan', lastX: rest.x, lastY: rest.y, scale: this.main } : null;
    },
  });

  constructor(
    private readonly container: HTMLElement,
    private readonly callbacks: ChartCallbacks = {},
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'chart-canvas';
    // Out of flow, so the canvas can never feed back into the size the ResizeObserver measures.
    this.canvas.style.position = 'absolute';
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('role', 'application');
    this.canvas.setAttribute('aria-roledescription', 'chart');
    container.appendChild(this.canvas);
    this.overlay = document.createElement('canvas');
    this.overlay.className = 'chart-overlay';
    Object.assign(this.overlay.style, { position: 'absolute', pointerEvents: 'none' });
    this.overlay.setAttribute('aria-hidden', 'true');
    container.appendChild(this.overlay);
    this.announcer = document.createElement('div');
    this.announcer.className = 'sr-only';
    this.announcer.setAttribute('aria-live', 'polite');
    container.appendChild(this.announcer);
    this.corner = document.createElement('div');
    this.corner.className = 'scale-modes';
    this.corner.innerHTML =
      '<button data-mode="eth" title="Extended hours: show pre-market and after-hours trading" hidden>ext</button>' +
      '<button data-mode="auto" title="Auto-fit the price scale">auto</button>' +
      '<button data-mode="log" title="Logarithmic scale">log</button>' +
      '<button data-mode="percent" title="Percent scale">%</button>';
    this.corner.addEventListener('click', (e) => {
      const mode = (e.target as HTMLElement).closest<HTMLElement>('[data-mode]')?.dataset.mode;
      if (mode === 'eth') {
        this.callbacks.onExtendedHoursToggle?.();
      } else if (mode === 'auto') {
        this.autoScale();
      } else if (mode === 'log' || mode === 'percent') {
        this.setScaleMode(this.main.mode === mode ? 'linear' : mode);
      }
    });
    this.legend = new Legend(
      container,
      (uid, action, x, y) => this.callbacks.onIndicatorAction?.(uid, action, x, y),
      (uid, x, y) => this.callbacks.onIndicatorAction?.(uid, 'more', x, y),
      (collapsed) => this.callbacks.onLegendCollapse?.(collapsed),
    );
    container.appendChild(this.corner);
    const ctx = this.canvas.getContext('2d');
    const overlayCtx = this.overlay.getContext('2d');
    if (!ctx || !overlayCtx) {
      throw new Error('Canvas 2D is not supported');
    }
    this.baseCtx = this.ctx = ctx;
    this.overlayCtx = overlayCtx;

    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('dblclick', this.onDoubleClick);
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
    // The menu opens under the finger, and the browser's compatibility click after touchend would land on its
    // first item; cancelling that touchend suppresses the synthesized mouse events.
    this.canvas.addEventListener(
      'touchend',
      (e) => {
        if (!this.menuFromTouch) {
          return;
        }
        this.menuFromTouch = false;
        e.preventDefault();
      },
      { passive: false },
    );
    this.canvas.addEventListener('blur', this.onBlur);
    window.addEventListener('keydown', this.onKeyDown);

    this.studyQueue.port1.onmessage = () => {
      this.studiesQueued = false;
      if (this.computeStudies(STUDY_SLICE_MS)) {
        this.callbacks.onStudiesReady?.();
      }
    };
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();
  }

  destroy() {
    for (const a of this.indicators()) {
      clearTimeout(a.tipTimer);
      if (a.runner instanceof WorkerRunner) {
        a.runner.dispose();
      }
    }
    cancelAnimationFrame(this.frame);
    clearTimeout(this.announceTimer);
    clearInterval(this.countdownTimer);
    this.studyQueue.port1.close();
    this.ro.disconnect();
    window.removeEventListener('keydown', this.onKeyDown);
    this.canvas.remove();
    this.overlay.remove();
  }

  setData(candles: Candle[], context: ComputeContext) {
    this.raw = BUILT.has(this.chartType) ? candles.slice() : null;
    this.candles = this.raw ? this.buildFrom(this.raw, this.renkoBox ?? priceBars!.atrBox(this.raw)) : candles.slice();
    this.keyIndex = null;
    this.context = context;
    const last = candles[candles.length - 1];
    this.precision = last ? pricePrecision(last.close) : 2;
    this.main.auto = true;
    this.time.scrollToEnd(this.candles.length);
    for (const c of this.comparisons) {
      c.stale = true;
    }
    this.rebuildDisplay();
    this.overlays = [];
    this.subs = [];
    this.setIndicators(this.instances);
  }

  prependData(older: Candle[]) {
    if (this.raw) {
      return this.prependRaw(older);
    }
    const first = this.candles[0];
    const fresh = first ? older.filter((c) => c.time < first.time) : older;
    if (fresh.length === 0) {
      return;
    }
    this.candles = fresh.concat(this.candles);
    this.time.rightIndex += fresh.length;
    if (this.keyIndex !== null) {
      this.keyIndex += fresh.length;
    }
    if (this.drag?.kind === 'drawing') {
      this.drag.startIdx += fresh.length;
    }
    this.rebuildDisplay();
    for (const a of this.indicators()) {
      a.runner.begin(this.candles);
    }
    this.computeStudies(FIRST_STUDY_SLICE_MS);
    this.invalidate();
  }

  update(c: Candle) {
    if (this.raw) {
      this.updateRaw(c);
    } else {
      this.applyBar(c);
    }
  }

  private buildFrom(raw: Candle[], box: number) {
    const builder = (this.builder = priceBars!.builderFor(this.chartType, box));
    const out: Candle[] = [];
    for (let i = 0; i < raw.length - 1; i++) {
      builder.step(raw[i], true, out);
    }
    this.builtCommitted = out.length;
    if (raw.length) {
      builder.step(raw[raw.length - 1], false, out);
    }
    return out;
  }

  // Older candles change where the first bricks fall, so the bricks are rebuilt on the same box and the view keeps
  // the brick it was showing.
  private prependRaw(older: Candle[]) {
    const raw = this.raw!;
    const fresh = raw.length ? older.filter((c) => c.time < raw[0].time) : older;
    if (fresh.length === 0 || !this.builder) {
      return;
    }
    const shown = this.candles[Math.max(0, Math.min(this.candles.length - 1, Math.round(this.time.rightIndex)))]?.time;
    this.raw = fresh.concat(raw);
    this.candles = this.buildFrom(this.raw, this.builder.box);
    this.rebuildDisplay();
    if (shown !== undefined) {
      const at = this.candles.findIndex((b) => b.time >= shown);
      if (at >= 0) {
        this.time.rightIndex += at - Math.round(this.time.rightIndex);
      }
    }
    this.keyIndex = null;
    this.restartStudies();
  }

  private restartStudies() {
    for (const a of this.indicators()) {
      a.runner.begin(this.candles);
    }
    this.computeStudies(FIRST_STUDY_SLICE_MS);
    this.invalidate();
  }

  // A live candle moves the built bars only at their end: new ones append like new bars, and a bar still forming (a
  // range bar, a Kagi line, a P&F column) keeps its time and open and updates in place. A forming candle that falls
  // back can take back bars it had made, which is rare enough to start the studies over for.
  private updateRaw(c: Candle) {
    const raw = this.raw!;
    const builder = this.builder;
    const last = raw[raw.length - 1];
    if (!builder || (last && c.time < last.time)) {
      return;
    }
    const base = this.builtCommitted;
    const tail: Candle[] = [];
    if (last && c.time !== last.time) {
      builder.step(last, true, tail);
      this.builtCommitted += tail.length;
      raw.push(c);
    } else if (last) {
      raw[raw.length - 1] = c;
    } else {
      raw.push(c);
    }
    builder.step(c, false, tail);
    const n = this.candles.length;
    let same = 0;
    while (same < tail.length && base + same < n && sameStart(this.candles[base + same], tail[same])) {
      same++;
    }
    if (base + same < n) {
      const following = this.time.rightIndex >= n - 1;
      this.candles.length = base + same;
      for (let i = same; i < tail.length; i++) {
        this.candles.push(tail[i]);
      }
      if (following) {
        this.time.rightIndex = this.candles.length - 1;
      }
      this.rebuildDisplay();
      this.restartStudies();
      return;
    }
    if (same > 0 && !sameBar(this.candles[n - 1], tail[same - 1])) {
      this.applyBar(tail[same - 1]);
    }
    for (let i = same; i < tail.length; i++) {
      this.applyBar(tail[i]);
    }
  }

  private applyBar(c: Candle) {
    const n = this.candles.length;
    const last = this.candles[n - 1];
    if (!last || c.time < last.time) {
      return;
    }
    const appended = c.time !== last.time;
    if (!appended && sameCandle(c, last)) {
      return;
    }
    if (!appended) {
      this.candles[n - 1] = c;
    } else {
      const following = this.time.rightIndex >= n - 1;
      for (const a of this.indicators()) {
        a.pendingTip = null;
        a.runner.commit(last);
      }
      this.candles.push(c);
      if (following) {
        this.time.rightIndex += 1;
      }
    }
    this.updateDisplay(appended);
    for (const a of this.indicators()) {
      this.tipIndicator(a, c);
    }
    this.invalidate();
  }

  // A study whose live update is slow, like a script that redraws everything on the last bar, refreshes its forming
  // bar at most once a second. Closed bars are never skipped, so nothing but that refresh rate changes.
  private tipIndicator(a: ActiveIndicator, c: Candle) {
    const since = performance.now() - (a.tippedAt ?? 0);
    if ((a.tipCost ?? 0) > SLOW_TIP_MS && since < SLOW_TIP_EVERY_MS) {
      a.pendingTip = c;
      a.tipTimer ??= setTimeout(() => {
        a.tipTimer = undefined;
        const pending = a.pendingTip;
        a.pendingTip = null;
        if (pending) {
          this.runTip(a, pending);
          this.invalidate();
        }
      }, SLOW_TIP_EVERY_MS - since);
      return;
    }
    this.runTip(a, c);
  }

  private runTip(a: ActiveIndicator, c: Candle) {
    const start = performance.now();
    a.runner.tip(c);
    a.tippedAt = performance.now();
    a.tipCost = a.tippedAt - start;
  }

  // Strategies on the chart and their backtests so far.
  strategies() {
    return this.indicators().flatMap((a) => {
      const report = a.inst.hidden ? null : a.runner.strategy;
      return report ? [{ uid: a.uid, name: a.runner.def.label(a.runner.params), report }] : [];
    });
  }

  lastCandle(): Candle | undefined {
    const candles = this.raw ?? this.candles;
    return candles[candles.length - 1];
  }

  firstCandle(): Candle | undefined {
    return (this.raw ?? this.candles)[0];
  }

  // The symbol's name, shown beside its last price as most trading platforms do.
  setSymbolLabel(label: string) {
    this.symbolLabel = label;
    this.invalidate();
  }

  setTitle(title: string) {
    this.title = title;
    this.canvas.setAttribute(
      'aria-label',
      `${title} chart. Left and right arrows move between bars, Shift moves ten, Home and End jump to the ends, ` +
        'up and down zoom.',
    );
    this.invalidate();
  }

  setIndicators(instances: IndicatorInstance[]) {
    this.instances = instances;
    const existing = new Map<string, ActiveIndicator>(this.indicators().map((a) => [a.key, a]));
    const scales = new Map(this.subs.map((s) => [s.ind.key, s.scale]));
    const overlays: ActiveIndicator[] = [];
    const subs: SubPane[] = [];
    for (const inst of instances) {
      const base = indicatorById(inst.id);
      if (!base) {
        continue;
      }
      const tf = inst.timeframe && supportsTimeframe(base) && intervalMs(inst.timeframe) > this.context.intervalMs ? inst.timeframe : '';
      const def = tf ? onTimeframe(base, tf) : base;
      const params = { ...defaultParams(def), ...inst.params };
      const key = `${inst.uid}:${def.revision ?? 0}:${tf}:${JSON.stringify(params)}`;
      let active = existing.get(key);
      existing.delete(key);
      if (!active) {
        active = { key, uid: inst.uid, inst, runner: this.runnerFor(def, params) };
        if (inst.hue) {
          for (const s of active.runner.series) {
            s.color = shiftHue(s.color, inst.hue);
          }
        }
        active.runner.begin(this.candles);
      }
      active.inst = inst;
      if (def.overlay) {
        overlays.push(active);
      } else {
        subs.push({ ind: active, scale: scales.get(key) ?? new PriceScale(0.12, 0.08) });
      }
    }
    for (const gone of existing.values()) {
      clearTimeout(gone.tipTimer);
      if (gone.runner instanceof WorkerRunner) {
        gone.runner.dispose();
      }
    }
    this.overlays = overlays;
    this.subs = subs;
    this.computeStudies(FIRST_STUDY_SLICE_MS);
    this.invalidate();
  }

  // Pine scripts run in a worker, so a heavy one can't stall the chart; built-in indicators are cheap enough here.
  private runnerFor(def: IndicatorDef, params: Params) {
    if (def.source && workersAvailable()) {
      return new WorkerRunner(def, params, this.context, (full) => {
        this.invalidate();
        if (full) {
          this.callbacks.onStudiesReady?.();
        }
      });
    }
    return new StudyRunner(def, params, this.context);
  }

  // True when a study finished in this slice.
  // Futures data for the derivative indicators arrived or changed: only those start over.
  // Restarts indicators computed on these longer intervals, whose warm-up bars just arrived.
  refreshTimeframes(intervals: string[]) {
    for (const a of this.indicators()) {
      if (a.inst.timeframe && intervals.includes(a.inst.timeframe)) {
        a.runner.begin(this.candles);
      }
    }
    this.computeStudies(FIRST_STUDY_SLICE_MS);
    this.invalidate();
  }

  refreshDerivatives() {
    for (const a of this.indicators()) {
      if (a.runner.def.derivative) {
        a.runner.begin(this.candles);
      }
    }
    this.computeStudies(FIRST_STUDY_SLICE_MS);
    this.invalidate();
  }

  private computeStudies(sliceMs: number) {
    const deadline = performance.now() + sliceMs;
    let finished = false;
    let waiting = false;
    for (const a of this.indicators()) {
      if (!a.runner.pending) {
        continue;
      }
      if (a.runner.advance(deadline)) {
        finished = true;
      } else {
        waiting = true;
      }
    }
    if (finished) {
      this.invalidate();
    }
    if (waiting && !this.studiesQueued) {
      this.studiesQueued = true;
      this.studyQueue.port2.postMessage(null);
    }
    return finished;
  }

  setChartType(type: ChartType) {
    this.wantedType = type;
    if (type === 'footprint' && !footprintKit) {
      void import('./footprint').then(
        (m) => {
          footprintKit = m;
          if (this.wantedType === type) {
            this.setChartType(type);
          }
        },
        () => {},
      );
      return;
    }
    if (BUILT.has(type) && !priceBars) {
      // Until the builders arrive the chart keeps its current type; a failed load leaves it there.
      void import('./priceBars').then(
        (m) => {
          priceBars = m;
          if (this.wantedType === type) {
            this.setChartType(type);
          }
        },
        () => {},
      );
      return;
    }
    const source = this.raw ?? this.candles;
    const rebuild = BUILT.has(type) || BUILT.has(this.chartType);
    if ((type === 'footprint') !== (this.chartType === 'footprint')) {
      this.widenFor(type);
    }
    this.chartType = type;
    if (rebuild) {
      return this.setData(source, this.context);
    }
    this.rebuildDisplay();
    this.invalidate();
  }

  private widenFor(type: ChartType) {
    const { time } = this;
    const anchor = time.index(time.width);
    time.maxSpacing = type === 'footprint' ? FOOTPRINT_MAX_SPACING : MAX_SPACING;
    time.barSpacing = type === 'footprint' ? Math.max(time.barSpacing, FOOTPRINT_SPACING) : Math.min(time.barSpacing, MAX_SPACING);
    time.rightIndex = anchor;
  }

  // Trades by price for the footprint chart type, or null with a note saying why there are none.
  setFootprint(footprint: Footprint | null, note = '') {
    this.footprint = footprint;
    this.footprintNote = note;
    if (this.chartType === 'footprint') {
      this.invalidate();
    }
  }

  // A fixed Renko box size, or null for the ATR default.
  setRenkoBox(box: number | null) {
    if (box === this.renkoBox) {
      return;
    }
    this.renkoBox = box;
    if (this.raw) {
      this.setData(this.raw, this.context);
    }
  }

  get boxSize() {
    return this.builder?.box ?? NaN;
  }

  get scaleMode() {
    return this.main.mode;
  }

  setScaleMode(mode: ScaleMode) {
    if (this.main.mode === mode) {
      return;
    }
    this.main.mode = mode;
    this.main.auto = true;
    this.callbacks.onScaleModeChange?.(mode);
    this.invalidate();
  }

  private bars() {
    return this.chartType === 'heikin' ? this.ha : this.candles;
  }

  private rebuildDisplay() {
    this.ha = [];
    this.kagiThick = [];
    this.kagiSwitch = [];
    if (this.chartType === 'kagi') {
      this.kagiFrom(0);
    }
    if (this.chartType !== 'heikin') {
      return;
    }
    for (const c of this.candles) {
      this.ha.push(heikinAshi(c, this.ha[this.ha.length - 1]));
    }
  }

  // Kagi thickness: the line turns thick (yang) when it rises past the last shoulder, the high where the previous
  // rise ended, and thin (yin) when it falls past the last waist. Recomputed from `from`, so a live tick redoes one bar.
  private kagiFrom(from: number) {
    const c = this.candles;
    this.kagiThick.length = from;
    this.kagiSwitch.length = from;
    let thick = from > 0 ? this.kagiThick[from - 1] !== !Number.isNaN(this.kagiSwitch[from - 1]) : c[0]?.close > c[0]?.open;
    let shoulder = -Infinity;
    let waist = Infinity;
    for (let i = Math.max(0, from - 2); i < from; i++) {
      if (c[i].close > c[i].open) {
        shoulder = c[i].close;
      } else {
        waist = c[i].close;
      }
    }
    for (let i = from; i < c.length; i++) {
      const { open, close } = c[i];
      this.kagiThick.push(thick);
      let at = NaN;
      if (close > open && !thick && close > shoulder && shoulder > -Infinity) {
        [at, thick] = [shoulder, true];
      } else if (close < open && thick && close < waist && waist < Infinity) {
        [at, thick] = [waist, false];
      }
      this.kagiSwitch.push(at);
      if (close > open) {
        shoulder = close;
      } else {
        waist = close;
      }
    }
  }

  private updateDisplay(appended: boolean) {
    if (this.chartType === 'kagi') {
      this.kagiFrom(Math.max(0, this.candles.length - (appended ? 2 : 1)));
    }
    if (this.chartType !== 'heikin') {
      return;
    }
    const n = this.candles.length;
    if (!appended) {
      this.ha.pop();
    }
    this.ha.push(heikinAshi(this.candles[n - 1], this.ha[n - 2]));
  }

  setVolumeVisible(visible: boolean) {
    this.showVolume = visible;
    this.invalidate();
  }

  setTheme(theme: Theme) {
    this.theme = theme;
    this.invalidate();
  }

  setFocused(focused: boolean) {
    this.focused = focused;
  }

  setSyncedTime(time: number | null) {
    if (time === this.syncedTime) {
      return;
    }
    this.syncedTime = time;
    this.invalidateOverlay();
  }

  private drawSyncedTime() {
    if (this.syncedTime === null || this.hover || this.candles.length === 0) {
      return;
    }
    const x = crisp(this.time.x(Math.round(this.timeToIndex(this.syncedTime))));
    if (x < 0 || x > this.plotW) {
      return;
    }
    const { ctx } = this;
    ctx.strokeStyle = this.theme.crosshair;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, this.plotH);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  candlesSnapshot() {
    return (this.raw ?? this.candles).slice();
  }

  pickBar(onPick: ((index: number) => void) | null) {
    this.picking = onPick;
    this.canvas.style.cursor = onPick ? 'crosshair' : 'default';
    this.invalidateOverlay();
  }

  private drawPickShade() {
    const h = this.hover;
    if (!this.picking || !h || h.x >= this.plotW || h.y >= this.plotH) {
      return;
    }
    const x = this.time.x(Math.round(this.time.index(h.x))) + this.time.barSpacing / 2;
    this.ctx.fillStyle = withAlpha(this.theme.background, 0.65);
    this.ctx.fillRect(x, 0, this.plotW - x, this.plotH);
  }

  setComparisons(list: ComparisonInput[]) {
    this.comparisons = list.map((c) => ({ ...c, candles: c.candles.slice(), closes: [], stale: true }));
    this.invalidate();
  }

  updateComparison(id: string, candle: Candle) {
    const c = this.comparisons.find((x) => x.id === id);
    if (!c) {
      return;
    }
    mergeCandle(c.candles, candle);
    c.stale = true;
    this.invalidate();
  }

  prependComparison(id: string, older: Candle[]) {
    const c = this.comparisons.find((x) => x.id === id);
    const first = c?.candles[0];
    if (!c || !first) {
      return;
    }
    c.candles = older.filter((o) => o.time < first.time).concat(c.candles);
    c.stale = true;
    this.invalidate();
  }

  comparisonStart(id: string) {
    return this.comparisons.find((x) => x.id === id)?.candles[0]?.time;
  }

  setComparisonHidden(id: string, hidden: boolean) {
    const c = this.comparisons.find((x) => x.id === id);
    if (c) {
      c.hidden = hidden;
    }
    this.invalidate();
  }

  private refreshComparisons() {
    for (const c of this.comparisons) {
      if (!c.stale && c.closes.length === this.candles.length) {
        continue;
      }
      c.closes = alignCloses(
        this.candles.map((k) => k.time),
        c.candles,
      );
      c.stale = false;
    }
  }

  private comparisonBase(c: Comparison, from: number) {
    for (let i = from; i < c.closes.length; i++) {
      if (Number.isFinite(c.closes[i])) {
        return c.closes[i];
      }
    }
    return NaN;
  }

  private drawComparisons(from: number, to: number) {
    const { ctx, main, time } = this;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    for (const c of this.comparisons) {
      const base = this.comparisonBase(c, from);
      if (c.hidden || !Number.isFinite(base)) {
        continue;
      }
      ctx.strokeStyle = c.color;
      ctx.beginPath();
      let pen = false;
      for (let i = Math.max(0, from - 1); i <= Math.min(to + 1, c.closes.length - 1); i++) {
        const v = c.closes[i];
        if (!Number.isFinite(v)) {
          continue;
        }
        const y = main.y((main.base * v) / base);
        if (pen) {
          ctx.lineTo(time.x(i), y);
        } else {
          ctx.moveTo(time.x(i), y);
        }
        pen = true;
      }
      ctx.stroke();
    }
    ctx.lineWidth = 1;
  }

  // null hides the toggle, for markets that trade around the clock.
  setExtendedHours(on: boolean | null) {
    const button = this.corner.querySelector<HTMLElement>('[data-mode=eth]')!;
    button.hidden = on === null;
    button.classList.toggle('active', on === true);
    button.setAttribute('aria-pressed', String(on === true));
  }

  setTimeZone(zone: TimeZone) {
    if (zone === this.zone) {
      return;
    }
    this.zone = zone;
    this.invalidate();
  }

  private drawingKit() {
    if (kit || this.awaitingKit) {
      return kit;
    }
    this.awaitingKit = true;
    kitLoad ??= import('./drawingRender').then((m) => (kit = m));
    kitLoad.then(
      () => {
        this.awaitingKit = false;
        this.invalidate();
      },
      () => {
        kitLoad = null;
        this.awaitingKit = false;
      },
    );
    return null;
  }

  setEvents(events: MarketEvent[]) {
    this.events = events;
    this.invalidate();
  }

  // Earnings, dividends and splits as lettered circles along the bottom, stacked when several fall on one bar.
  private drawEvents(from: number, to: number) {
    this.eventSpots = [];
    if (!this.events.length || BUILT.has(this.chartType)) {
      return;
    }
    const { ctx } = this;
    const last = this.candles.length - 1;
    const bottom = this.main.top + this.main.height - 10;
    let stackAt = NaN;
    let stack = 0;
    ctx.font = `600 10px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const event of this.events) {
      const i = Math.floor(this.timeToIndex(event.time) + 1e-9);
      if (i < from || i > to || i < 0 || i > last) {
        continue;
      }
      stack = i === stackAt ? stack + 1 : 0;
      stackAt = i;
      const x = this.time.x(i);
      const y = bottom - stack * 16;
      ctx.fillStyle = EVENT_STYLES[event.kind][1];
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(EVENT_STYLES[event.kind][0], x, y + 0.5);
      this.eventSpots.push({ x, y, event });
    }
  }

  private hitEvent(x: number, y: number) {
    return this.eventSpots.find((s) => Math.hypot(x - s.x, y - s.y) <= 8)?.event ?? null;
  }

  // When a bar closes, for the countdown under the latest price; null turns the countdown off.
  setBarClose(barClose: ((time: number) => number | null) | null) {
    this.barClose = barClose;
    clearInterval(this.countdownTimer);
    if (barClose) {
      this.countdownTimer = setInterval(() => this.countdownShown && this.invalidate(), 1000);
    }
    this.invalidate();
  }

  private countdown(last: Candle) {
    if (!this.barClose || BUILT.has(this.chartType)) {
      return null;
    }
    const end = this.barClose(last.time);
    const left = end === null ? 0 : end - Date.now();
    if (left <= 0 || left > end! - last.time) {
      return null;
    }
    const s = Math.ceil(left / 1000);
    const [d, h, m] = [Math.floor(s / 86_400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60];
    const two = (n: number) => String(n).padStart(2, '0');
    if (d > 0) {
      return `${d}d ${h}h`;
    }
    return h > 0 ? `${two(h)}:${two(m)}:${two(s % 60)}` : `${two(m)}:${two(s % 60)}`;
  }

  setSessions(sessions: TradingSession[] | null) {
    this.sessions = sessions;
    this.invalidate();
  }

  // Drawings that carry an alert get a bell; `active` false draws it muted (a paused alert).
  setAlertBells(bells: Map<string, AlertBell>) {
    this.bells = bells;
    this.invalidate();
  }

  setTradeLines(lines: TradeLine[]) {
    if (this.drag?.kind === 'trade') {
      return;
    }
    this.tradeLines = lines.map((l) => ({ ...l }));
    this.invalidate();
  }

  private hitTrade(x: number, y: number) {
    if (x >= this.plotW || y >= this.main.top + this.main.height) {
      return undefined;
    }
    return this.tradeLines.find((l) => l.id && Math.abs(this.main.y(l.price) - y) < 5);
  }

  private tradeColor(l: TradeLine) {
    return l.tone === 'up' ? this.theme.up : l.tone === 'down' ? this.theme.down : this.theme.drawing;
  }

  private drawTradeLines() {
    if (this.tradeLines.length === 0) {
      return;
    }
    const { ctx } = this;
    ctx.font = FONT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const l of this.tradeLines) {
      const y = crisp(this.main.y(l.price));
      const color = this.tradeColor(l);
      ctx.strokeStyle = color;
      ctx.lineWidth = l.id && (l.id === this.hoverTrade || (this.drag?.kind === 'trade' && this.drag.line === l)) ? 2 : 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(this.plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      const w = ctx.measureText(l.label).width + 12;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(this.plotW - w - 70, Math.round(y - 9), w, 18, 3);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(l.label, this.plotW - w - 64, Math.round(y) + 0.5);
    }
    ctx.lineWidth = 1;
  }

  setAlertLines(lines: AlertLine[]) {
    if (this.drag?.kind === 'alert') {
      return;
    }
    this.alertLines = lines.map((l) => ({ ...l }));
    this.invalidate();
  }

  setMagnet(on: boolean) {
    this.magnet = on;
  }

  setTool(tool: Tool) {
    this.tool = tool;
    this.draft = null;
    this.draftOrigin = null;
    this.draftStage = 0;
    this.canvas.style.cursor = tool === 'cursor' ? 'default' : 'crosshair';
    if (tool !== 'cursor') {
      this.drawingKit();
    }
    this.callbacks.onToolChange?.(tool);
    this.invalidate();
  }

  setDrawings(drawings: Drawing[]) {
    this.drawings = drawings.map((d) => ({ ...d }));
    this.selectedId = null;
    this.hoverHit = null;
    this.history.clear();
    this.notifyHistory();
    this.invalidate();
  }

  clearDrawings() {
    if (this.drawings.length === 0) {
      return;
    }
    this.record();
    this.drawings = [];
    this.selectedId = null;
    this.hoverHit = null;
    this.emitDrawings();
    this.invalidate();
  }

  setDrawingDefaults(defaults: Partial<Record<DrawingKind, DrawingStyle>>) {
    this.defaults = structuredClone(defaults);
  }

  get drawingsVisible() {
    return this.showDrawings;
  }

  setDrawingsVisible(on: boolean) {
    this.showDrawings = on;
    if (!on) {
      this.selectedId = null;
      this.hoverHit = null;
    }
    this.invalidate();
  }

  listDrawings(): Drawing[] {
    return structuredClone(this.drawings);
  }

  get selectedDrawing() {
    return this.selectedId;
  }

  selectDrawing(id: string | null) {
    const d = id === null ? undefined : this.drawings.find((x) => x.id === id);
    this.selectedId = d && !d.hidden && this.showDrawings ? d.id : null;
    this.invalidate();
  }

  getDrawing(id: string): Drawing | undefined {
    const d = this.drawings.find((x) => x.id === id);
    return d && structuredClone(d);
  }

  updateDrawing(id: string, change: (d: Drawing) => Drawing) {
    const i = this.drawings.findIndex((d) => d.id === id);
    if (i < 0) {
      return;
    }
    this.record();
    this.drawings[i] = change(structuredClone(this.drawings[i]));
    if (this.drawings[i].hidden && this.selectedId === id) {
      this.selectedId = null;
    }
    this.emitDrawings();
    this.invalidate();
  }

  cloneDrawing(id: string) {
    const d = this.drawings.find((x) => x.id === id);
    if (!d) {
      return;
    }
    this.record();
    const shift = (t: number) => this.indexToTime(Math.round(this.timeToIndex(t)) + 5);
    const copy = offsetDrawing(d, shift, -(this.main.max - this.main.min) * 0.03);
    this.drawings.push(copy);
    this.selectedId = copy.id;
    this.emitDrawings();
    this.invalidate();
  }

  editText(id: string) {
    const d = this.drawings.find((x): x is Note => x.id === id && isNote(x));
    const k = this.drawingKit();
    if (!d || !k) {
      return;
    }
    const b = k.textBox(this.drawingView(), d);
    void this.editor(d, b, d.text).then((text) => {
      if (text === null || text === d.text) {
        return;
      }
      if (!text.trim()) {
        return this.deleteDrawing(id);
      }
      this.updateDrawing(id, (x) => ({ ...x, text }) as Drawing);
    });
  }

  undo() {
    const prev = this.history.undo(structuredClone(this.drawings));
    if (prev) {
      this.restore(prev);
    }
  }

  redo() {
    const next = this.history.redo(structuredClone(this.drawings));
    if (next) {
      this.restore(next);
    }
  }

  private restore(drawings: Drawing[]) {
    this.drawings = drawings;
    this.selectedId = null;
    this.hoverHit = null;
    this.emitDrawings();
    this.invalidate();
  }

  private record() {
    this.history.record(structuredClone(this.drawings));
  }

  private notifyHistory() {
    this.callbacks.onHistoryChange?.(this.history.canUndo, this.history.canRedo);
  }

  private styled<T extends Drawing>(d: T): T {
    const style = this.defaults[d.kind];
    return style ? { ...d, style: { ...style } } : d;
  }

  private commitDrawing(d: Drawing) {
    this.record();
    this.drawings.push(d);
    this.selectedId = d.id;
    this.emitDrawings();
  }

  hasDrawings() {
    return this.drawings.length > 0;
  }

  drawingCount() {
    return this.drawings.length;
  }

  addHorizontalLine(price: number) {
    this.commitDrawing(this.styled({ id: newId(), kind: 'hline', price }));
    this.invalidate();
  }

  deleteDrawing(id: string) {
    if (!this.drawings.some((d) => d.id === id)) {
      return;
    }
    this.record();
    this.drawings = this.drawings.filter((d) => d.id !== id);
    if (this.selectedId === id) {
      this.selectedId = null;
    }
    this.hoverHit = null;
    this.emitDrawings();
    this.invalidate();
  }

  autoScale(indicatorUid?: string) {
    const scale = indicatorUid ? this.subs.find((s) => s.ind.uid === indicatorUid)?.scale : this.main;
    if (scale) {
      scale.auto = true;
    }
    this.invalidate();
  }

  // The latest pre-market or after-hours price, shown on the price scale while those bars are not on the chart.
  setExtendedPrice(quote: { price: number; phase: ExtendedPhase; delayed: boolean } | null) {
    const was = this.extendedPrice;
    if (was === quote || (was && quote && was.price === quote.price && was.phase === quote.phase && was.delayed === quote.delayed)) {
      return;
    }
    this.extendedPrice = quote;
    this.invalidate();
  }

  // After each frame rather than on pointer moves, so a pan or zoom under a still mouse also moves the time it points at.
  private reportCrosshair() {
    if (!this.callbacks.onCrosshair || this.candles.length === 0) {
      return;
    }
    const h = this.hover;
    const time = h && h.x < this.plotW && h.y < this.plotH ? this.indexToTime(Math.round(this.time.index(h.x))) : null;
    if (time === this.reportedCrosshair) {
      return;
    }
    this.reportedCrosshair = time;
    this.callbacks.onCrosshair(time);
  }

  private viewRange() {
    return { from: this.indexToTime(this.time.index(0)), to: this.indexToTime(this.time.rightIndex) };
  }

  // Tells the host the time span shown, when it changed since last told (or always, with `force`).
  reportView(force = true) {
    if (this.candles.length === 0 || this.time.width === 0) {
      return;
    }
    const { from, to } = this.viewRange();
    if (!force && from === this.reportedView.from && to === this.reportedView.to) {
      return;
    }
    Object.assign(this.reportedView, { from, to });
    this.callbacks.onViewChange?.(from, to);
  }

  // Shows the span another chart shows. The span it ends up with counts as already reported, so charts following each
  // other don't echo it back; when bars can't get wide or narrow enough, it keeps the span's middle.
  showTimeRange(from: number, to: number) {
    if (this.candles.length === 0 || this.time.width === 0 || !(to > from)) {
      return;
    }
    const i0 = this.timeToIndex(from);
    const i1 = this.timeToIndex(to);
    const spacing = this.time.width / Math.max(1e-9, i1 - i0);
    this.time.barSpacing = clamp(spacing, this.time.minSpacing, this.time.maxSpacing);
    this.time.rightIndex = (i0 + i1) / 2 + this.time.width / this.time.barSpacing / 2;
    Object.assign(this.reportedView, this.viewRange());
    this.invalidate();
  }

  resetView() {
    this.time.barSpacing = this.chartType === 'footprint' ? FOOTPRINT_SPACING : 8;
    this.time.scrollToEnd(this.candles.length);
    this.main.auto = true;
    for (const s of this.subs) {
      s.scale.auto = true;
    }
    this.invalidate();
  }

  private indicators(): ActiveIndicator[] {
    return [...this.overlays, ...this.subs.map((s) => s.ind)];
  }

  private seriesRange(offset: number): [number, number] {
    const n = this.candles.length;
    const from = Math.floor(this.time.index(0)) - offset - 1;
    const to = Math.ceil(this.time.rightIndex) - offset + 1;
    return [Math.max(0, from), Math.min(n - 1, to)];
  }

  // The app's font changed, or finished loading: canvases only pick it up when redrawn.
  refreshFonts() {
    this.invalidate();
    this.invalidateOverlay();
  }

  private invalidate() {
    this.baseDirty = true;
    this.invalidateOverlay();
  }

  private invalidateOverlay() {
    if (this.frame) {
      return;
    }
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.baseDirty) {
        this.renderBase();
      }
      this.renderOverlay();
      if (this.selectedId !== this.reportedSelection) {
        this.reportedSelection = this.selectedId;
        this.callbacks.onSelectionChange?.(this.selectedId);
      }
      if (this.callbacks.onViewChange) {
        this.reportView(false);
      }
      this.reportCrosshair();
    });
  }

  private resize() {
    const rect = this.container.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.width = Math.max(0, Math.floor(rect.width));
    this.height = Math.max(0, Math.floor(rect.height));
    for (const c of [this.canvas, this.overlay]) {
      c.width = Math.round(this.width * this.dpr);
      c.height = Math.round(this.height * this.dpr);
      c.style.width = `${this.width}px`;
      c.style.height = `${this.height}px`;
    }
    // Resizing clears the canvas, so repaint synchronously to avoid a flash.
    this.render();
  }

  private render() {
    this.renderBase();
    this.renderOverlay();
  }

  private layout() {
    const { ctx } = this;
    ctx.font = FONT;
    const last = this.lastCandle();
    const sample = formatPrice(last ? last.close * 1.5 : 1000, this.precision);
    this.axisW = Math.ceil(Math.max(44, ctx.measureText(sample).width) + 20);
    this.plotW = Math.max(0, this.width - this.axisW);
    this.plotH = Math.max(0, this.height - TIME_AXIS_H);
    this.time.width = this.plotW;

    const subH = this.subs.length ? Math.min(160, Math.floor(this.plotH * 0.2)) : 0;
    const mainH = this.plotH - subH * this.subs.length;
    this.main.top = 0;
    this.main.height = mainH;
    this.subs.forEach((s, k) => {
      s.scale.top = mainH + k * subH;
      s.scale.height = subH;
    });
  }

  private autoscale(from: number, to: number) {
    const c = this.bars();
    if (this.main.auto) {
      const closeOnly = this.chartType === 'line' || this.chartType === 'area' || this.chartType === 'baseline';
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = from; i <= to; i++) {
        lo = Math.min(lo, closeOnly ? c[i].close : c[i].low);
        hi = Math.max(hi, closeOnly ? c[i].close : c[i].high);
      }
      for (const cmp of this.comparisons) {
        const base = this.comparisonBase(cmp, from);
        if (cmp.hidden || !Number.isFinite(base)) {
          continue;
        }
        for (let i = from; i <= to; i++) {
          const v = (this.main.base * cmp.closes[i]) / base;
          if (Number.isFinite(v)) {
            [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
          }
        }
      }
      for (const o of this.overlays) {
        if (o.runner.def.autoscale === false || o.inst.hidden) {
          continue;
        }
        o.runner.series.forEach((s, k) => {
          if (!this.styleOf(o, k).hidden) {
            [lo, hi] = extend(s, from, to, lo, hi);
          }
        });
      }
      this.main.fit(lo, hi);
    }
    for (const sub of this.subs) {
      if (!sub.scale.auto) {
        continue;
      }
      const fixed = sub.ind.runner.def.range;
      if (fixed) {
        sub.scale.fit(fixed[0], fixed[1]);
        continue;
      }
      let lo = Infinity;
      let hi = -Infinity;
      sub.ind.runner.series.forEach((s, k) => {
        if (this.styleOf(sub.ind, k).hidden) {
          return;
        }
        if (s.style === 'histogram') {
          [lo, hi] = [Math.min(lo, 0), Math.max(hi, 0)];
        }
        [lo, hi] = extend(s, from, to, lo, hi);
      });
      sub.scale.fit(lo, hi);
    }
  }

  private renderBase() {
    this.baseDirty = false;
    const { ctx, theme, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, this.width, this.height);
    if (this.width === 0 || this.height === 0) {
      return;
    }

    this.layout();
    const n = this.candles.length;
    if (n === 0) {
      ctx.fillStyle = theme.textMuted;
      ctx.font = FONT_BOLD;
      ctx.textAlign = 'center';
      ctx.fillText('Loading…', this.plotW / 2, this.plotH / 2);
      ctx.textAlign = 'left';
      this.legend.setHeader([{ text: this.title, color: theme.text }]);
      this.legend.setRows([]);
      return;
    }

    const [from, to] = this.time.visibleRange(n);
    this.main.base = this.bars()[from]?.close ?? 1;
    this.refreshComparisons();
    this.autoscale(from, to);
    this.renderCorner();

    this.drawExtendedHours(from, to);
    const timeTicks = this.timeTicks(from, to);
    this.timeLabels = timeTicks;
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const t of timeTicks) {
      ctx.moveTo(crisp(t.x), 0);
      ctx.lineTo(crisp(t.x), this.plotH);
    }
    ctx.stroke();

    const mainTicks = this.mainTicks();
    this.horizontalGrid(this.main, mainTicks.ticks);
    this.clip(this.main, () => {
      for (const o of this.overlays) {
        this.drawBackgrounds(o, this.main, from, to);
      }
      if (this.showVolume && !this.footprintShown()) {
        this.drawVolume(from, to);
      }
      this.drawPriceSeries(from, to);
      this.drawComparisons(from, to);
      for (const o of this.overlays) {
        this.drawIndicator(o, this.main);
      }
      this.drawLastPriceLine();
      this.drawAlertLines();
      this.drawTradeLines();
      this.drawEvents(from, to);
      this.drawDrawings();
    });

    const subTicks = this.subs.map((s) => {
      const t = priceTicks(s.scale.min, s.scale.max, s.scale.height);
      this.horizontalGrid(s.scale, t.ticks);
      this.clip(s.scale, () => {
        this.drawBackgrounds(s.ind, s.scale, from, to);
        this.drawIndicator(s.ind, s.scale);
      });
      return t;
    });

    ctx.strokeStyle = theme.border;
    ctx.beginPath();
    for (const s of this.subs) {
      ctx.moveTo(0, crisp(s.scale.top));
      ctx.lineTo(this.width, crisp(s.scale.top));
    }
    ctx.moveTo(crisp(this.plotW), 0);
    ctx.lineTo(crisp(this.plotW), this.plotH);
    ctx.moveTo(0, crisp(this.plotH));
    ctx.lineTo(this.width, crisp(this.plotH));
    ctx.stroke();

    this.priceLabels = [
      { scale: this.main, ...mainTicks },
      ...this.subs.map((s, k) => {
        const prec = stepPrecision(subTicks[k].step);
        return { scale: s.scale, ticks: subTicks[k].ticks, label: (p: number) => formatPrice(p, prec) };
      }),
    ];

    if (this.time.index(0) < HISTORY_THRESHOLD) {
      this.callbacks.onNeedHistory?.();
    }
  }

  private renderOverlay() {
    const ctx = this.overlayCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    const n = this.candles.length;
    if (this.width === 0 || this.height === 0 || n === 0) {
      return;
    }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this.keyIndex !== null) {
      const i = Math.min(this.keyIndex, n - 1);
      this.hover = { x: this.time.x(i), y: this.main.y(this.bars()[i].close) };
    }
    this.ctx = ctx;
    try {
      this.drawAxes();
      this.drawPickShade();
      this.drawSyncedTime();
      this.drawCrosshair();
    } finally {
      this.ctx = this.baseCtx;
    }
    this.updateLegend();
  }

  // Axis text sits on the overlay because labels next to the crosshair's tags are hidden while it moves.
  private drawAxes() {
    const { ctx, theme } = this;
    for (const p of this.priceLabels) {
      this.priceAxisLabels(p.scale, p.ticks, p.label);
    }
    ctx.fillStyle = theme.text;
    ctx.font = FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tag = this.crosshairTimeTag();
    for (const t of this.timeLabels) {
      if (tag && Math.abs(t.x - tag.x) < tag.w / 2 + 24) {
        continue;
      }
      ctx.fillText(t.label, t.x, this.plotH + TIME_AXIS_H / 2);
    }
    this.axisMarkers();
  }

  private clip(scale: PriceScale, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, scale.top, this.plotW, scale.height);
    ctx.clip();
    draw();
    ctx.restore();
  }

  private horizontalGrid(scale: PriceScale, ticks: number[]) {
    const { ctx } = this;
    ctx.strokeStyle = this.theme.grid;
    ctx.beginPath();
    for (const p of ticks) {
      const y = crisp(scale.y(p));
      ctx.moveTo(0, y);
      ctx.lineTo(this.plotW, y);
    }
    ctx.stroke();
  }

  private mainTicks(): { ticks: number[]; label: (p: number) => string } {
    const { min, max, height, mode, base } = this.main;
    if (mode === 'percent') {
      const pct = priceTicks((min / base - 1) * 100, (max / base - 1) * 100, height);
      const prec = stepPrecision(pct.step);
      return {
        ticks: pct.ticks.map((v) => base * (1 + v / 100)),
        label: (p) => `${formatPrice((p / base - 1) * 100, prec)}%`,
      };
    }
    const log = mode === 'log' ? logTicks(min, max, height) : null;
    if (log) {
      return { ticks: log, label: (p) => formatPrice(p, p >= 1 ? 0 : stepPrecision(p / 10)) };
    }
    const linear = priceTicks(min, max, height);
    const prec = stepPrecision(linear.step);
    return { ticks: linear.ticks, label: (p) => formatPrice(p, prec) };
  }

  private mainLabel(p: number) {
    if (this.main.mode !== 'percent') {
      return formatPrice(p, this.precision);
    }
    return `${formatPrice((p / this.main.base - 1) * 100, 2)}%`;
  }

  private renderCorner() {
    this.corner.style.minWidth = `${this.axisW}px`;
    this.corner.style.height = `${TIME_AXIS_H}px`;
    const key = `${this.main.mode}|${this.main.auto}`;
    if (key === this.cornerKey) {
      return;
    }
    this.cornerKey = key;
    for (const b of this.corner.querySelectorAll<HTMLElement>('[data-mode]:not([data-mode=eth])')) {
      const mode = b.dataset.mode;
      const on = mode === 'auto' ? this.main.auto : mode === this.main.mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }

  private priceAxisLabels(scale: PriceScale, ticks: number[], label: (p: number) => string) {
    const { ctx } = this;
    const avoid: number[] = [];
    const last = this.lastCandle();
    if (last && scale === this.main) {
      avoid.push(this.main.y(last.close));
    }
    if (this.extendedPrice && scale === this.main) {
      avoid.push(this.main.y(this.extendedPrice.price));
    }
    if (this.hover && this.hover.x < this.plotW && this.hover.y < this.plotH) {
      avoid.push(this.hover.y);
    }

    ctx.fillStyle = this.theme.text;
    ctx.font = FONT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const p of ticks) {
      const y = scale.y(p);
      if (y < scale.top + 8 || y > scale.top + scale.height - 8) {
        continue;
      }
      if (avoid.some((a) => Math.abs(a - y) < 14)) {
        continue;
      }
      ctx.fillText(label(p), this.plotW + 8, y);
    }
  }

  private timeTicks(from: number, to: number) {
    const step = chooseTimeStep(this.time.barSpacing, this.context.intervalMs);
    const out: { x: number; label: string }[] = [];
    const dayOf = (t: number) => Math.floor((t + this.zone.offset(t)) / DAY_MS);
    let prevKey = from > 0 ? timeBucket(this.candles[from - 1].time, step, this.zone) : NaN;
    // Markets that close overnight have no bar at midnight, so the first label of each new day carries the date.
    let labelDay = from > 0 ? dayOf(this.candles[from - 1].time) : NaN;
    let lastX = -Infinity;
    for (let i = from; i <= to; i++) {
      const t = this.candles[i].time;
      const key = timeBucket(t, step, this.zone);
      if (key !== prevKey) {
        const x = this.time.x(i);
        if (x - lastX >= 60 && x > 20 && x < this.plotW - 20) {
          const day = dayOf(t);
          out.push({ x, label: formatTimeTick(t, step, this.zone, day !== labelDay && !Number.isNaN(labelDay)) });
          labelDay = day;
          lastX = x;
        }
      }
      prevKey = key;
    }
    return out;
  }

  private drawVolume(from: number, to: number) {
    const { ctx, theme } = this;
    let max = 0;
    for (let i = from; i <= to; i++) {
      max = Math.max(max, this.candles[i].volume);
    }
    if (max <= 0) {
      return;
    }
    const bottom = this.main.top + this.main.height;
    const h = this.main.height * 0.18;
    const w = Math.max(1, Math.floor(this.time.barSpacing * 0.7));
    for (const up of [true, false]) {
      ctx.fillStyle = up ? theme.upVolume : theme.downVolume;
      for (let i = from; i <= to; i++) {
        const c = this.candles[i];
        if (c.close >= c.open !== up) {
          continue;
        }
        const vh = Math.max(1, (c.volume / max) * h);
        ctx.fillRect(Math.round(this.time.x(i) - w / 2), Math.round(bottom - vh), w, Math.ceil(vh));
      }
    }
  }

  private drawPriceSeries(from: number, to: number) {
    const type = this.chartType;
    if (type === 'line' || type === 'area' || type === 'baseline') {
      this.drawCloseLine(from, to);
    } else if (type === 'hollow') {
      this.drawHollow(from, to);
    } else if (type === 'kagi') {
      this.drawKagi(from, to);
    } else if (type === 'pnf') {
      this.drawPointFigure(from, to);
    } else if (type === 'footprint') {
      this.drawFootprint(from, to);
    } else {
      this.drawCandles(from, to);
    }
  }

  private drawKagi(from: number, to: number) {
    const { ctx, theme, main, time } = this;
    const c = this.candles;
    const segment = (thick: boolean, x1: number, y1: number, x2: number, y2: number) => {
      ctx.strokeStyle = thick ? theme.up : theme.down;
      ctx.lineWidth = thick ? 3 : 1.25;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };
    ctx.lineCap = 'square';
    for (let i = Math.max(0, from - 1); i <= to; i++) {
      const x = Math.round(time.x(i)) + 0.5;
      const yo = main.y(c[i].open);
      const yc = main.y(c[i].close);
      const thick = this.kagiThick[i];
      if (i > 0) {
        segment(thick, Math.round(time.x(i - 1)) + 0.5, yo, x, yo);
      }
      const at = this.kagiSwitch[i];
      if (Number.isNaN(at)) {
        segment(thick, x, yo, x, yc);
      } else {
        segment(thick, x, yo, x, main.y(at));
        segment(!thick, x, main.y(at), x, yc);
      }
    }
    ctx.lineCap = 'butt';
    ctx.lineWidth = 1;
  }

  // X boxes up, O boxes down. Boxes too small to draw as marks fill the column instead.
  private drawPointFigure(from: number, to: number) {
    const { ctx, theme, main, time } = this;
    const c = this.candles;
    const b = this.boxSize;
    if (!(b > 0)) {
      return this.drawCandles(from, to);
    }
    const boxH = Math.abs(main.y(b) - main.y(0)) || Math.abs(main.y(c[from].close + b) - main.y(c[from].close));
    const w = Math.max(2, time.barSpacing * 0.8);
    const top = main.top;
    const bottom = main.top + main.height;
    ctx.lineWidth = 1.5;
    for (let i = from; i <= to; i++) {
      const k = c[i];
      const up = k.close > k.open;
      const x = time.x(i);
      ctx.strokeStyle = ctx.fillStyle = up ? theme.up : theme.down;
      const lo = Math.round(Math.min(k.open, k.close) / b);
      const hi = Math.round(Math.max(k.open, k.close) / b);
      const h = Math.abs(main.y((lo + 1) * b) - main.y(lo * b)) || boxH;
      if (h < 5 || w < 5) {
        const y1 = main.y(hi * b);
        ctx.fillRect(x - w / 2, y1, w, Math.max(1, main.y(lo * b) - y1));
        continue;
      }
      ctx.beginPath();
      for (let j = lo; j < hi; j++) {
        const yTop = main.y((j + 1) * b);
        const yBottom = main.y(j * b);
        if (yBottom < top || yTop > bottom) {
          continue;
        }
        const cy = (yTop + yBottom) / 2;
        const rx = Math.min(w, h) * 0.38;
        if (up) {
          ctx.moveTo(x - rx, cy - rx);
          ctx.lineTo(x + rx, cy + rx);
          ctx.moveTo(x + rx, cy - rx);
          ctx.lineTo(x - rx, cy + rx);
        } else {
          ctx.moveTo(x + rx, cy);
          ctx.arc(x, cy, rx, 0, Math.PI * 2);
        }
      }
      ctx.stroke();
    }
    ctx.lineWidth = 1;
  }

  private closePath(from: number, to: number) {
    const path = new Path2D();
    const c = this.bars();
    for (let i = from; i <= to; i++) {
      if (i === from) {
        path.moveTo(this.time.x(i), this.main.y(c[i].close));
      } else {
        path.lineTo(this.time.x(i), this.main.y(c[i].close));
      }
    }
    return path;
  }

  private drawCloseLine(from: number, to: number) {
    const { ctx, theme, main, time } = this;
    const line = this.closePath(from, to);
    const bottom = main.top + main.height;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    if (this.chartType === 'baseline') {
      const by = main.y(this.bars()[from].close);
      const area = new Path2D(line);
      area.lineTo(time.x(to), by);
      area.lineTo(time.x(from), by);
      area.closePath();
      for (const [top, height, color] of [
        [main.top, by - main.top, theme.up],
        [by, bottom - by, theme.down],
      ] as const) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, top, this.plotW, height);
        ctx.clip();
        ctx.fillStyle = withAlpha(color, 0.15);
        ctx.fill(area);
        ctx.strokeStyle = color;
        ctx.stroke(line);
        ctx.restore();
      }
      ctx.lineWidth = 1;
      ctx.strokeStyle = theme.levels;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(0, crisp(by));
      ctx.lineTo(this.plotW, crisp(by));
      ctx.stroke();
      ctx.setLineDash([]);
      return;
    }
    if (this.chartType === 'area') {
      const area = new Path2D(line);
      area.lineTo(time.x(to), bottom);
      area.lineTo(time.x(from), bottom);
      area.closePath();
      const grad = ctx.createLinearGradient(0, main.top, 0, bottom);
      grad.addColorStop(0, theme.areaTop);
      grad.addColorStop(1, theme.areaBottom);
      ctx.fillStyle = grad;
      ctx.fill(area);
    }
    ctx.strokeStyle = theme.line;
    ctx.stroke(line);
    ctx.lineWidth = 1;
  }

  private bodyWidth() {
    const w = Math.max(1, Math.floor(this.time.barSpacing * 0.72));
    return w > 2 && w % 2 === 0 ? w - 1 : w; // odd width keeps the wick centered
  }

  // Whether bars are wide enough for the footprint's cells, which then replace the volume histogram.
  private footprintShown() {
    const fp = this.footprint;
    return this.chartType === 'footprint' && !!footprintKit && !!fp && fp.step > 0 && this.time.barSpacing >= footprintKit.MIN_SPACING;
  }

  private drawFootprint(from: number, to: number) {
    const fp = this.footprint;
    const wide = this.footprintShown();
    if (wide) {
      footprintKit!.drawFootprints(this.ctx, fp!, this.candles, from, to, this.time, this.main, this.theme);
    }
    this.drawCandles(from, to, wide ? fp : null);
    const note = this.footprintNote || (wide || !fp ? '' : 'Zoom in to see the volume at each price');
    if (note) {
      const { ctx } = this;
      ctx.font = FONT;
      ctx.fillStyle = this.theme.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(note, 8, this.main.top + this.main.height - 6);
    }
  }

  // `skip` leaves out the bars a footprint has already drawn.
  private drawCandles(from: number, to: number, skip: Footprint | null = null) {
    const { ctx, theme, main, time } = this;
    const c = this.bars();
    const bodyW = this.bodyWidth();
    const tick = Math.max(1, Math.floor(time.barSpacing * 0.35));
    const tint = skip ? null : this.barTint();
    const draw = (i: number) => {
      const k = c[i];
      const x = Math.round(time.x(i));
      const yh = Math.round(main.y(k.high));
      const yl = Math.round(main.y(k.low));
      const yo = Math.round(main.y(k.open));
      const yc = Math.round(main.y(k.close));
      ctx.fillRect(x, yh, 1, Math.max(1, yl - yh));
      if (this.chartType === 'bars') {
        ctx.fillRect(x - tick, yo, tick, 1);
        ctx.fillRect(x + 1, yc, tick, 1);
      } else {
        ctx.fillRect(x - (bodyW - 1) / 2, Math.min(yo, yc), bodyW, Math.max(1, Math.abs(yc - yo)));
      }
    };
    for (const up of [true, false]) {
      ctx.fillStyle = up ? theme.up : theme.down;
      for (let i = from; i <= to; i++) {
        if (c[i].close >= c[i].open === up && !tint?.[i] && !(skip && c[i].time > skip.from && skip.bars.has(c[i].time))) {
          draw(i);
        }
      }
    }
    if (tint) {
      this.byColor(tint, from, to, draw);
    }
  }

  private drawHollow(from: number, to: number) {
    const { ctx, theme, main, time } = this;
    const c = this.candles;
    const bodyW = this.bodyWidth();
    const tint = this.barTint();
    const draw = (i: number) => {
      const k = c[i];
      const x = Math.round(time.x(i));
      const top = Math.round(main.y(Math.max(k.open, k.close)));
      const bottom = Math.max(top + 1, Math.round(main.y(Math.min(k.open, k.close))));
      ctx.fillRect(x, Math.round(main.y(k.high)), 1, Math.max(0, top - Math.round(main.y(k.high))));
      ctx.fillRect(x, bottom, 1, Math.max(0, Math.round(main.y(k.low)) - bottom));
      const left = x - (bodyW - 1) / 2;
      if (k.close < k.open || bodyW < 3) {
        ctx.fillRect(left, top, bodyW, bottom - top);
      } else {
        ctx.strokeRect(left + 0.5, top + 0.5, bodyW - 1, Math.max(1, bottom - top - 1));
      }
    };
    for (const up of [true, false]) {
      const color = up ? theme.up : theme.down;
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      for (let i = from; i <= to; i++) {
        if (c[i].close >= (c[i - 1]?.close ?? c[i].open) === up && !tint?.[i]) {
          draw(i);
        }
      }
    }
    if (tint) {
      this.byColor(tint, from, to, draw);
    }
  }

  // Colours an indicator gives the price bars (Pine's barcolor), from the last visible one that sets any.
  private barTint() {
    let tint: (string | undefined)[] | null = null;
    for (const a of this.indicators()) {
      const k = a.runner.def.barColors;
      if (k !== undefined && !a.inst.hidden) {
        tint = a.runner.series[k]?.colors ?? tint;
      }
    }
    return tint;
  }

  // Draws every visible bar that has a colour, setting each distinct colour once rather than once per bar.
  private byColor(colors: (string | undefined)[], from: number, to: number, draw: (i: number) => void) {
    const { ctx } = this;
    const done = new Set<string>();
    for (let i = from; i <= to; i++) {
      const color = colors[i];
      if (!color || done.has(color)) {
        continue;
      }
      done.add(color);
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      for (let j = i; j <= to; j++) {
        if (colors[j] === color) {
          draw(j);
        }
      }
    }
  }

  private drawBackgrounds(active: ActiveIndicator, scale: PriceScale, from: number, to: number) {
    const { def, series } = active.runner;
    if (active.inst.hidden || !def.backgrounds) {
      return;
    }
    const { ctx, time } = this;
    const w = time.barSpacing;
    for (const k of def.backgrounds) {
      const colors = series[k]?.colors;
      if (colors && !active.inst.styles?.[k]?.hidden) {
        this.byColor(colors, from, to, (i) => ctx.fillRect(time.x(i) - w / 2, scale.top, w, scale.height));
      }
    }
  }

  private drawIndicator(active: ActiveIndicator, scale: PriceScale) {
    const { ctx } = this;
    const { def, series } = active.runner;
    if (active.inst.hidden) {
      return;
    }
    if (def.profile) {
      this.drawProfile(active);
      return;
    }

    for (const f of def.fills ?? []) {
      // Only series the user hid stop a fill: scripts often fill between plots they don't draw themselves.
      if (active.inst.styles?.[f.a]?.hidden || active.inst.styles?.[f.b]?.hidden) {
        continue;
      }
      if (f.colors === undefined) {
        this.drawFill(series[f.a], series[f.b], f, scale);
      } else {
        this.drawColoredFill(series[f.a], series[f.b], series[f.colors]?.colors, scale);
      }
    }

    if (def.levels) {
      ctx.strokeStyle = this.theme.levels;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      for (const l of def.levels) {
        ctx.moveTo(0, crisp(scale.y(l)));
        ctx.lineTo(this.plotW, crisp(scale.y(l)));
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    series.forEach((s, k) => {
      const style = this.styleOf(active, k);
      if (style.hidden) {
        return;
      }
      if (s.style === 'histogram') {
        this.drawHistogram(s, scale, style.color);
      } else if (s.style === 'dots') {
        this.drawDots(s, scale, style.color);
      } else if (s.style === 'area') {
        this.drawArea(s, scale, style.color);
        this.drawLine(s, scale, style.color, style.width);
      } else {
        this.drawLine(s, scale, style.color, style.width);
      }
    });
    const [from, to] = this.seriesRange(0);
    this.drawRays(active.runner.rays, scale, to);
    this.drawMarkers(active.runner.markers, scale, from, to);
    this.drawMarkers(active.runner.tipMarkers, scale, from, to);
    const drawings = active.runner.drawings;
    if (drawings) {
      this.drawScriptDrawings(drawings, scale);
    }
  }

  // Where a script's x lands on the bar axis: a bar index as it is, a time by finding its bar, past the last bar by
  // counting intervals forward.
  private scriptX(x: number, xloc: 'bar' | 'time') {
    if (xloc === 'bar') {
      return x;
    }
    const c = this.candles;
    const n = c.length;
    if (n === 0 || !Number.isFinite(x)) {
      return NaN;
    }
    if (x >= c[n - 1].time) {
      return n - 1 + (x - c[n - 1].time) / this.context.intervalMs;
    }
    if (x <= c[0].time) {
      return (x - c[0].time) / this.context.intervalMs;
    }
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (c[mid].time <= x) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return lo + (x - c[lo].time) / (c[hi].time - c[lo].time);
  }

  private dash(style: ScriptLine['style'], width: number) {
    this.ctx.setLineDash(style === 'dashed' ? [6 * width, 4 * width] : style === 'dotted' ? [width, 2 * width] : []);
  }

  private drawScriptDrawings(drawings: ScriptDrawings, scale: PriceScale) {
    const { ctx } = this;
    for (const { shape } of drawings.boxes) {
      this.drawScriptBox(shape, scale);
    }
    ctx.lineCap = 'butt';
    for (const { shape } of drawings.lines) {
      this.drawScriptLine(shape, scale);
    }
    ctx.setLineDash([]);
    for (const { shape } of drawings.labels) {
      this.drawScriptLabel(shape, scale);
    }
    for (const { shape } of drawings.tables) {
      this.drawScriptTable(shape, scale);
    }
  }

  // A table pinned to one of nine places in its pane, each column as wide as its widest text.
  private drawScriptTable(t: ScriptTable, scale: PriceScale) {
    const { ctx } = this;
    const padX = 6;
    const padY = 4;
    const widths = new Array<number>(t.columns).fill(0);
    const heights = new Array<number>(t.rows).fill(0);
    const covered = new Set<number>();
    const spans = new Map<number, { c1: number; r1: number }>();
    for (const m of t.merges) {
      spans.set(m.r0 * t.columns + m.c0, { c1: m.c1, r1: m.r1 });
      for (let r = m.r0; r <= m.r1; r++) {
        for (let c = m.c0; c <= m.c1; c++) {
          if (r !== m.r0 || c !== m.c0) {
            covered.add(r * t.columns + c);
          }
        }
      }
    }
    t.cells.forEach((cell, k) => {
      if (!cell || covered.has(k) || spans.has(k)) {
        return;
      }
      ctx.font = `${LABEL_SIZES[cell.size]}px ${FONT_FAMILY}`;
      const lines = cell.text.split('\n');
      const w = lines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 0);
      const c = k % t.columns;
      const r = Math.floor(k / t.columns);
      widths[c] = Math.max(widths[c], w + 2 * padX);
      heights[r] = Math.max(heights[r], lines.length * (LABEL_SIZES[cell.size] + 3) + 2 * padY - 3);
    });
    const width = widths.reduce((a, b) => a + b, 0);
    const height = heights.reduce((a, b) => a + b, 0);
    if (width === 0 || height === 0) {
      return;
    }
    const margin = 8;
    const [v, h] = t.position.split('_');
    const left = h === 'left' ? margin : h === 'right' ? this.plotW - width - margin : (this.plotW - width) / 2;
    const top = v === 'top' ? scale.top + margin : v === 'bottom' ? scale.top + scale.height - height - margin : scale.top + (scale.height - height) / 2;
    if (t.bgColor) {
      ctx.fillStyle = t.bgColor;
      ctx.fillRect(left, top, width, height);
    }
    const colX = (c: number) => left + widths.slice(0, c).reduce((a, b) => a + b, 0);
    const rowY = (r: number) => top + heights.slice(0, r).reduce((a, b) => a + b, 0);
    t.cells.forEach((cell, k) => {
      if (!cell || covered.has(k)) {
        return;
      }
      const c = k % t.columns;
      const r = Math.floor(k / t.columns);
      const span = spans.get(k);
      const x0 = colX(c);
      const y0 = rowY(r);
      const x1 = span ? colX(Math.min(span.c1, t.columns - 1) + 1) : x0 + widths[c];
      const y1 = span ? rowY(Math.min(span.r1, t.rows - 1) + 1) : y0 + heights[r];
      if (cell.bgColor) {
        ctx.fillStyle = cell.bgColor;
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      }
      if (t.borderColor && t.borderWidth > 0) {
        ctx.strokeStyle = t.borderColor;
        ctx.lineWidth = t.borderWidth;
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      }
      if (!cell.textColor || !cell.text) {
        return;
      }
      const size = LABEL_SIZES[cell.size];
      ctx.font = `${size}px ${FONT_FAMILY}`;
      ctx.fillStyle = cell.textColor;
      ctx.textAlign = cell.halign;
      ctx.textBaseline = 'top';
      const lines = cell.text.split('\n');
      const blockH = lines.length * (size + 3) - 3;
      const ty = cell.valign === 'top' ? y0 + padY : cell.valign === 'bottom' ? y1 - padY - blockH : (y0 + y1 - blockH) / 2;
      const tx = cell.halign === 'left' ? x0 + padX : cell.halign === 'right' ? x1 - padX : (x0 + x1) / 2;
      lines.forEach((l, i) => ctx.fillText(l, tx, ty + i * (size + 3)));
    });
    if (t.frameColor && t.frameWidth > 0) {
      ctx.strokeStyle = t.frameColor;
      ctx.lineWidth = t.frameWidth;
      ctx.strokeRect(left, top, width, height);
    }
  }

  private drawScriptBox(b: ScriptBox, scale: PriceScale) {
    const { ctx, time } = this;
    const l = this.scriptX(b.left, b.xloc);
    const r = this.scriptX(b.right, b.xloc);
    if (!(Number.isFinite(l) && Number.isFinite(r) && Number.isFinite(b.top) && Number.isFinite(b.bottom))) {
      return;
    }
    const x0 = b.extend === 'left' || b.extend === 'both' ? 0 : time.x(Math.min(l, r));
    const x1 = b.extend === 'right' || b.extend === 'both' ? this.plotW : time.x(Math.max(l, r));
    const y0 = scale.y(Math.max(b.top, b.bottom));
    const y1 = scale.y(Math.min(b.top, b.bottom));
    if (b.bgColor) {
      ctx.fillStyle = b.bgColor;
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
    if (b.borderColor && b.borderWidth > 0) {
      ctx.strokeStyle = b.borderColor;
      ctx.lineWidth = b.borderWidth;
      this.dash(b.borderStyle, b.borderWidth);
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.setLineDash([]);
    }
    if (b.text && b.textColor) {
      ctx.font = `${LABEL_SIZES[b.textSize]}px ${FONT_FAMILY}`;
      ctx.fillStyle = b.textColor;
      ctx.textAlign = b.halign;
      ctx.textBaseline = b.valign === 'top' ? 'top' : b.valign === 'bottom' ? 'bottom' : 'middle';
      const tx = b.halign === 'left' ? x0 + 4 : b.halign === 'right' ? x1 - 4 : (x0 + x1) / 2;
      const ty = b.valign === 'top' ? y0 + 3 : b.valign === 'bottom' ? y1 - 3 : (y0 + y1) / 2;
      ctx.fillText(b.text, tx, ty);
    }
  }

  private drawScriptLine(l: ScriptLine, scale: PriceScale) {
    const { ctx, time } = this;
    if (!l.color) {
      return;
    }
    const i1 = this.scriptX(l.x1, l.xloc);
    const i2 = this.scriptX(l.x2, l.xloc);
    if (!(Number.isFinite(i1) && Number.isFinite(i2) && Number.isFinite(l.y1) && Number.isFinite(l.y2))) {
      return;
    }
    let ax = time.x(i1);
    let ay = scale.y(l.y1);
    let bx = time.x(i2);
    let by = scale.y(l.y2);
    if (l.extend !== 'none' && ax !== bx) {
      const slope = (by - ay) / (bx - ax);
      const [lx, ly, rx, ry] = ax < bx ? [ax, ay, bx, by] : [bx, by, ax, ay];
      const left = l.extend === 'left' || l.extend === 'both';
      const right = l.extend === 'right' || l.extend === 'both';
      [ax, ay] = left ? [0, ly - slope * lx] : [lx, ly];
      [bx, by] = right ? [this.plotW, ry + slope * (this.plotW - rx)] : [rx, ry];
    } else if (l.extend !== 'none') {
      [ay, by] = [0, this.plotH];
    }
    ctx.strokeStyle = l.color;
    ctx.lineWidth = l.width;
    this.dash(l.style, l.width);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    if (l.style.startsWith('arrow')) {
      ctx.setLineDash([]);
      ctx.fillStyle = l.color;
      if (l.style !== 'arrow_left') {
        this.arrowHead(ax, ay, bx, by, l.width);
      }
      if (l.style !== 'arrow_right') {
        this.arrowHead(bx, by, ax, ay, l.width);
      }
    }
  }

  private arrowHead(fromX: number, fromY: number, x: number, y: number, width: number) {
    const { ctx } = this;
    const angle = Math.atan2(y - fromY, x - fromX);
    const size = 5 + width * 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - size * Math.cos(angle - 0.45), y - size * Math.sin(angle - 0.45));
    ctx.lineTo(x - size * Math.cos(angle + 0.45), y - size * Math.sin(angle + 0.45));
    ctx.closePath();
    ctx.fill();
  }

  private drawScriptLabel(l: ScriptLabel, scale: PriceScale) {
    const { ctx, time } = this;
    const i = this.scriptX(l.x, l.xloc);
    if (!Number.isFinite(i)) {
      return;
    }
    const bar = this.candles[Math.round(i)];
    const price = l.yloc === 'abovebar' ? bar?.high : l.yloc === 'belowbar' ? bar?.low : l.y;
    if (price === undefined || !Number.isFinite(price)) {
      return;
    }
    const x = time.x(i);
    const y = scale.y(price);
    const fontSize = LABEL_SIZES[l.size];
    ctx.font = `${fontSize}px ${FONT_FAMILY}`;
    const lines = l.text ? l.text.split('\n') : [];
    const textW = lines.reduce((w, t) => Math.max(w, ctx.measureText(t).width), 0);
    const lineH = fontSize + 3;
    const style = l.style;
    const bubble = style.startsWith('label_');
    if (!bubble && style !== 'none' && style !== 'text_outline' && l.color) {
      this.drawLabelShape(style, x, y, fontSize, l.color);
    }
    if (lines.length === 0) {
      return;
    }
    const padX = 6;
    const padY = 3;
    const w = textW + padX * 2;
    const h = lines.length * lineH + padY * 2 - 3;
    const pointer = bubble && style !== 'label_center' && l.color ? 5 : 0;
    // Where the box's top-left corner sits relative to the point it labels.
    let bx = x - w / 2;
    let byTop = y - h / 2;
    if (style === 'label_down' || style === 'arrowdown' || style === 'triangledown' || style === 'flag' || style === 'xcross' || style === 'cross' || style === 'circle' || style === 'square' || style === 'diamond') {
      byTop = y - h - pointer - (bubble ? 0 : fontSize);
    } else if (style === 'label_up' || style === 'arrowup' || style === 'triangleup') {
      byTop = y + pointer + (bubble ? 0 : fontSize);
    } else if (style === 'label_left') {
      bx = x + pointer;
    } else if (style === 'label_right') {
      bx = x - w - pointer;
    } else if (style === 'label_lower_left') {
      [bx, byTop] = [x + pointer, y];
    } else if (style === 'label_lower_right') {
      [bx, byTop] = [x - w - pointer, y];
    } else if (style === 'label_upper_left') {
      [bx, byTop] = [x + pointer, y - h];
    } else if (style === 'label_upper_right') {
      [bx, byTop] = [x - w - pointer, y - h];
    }
    if (bubble && l.color) {
      ctx.fillStyle = l.color;
      ctx.beginPath();
      ctx.roundRect(bx, byTop, w, h, 3);
      if (style === 'label_down') {
        ctx.moveTo(x - 5, byTop + h), ctx.lineTo(x, y), ctx.lineTo(x + 5, byTop + h);
      } else if (style === 'label_up') {
        ctx.moveTo(x - 5, byTop), ctx.lineTo(x, y), ctx.lineTo(x + 5, byTop);
      } else if (style === 'label_left') {
        ctx.moveTo(bx, y - 5), ctx.lineTo(x, y), ctx.lineTo(bx, y + 5);
      } else if (style === 'label_right') {
        ctx.moveTo(bx + w, y - 5), ctx.lineTo(x, y), ctx.lineTo(bx + w, y + 5);
      }
      ctx.fill();
    }
    if (!l.textColor) {
      return;
    }
    ctx.fillStyle = l.textColor;
    ctx.textBaseline = 'top';
    ctx.textAlign = l.align;
    const tx = l.align === 'left' ? bx + padX : l.align === 'right' ? bx + w - padX : bx + w / 2;
    if (style === 'text_outline') {
      ctx.strokeStyle = this.theme.background;
      ctx.lineWidth = 3;
      lines.forEach((t, k) => ctx.strokeText(t, tx, byTop + padY + k * lineH));
    }
    lines.forEach((t, k) => ctx.fillText(t, tx, byTop + padY + k * lineH));
  }

  private drawLabelShape(style: string, x: number, y: number, size: number, color: string) {
    const { ctx } = this;
    const r = size * 0.45;
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (style === 'circle') {
      ctx.arc(x, y, r, 0, 2 * Math.PI);
    } else if (style === 'square') {
      ctx.rect(x - r, y - r, 2 * r, 2 * r);
    } else if (style === 'diamond') {
      ctx.moveTo(x, y - r), ctx.lineTo(x + r, y), ctx.lineTo(x, y + r), ctx.lineTo(x - r, y);
    } else if (style === 'triangleup' || style === 'arrowup') {
      ctx.moveTo(x, y - r), ctx.lineTo(x + r, y + r), ctx.lineTo(x - r, y + r);
    } else if (style === 'triangledown' || style === 'arrowdown' || style === 'flag') {
      ctx.moveTo(x, y + r), ctx.lineTo(x + r, y - r), ctx.lineTo(x - r, y - r);
    } else {
      ctx.moveTo(x - r, y - r), ctx.lineTo(x + r, y + r), ctx.moveTo(x + r, y - r), ctx.lineTo(x - r, y + r);
      ctx.stroke();
      return;
    }
    ctx.closePath();
    ctx.fill();
  }

  private profileFor(a: ActiveIndicator) {
    const n = this.candles.length;
    if (n === 0) {
      return null;
    }
    const [from, to] = this.time.visibleRange(n);
    const last = this.candles[n - 1];
    const { rows, valueArea } = a.runner.params;
    const key = `${from}|${to}|${n}|${last.close}|${last.volume}|${rows}|${valueArea}`;
    const cached = this.profiles.get(a.uid);
    if (cached?.key === key) {
      return cached.profile;
    }
    const profile = volumeProfile(this.candles, from, to, rows, valueArea);
    this.profiles.set(a.uid, { key, profile });
    return profile;
  }

  private drawProfile(a: ActiveIndicator) {
    const p = this.profileFor(a);
    if (!p) {
      return;
    }
    const { ctx, main, theme } = this;
    const width = (this.plotW * a.runner.params.width) / 100;
    let max = 0;
    for (let r = 0; r < p.up.length; r++) {
      max = Math.max(max, p.up[r] + p.down[r]);
    }
    if (!(max > 0)) {
      return;
    }
    const colors = [withAlpha(theme.up, 0.2), withAlpha(theme.down, 0.2), withAlpha(theme.up, 0.45), withAlpha(theme.down, 0.45)];
    for (let r = 0; r < p.up.length; r++) {
      const top = main.y(p.low + (r + 1) * p.step);
      const height = main.y(p.low + r * p.step) - top;
      const h = Math.max(1, height > 3 ? height - 1 : height);
      const value = r >= p.valueLow && r <= p.valueHigh ? 2 : 0;
      const upW = (width * p.up[r]) / max;
      const downW = (width * p.down[r]) / max;
      const x = this.plotW - upW - downW;
      ctx.fillStyle = colors[value];
      ctx.fillRect(x, top, upW, h);
      ctx.fillStyle = colors[value + 1];
      ctx.fillRect(x + upW, top, downW, h);
    }
    const y = Math.round(main.y(p.low + (p.poc + 0.5) * p.step));
    ctx.strokeStyle = theme.alert;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(this.plotW, y);
    ctx.stroke();
    ctx.lineWidth = 1;
  }

  private drawFill(a: RunnerSeries, b: RunnerSeries, fill: Fill, scale: PriceScale) {
    const { ctx } = this;
    const off = a.offset ?? 0;
    const [from, to] = this.seriesRange(off);
    const above = new Path2D();
    const below = new Path2D();
    const av = a.values;
    const bv = b.values;
    this.eachRun(
      from,
      to,
      (i) => {
        if (!spans(av, bv, i)) {
          return null;
        }
        return fill.colorBelow && av[i] < bv[i] ? below : above;
      },
      (path, start, end) => this.band(path, av, bv, start, end, off, scale),
    );
    ctx.fillStyle = fill.color;
    ctx.fill(above);
    if (fill.colorBelow) {
      ctx.fillStyle = fill.colorBelow;
      ctx.fill(below);
    }
  }

  // One path per colour, so a fill that changes colour bar by bar still costs one fill() call per colour.
  private drawColoredFill(a: RunnerSeries, b: RunnerSeries, colors: (string | undefined)[] | undefined, scale: PriceScale) {
    if (!colors) {
      return;
    }
    const { ctx } = this;
    const off = a.offset ?? 0;
    const [from, to] = this.seriesRange(off);
    const paths = new Map<string, Path2D>();
    const av = a.values;
    const bv = b.values;
    this.eachRun(
      from,
      to,
      (i) => {
        const color = colors[i + 1];
        if (!color || !spans(av, bv, i)) {
          return null;
        }
        let path = paths.get(color);
        if (!path) {
          paths.set(color, (path = new Path2D()));
        }
        return path;
      },
      (path, start, end) => this.band(path, av, bv, start, end, off, scale),
    );
    for (const [color, path] of paths) {
      ctx.fillStyle = color;
      ctx.fill(path);
    }
  }

  // Walks the segments between neighbouring bars and hands over each stretch that goes to the same path, so a fill is
  // one polygon per stretch rather than one shape per bar; thousands of sub-pixel shapes are slow to rasterise.
  private eachRun(
    from: number,
    to: number,
    pathOf: (i: number) => Path2D | null,
    draw: (path: Path2D, start: number, end: number) => void,
  ) {
    let start = from;
    let current: Path2D | null = null;
    for (let i = from; i <= to; i++) {
      const path = i < to ? pathOf(i) : null;
      if (path === current) {
        continue;
      }
      if (current) {
        draw(current, start, i);
      }
      current = path;
      start = i;
    }
  }

  private band(path: Path2D, a: number[], b: number[], start: number, end: number, off: number, scale: PriceScale) {
    const { time } = this;
    path.moveTo(time.x(start + off), scale.y(a[start]));
    for (let i = start + 1; i <= end; i++) {
      path.lineTo(time.x(i + off), scale.y(a[i]));
    }
    for (let i = end; i >= start; i--) {
      path.lineTo(time.x(i + off), scale.y(b[i]));
    }
    path.closePath();
  }

  private drawRays(rays: Ray[], scale: PriceScale, to: number) {
    const { ctx } = this;
    ctx.setLineDash([6, 4]);
    for (const r of rays) {
      if (r.index > to) {
        continue;
      }
      const y = crisp(scale.y(r.price));
      ctx.strokeStyle = r.color;
      ctx.beginPath();
      ctx.moveTo(Math.max(0, this.time.x(r.index)), y);
      ctx.lineTo(this.plotW, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  private drawMarkers(markers: Marker[], scale: PriceScale, from: number, to: number) {
    const { ctx, time } = this;
    const size = Math.max(3, Math.min(6, time.barSpacing * 0.45));
    const showText = time.barSpacing >= 3;
    ctx.font = FONT;
    ctx.textAlign = 'center';
    for (const m of markers) {
      if (m.index < from || m.index > to) {
        continue;
      }
      const x = time.x(m.index);
      const dir = m.position === 'above' ? -1 : 1;
      ctx.fillStyle = m.color;
      ctx.beginPath();
      if (m.dot) {
        ctx.arc(x, scale.y(m.price), size * 0.6, 0, 2 * Math.PI);
        ctx.fill();
        continue;
      }
      const tip = scale.y(m.price) + dir * 6;
      // A marker with text is a label pointing at its price (Buy, Sell); one without, a small triangle.
      if (m.text && showText) {
        const w = ctx.measureText(m.text).width + 10;
        const h = 17;
        const top = dir > 0 ? tip + 4 : tip - 4 - h;
        ctx.moveTo(x, tip);
        ctx.lineTo(x + 4, tip + dir * 4);
        ctx.lineTo(x - 4, tip + dir * 4);
        ctx.closePath();
        ctx.roundRect(x - w / 2, top, w, h, 3);
        ctx.fill();
        ctx.fillStyle = inkOn(toHexColor(m.color));
        ctx.textBaseline = 'middle';
        ctx.fillText(m.text, x, top + h / 2 + 0.5);
        continue;
      }
      const base = tip + dir * size * 1.6;
      ctx.moveTo(x, tip);
      ctx.lineTo(x - size, base);
      ctx.lineTo(x + size, base);
      ctx.closePath();
      ctx.fill();
    }
  }

  private drawLine(s: RunnerSeries, scale: PriceScale, override: string | undefined, width: number) {
    const { ctx, time } = this;
    const off = s.offset ?? 0;
    const [from, to] = this.seriesRange(off);
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    let color = override ?? s.colors?.[from] ?? s.color;
    ctx.strokeStyle = color;
    ctx.beginPath();
    let pen = false;
    for (let i = from; i <= to; i++) {
      const v = s.values[i];
      if (!Number.isFinite(v)) {
        pen = false;
        continue;
      }
      const x = time.x(i + off);
      const y = scale.y(v);
      const c = override ?? s.colors?.[i] ?? s.color;
      if (pen && c !== color) {
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.strokeStyle = color = c;
        ctx.beginPath();
        ctx.moveTo(x, y);
        continue;
      }
      // Stepped series break at each change instead of drawing a connecting jump.
      if (pen && !(s.stepped && v !== s.values[i - 1])) {
        ctx.lineTo(x, y);
      } else {
        ctx.moveTo(x, y);
      }
      pen = true;
    }
    ctx.stroke();
    ctx.lineWidth = 1;
  }

  private drawHistogram(s: RunnerSeries, scale: PriceScale, override: string | undefined) {
    const { ctx, time } = this;
    const off = s.offset ?? 0;
    const [from, to] = this.seriesRange(off);
    const w = Math.max(1, Math.floor(time.barSpacing * 0.6));
    const y0 = scale.y(s.base ?? 0);
    for (let i = from; i <= to; i++) {
      const v = s.values[i];
      if (!Number.isFinite(v)) {
        continue;
      }
      const y = scale.y(v);
      ctx.fillStyle = override ?? s.colors?.[i] ?? s.color;
      ctx.fillRect(Math.round(time.x(i + off) - w / 2), Math.min(y, y0), w, Math.max(1, Math.abs(y - y0)));
    }
  }

  // The area between the line and its base, one path per colour; gaps in the series end a stretch.
  private drawArea(s: RunnerSeries, scale: PriceScale, override: string | undefined) {
    const { ctx, time } = this;
    const off = s.offset ?? 0;
    const [from, to] = this.seriesRange(off);
    const y0 = scale.y(s.base ?? 0);
    const paths = new Map<string, Path2D>();
    const v = s.values;
    this.eachRun(
      from,
      to,
      (i) => {
        if (!Number.isFinite(v[i]) || !Number.isFinite(v[i + 1])) {
          return null;
        }
        const color = override ?? s.colors?.[i + 1] ?? s.color;
        let path = paths.get(color);
        if (!path) {
          paths.set(color, (path = new Path2D()));
        }
        return path;
      },
      (path, start, end) => {
        path.moveTo(time.x(start + off), y0);
        for (let i = start; i <= end; i++) {
          path.lineTo(time.x(i + off), scale.y(v[i]));
        }
        path.lineTo(time.x(end + off), y0);
        path.closePath();
      },
    );
    for (const [color, path] of paths) {
      ctx.fillStyle = color;
      ctx.globalAlpha = parseAlpha(color) < 1 ? 1 : 0.25;
      ctx.fill(path);
    }
    ctx.globalAlpha = 1;
  }

  private drawDots(s: RunnerSeries, scale: PriceScale, override: string | undefined) {
    const { ctx, time } = this;
    const off = s.offset ?? 0;
    const [from, to] = this.seriesRange(off);
    const r = Math.max(1.2, Math.min(2.5, time.barSpacing * 0.2));
    let color = '';
    for (let i = from; i <= to; i++) {
      const v = s.values[i];
      if (!Number.isFinite(v)) {
        continue;
      }
      const c = override ?? s.colors?.[i] ?? s.color;
      if (c !== color) {
        if (color) {
          ctx.fill();
        }
        ctx.fillStyle = color = c;
        ctx.beginPath();
      }
      const x = time.x(i + off);
      const y = scale.y(v);
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    if (color) {
      ctx.fill();
    }
  }

  private drawLastPriceLine() {
    const last = this.lastCandle();
    if (!last) {
      return;
    }
    const { ctx } = this;
    const y = crisp(this.main.y(last.close));
    ctx.strokeStyle = last.close >= last.open ? this.theme.up : this.theme.down;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(this.plotW, y);
    ctx.stroke();
    const ext = this.extendedPrice;
    if (ext) {
      const ey = crisp(this.main.y(ext.price));
      ctx.strokeStyle = phaseColor(this.theme, ext.phase);
      ctx.beginPath();
      ctx.moveTo(0, ey);
      ctx.lineTo(this.plotW, ey);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  private drawAlertLines() {
    const { ctx, theme } = this;
    for (const a of this.alertLines) {
      const y = crisp(this.main.y(a.price));
      ctx.strokeStyle = a.active ? theme.alert : theme.levels;
      ctx.lineWidth = this.hoverAlert === a.id || this.drag?.kind === 'alert' ? 2 : 1;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(this.plotW, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
  }

  private hitAlert(x: number, y: number) {
    if (x >= this.plotW || y >= this.main.top + this.main.height) {
      return undefined;
    }
    return this.alertLines.find((a) => Math.abs(this.main.y(a.price) - y) < 5);
  }

  private drawingView(): DrawingView {
    return {
      ctx: this.ctx,
      theme: this.theme,
      width: this.plotW,
      top: this.main.top,
      bottom: this.main.top + this.main.height,
      x: (t) => this.time.x(this.timeToIndex(t)),
      y: (p) => this.main.y(p),
      price: (p) => formatPrice(p, this.precision),
      span: (t1, t2) => {
        const bars = Math.round(this.timeToIndex(t2) - this.timeToIndex(t1));
        return `${bars} bars, ${formatDuration(Math.abs(t2 - t1))}`;
      },
      outcome: (d) => {
        const hit = positionOutcome(this.candles, this.firstBarAt(d.start), d);
        return hit && { hit: hit.hit, time: this.candles[hit.index].time };
      },
      vwap: (time) => this.vwapLine(time),
      profile: (t1, t2) => this.rangeProfile(t1, t2),
    };
  }

  // Fixed-range profiles, by range and by the bars in it, so panning reuses them and only a range reaching the
  // forming bar is redone on a tick.
  private rangeProfile(t1: number, t2: number) {
    const n = this.candles.length;
    const from = this.firstBarAt(Math.min(t1, t2));
    const to = Math.min(n - 1, Math.floor(this.timeToIndex(Math.max(t1, t2)) + 1e-9));
    if (from > to || to < 0) {
      return null;
    }
    const last = this.candles[to];
    const key = `${this.candles[from].time}|${last.time}|${to - from}${to === n - 1 ? `|${last.close}|${last.high}|${last.low}|${last.volume}` : ''}`;
    if (this.rangeProfiles.has(key)) {
      return this.rangeProfiles.get(key)!;
    }
    if (this.rangeProfiles.size > 64) {
      this.rangeProfiles.clear();
    }
    const p = volumeProfile(this.candles, from, to, 24, 70);
    this.rangeProfiles.set(key, p);
    return p;
  }

  private vwapLine(time: number) {
    const candles = this.candles;
    const start = this.firstBarAt(time);
    if (start >= candles.length) {
      return null;
    }
    let vwap = this.vwaps.get(time);
    if (!vwap || !vwap.matches(candles, start)) {
      if (this.vwaps.size > this.drawings.length + 8) {
        this.vwaps.clear();
      }
      vwap = new AnchoredVwap(start);
      this.vwaps.set(time, vwap);
    }
    vwap.update(candles);
    const line = vwap;
    const [from, to] = this.time.visibleRange(candles.length);
    return {
      start,
      from: Math.max(from, start),
      to: Math.min(to, candles.length - 1),
      x: (i: number) => this.time.x(i),
      y: (i: number) => this.main.y(line.at(i)),
    };
  }

  private firstBarAt(time: number) {
    const c = this.candles;
    let lo = 0;
    let hi = c.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (c[mid].time < time) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  private hitBell(x: number, y: number) {
    if (!this.showDrawings || this.bells.size === 0) {
      return null;
    }
    const view = this.drawingView();
    for (const d of this.drawings) {
      const at = d.hidden ? null : this.bellAt(view, d);
      if (at && Math.hypot(x - at[0], y - at[1]) <= 9) {
        return d.id;
      }
    }
    return null;
  }

  private bellAt(view: DrawingView, d: Drawing): [number, number] | null {
    const bell = this.bells.get(d.id);
    const anchor = bell && kit ? kit.bellAnchor(view, d) : null;
    return anchor && bell?.price !== undefined ? [anchor[0], view.y(bell.price) - 12] : anchor;
  }

  private drawBells(view: DrawingView) {
    if (this.bells.size === 0) {
      return;
    }
    for (const d of this.drawings) {
      if (d.hidden) {
        continue;
      }
      const bell = this.bells.get(d.id);
      const at = bell && this.bellAt(view, d);
      if (!bell || !at || at[1] < this.main.top || at[1] > this.main.top + this.main.height) {
        continue;
      }
      kit?.renderBell(this.ctx, at[0], at[1], bell.active ? this.theme.alert : this.theme.textMuted, this.theme.background);
    }
  }

  private drawDrawings() {
    const k = this.drawings.length || this.transient || this.draft ? this.drawingKit() : null;
    if (!k) {
      return;
    }
    const view = this.drawingView();
    for (const d of this.showDrawings ? this.drawings : []) {
      if (d.hidden) {
        continue;
      }
      const state = d.id === this.selectedId ? 'active' : this.hoverHit?.drawing.id === d.id ? 'hover' : 'normal';
      k.renderDrawing(view, d, state);
    }
    if (this.transient) {
      k.renderDrawing(view, this.transient, 'normal');
    }
    if (this.draft) {
      k.renderDrawing(view, this.draft, 'active');
    }
    if (this.showDrawings) {
      this.drawBells(view);
    }
  }

  private axisMarkers() {
    const { theme } = this;
    for (const d of this.showDrawings ? this.drawings : []) {
      if (d.hidden) {
        continue;
      }
      if (d.kind === 'vline') {
        this.timeTag(d.time, d.id === this.selectedId ? theme.drawingSelected : theme.drawing);
      }
      if (d.kind !== 'hline') {
        continue;
      }
      const y = this.main.y(d.price);
      if (y < this.main.top || y > this.main.top + this.main.height) {
        continue;
      }
      const active = d.id === this.selectedId;
      this.axisTag(this.mainLabel(d.price), y, active ? theme.drawingSelected : theme.drawing, '#fff');
    }
    for (const a of this.alertLines) {
      const y = this.main.y(a.price);
      if (y >= this.main.top && y <= this.main.top + this.main.height) {
        this.axisTag(this.mainLabel(a.price), y, a.active ? theme.alert : theme.labelBg, '#fff');
      }
    }
    for (const l of this.tradeLines) {
      const y = this.main.y(l.price);
      if (y >= this.main.top && y <= this.main.top + this.main.height) {
        this.axisTag(this.mainLabel(l.price), y, this.tradeColor(l), '#fff');
      }
    }
    const last = this.lastCandle();
    const left = last ? this.countdown(last) : null;
    this.countdownShown = left !== null;
    if (last) {
      const y = this.main.y(last.close);
      if (y >= this.main.top && y <= this.main.top + this.main.height) {
        const color = last.close >= last.open ? theme.up : theme.down;
        this.axisTag(this.mainLabel(last.close), y, color, '#fff', left);
        if (this.symbolLabel) {
          this.sideTag(this.symbolLabel, y, color);
        }
      }
    }
    const ext = this.extendedPrice;
    const at = ext ? this.main.y(ext.price) : NaN;
    if (ext && at >= this.main.top && at <= this.main.top + this.main.height) {
      const color = phaseColor(theme, ext.phase);
      const label = `${PHASE_LABELS[ext.phase]}${ext.delayed ? ' · 15m' : ''}`;
      // Close to the last price, its tag would hide that one's, so it steps aside to the side its price lies on.
      const yLast = last ? this.main.y(last.close) : NaN;
      const below = left ? AXIS_TAG_H + COUNTDOWN_H : AXIS_TAG_H;
      const ey =
        at > yLast - AXIS_TAG_H && at < yLast + below
          ? at < yLast || (at === yLast && ext.price >= last!.close)
            ? yLast - AXIS_TAG_H
            : yLast + below
          : at;
      this.axisTag(this.mainLabel(ext.price), ey, color, '#fff');
      this.sideTag(label, ey, color);
    }
  }

  // A label on the chart's edge beside a price tag: the symbol's name by the last price, the session by the
  // pre- or post-market price.
  private sideTag(text: string, y: number, color: string) {
    const { ctx } = this;
    ctx.font = FONT;
    const w = ctx.measureText(text).width + 10;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(this.plotW - w - 4, Math.round(y - 8), w, 16, 3);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, this.plotW - 4 - w / 2, Math.round(y) + 0.5);
  }

  // Shades bars that open outside regular trading hours, one rectangle per run of consecutive bars.
  private drawExtendedHours(from: number, to: number) {
    const sessions = this.sessions;
    if (!sessions?.length || this.context.intervalMs >= DAY_MS) {
      return;
    }
    const { ctx, candles } = this;
    const half = this.time.barSpacing / 2;
    let lo = 0;
    let hi = sessions.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sessions[mid].close <= candles[from].time) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    ctx.fillStyle = this.theme.extendedHours;
    let k = lo;
    let runStart = -1;
    for (let i = from; i <= to + 1; i++) {
      let extended = false;
      if (i <= to) {
        const t = candles[i].time;
        while (k < sessions.length && sessions[k].close <= t) {
          k++;
        }
        extended = k >= sessions.length || t < sessions[k].open;
      }
      if (extended && runStart < 0) {
        runStart = i;
      } else if (!extended && runStart >= 0) {
        const left = Math.max(0, this.time.x(runStart) - half);
        ctx.fillRect(left, 0, Math.min(this.plotW, this.time.x(i - 1) + half) - left, this.plotH);
        runStart = -1;
      }
    }
  }

  private timeTag(time: number, bg: string) {
    const { ctx } = this;
    const x = this.time.x(this.timeToIndex(time));
    if (x < 0 || x > this.plotW) {
      return;
    }
    const text = formatCrosshairTime(time, this.context.intervalMs, this.zone);
    ctx.font = FONT;
    const w = ctx.measureText(text).width + 16;
    const left = Math.max(0, Math.min(this.plotW - w, x - w / 2));
    ctx.fillStyle = bg;
    ctx.fillRect(left, this.plotH + 1, w, TIME_AXIS_H - 1);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + w / 2, this.plotH + TIME_AXIS_H / 2);
  }

  // `sub`, such as the countdown to the bar's close, goes on a second line so the price stays level with its line.
  private axisTag(text: string, y: number, bg: string, fg: string, sub: string | null = null) {
    const { ctx } = this;
    const h = AXIS_TAG_H;
    const top = Math.round(y - h / 2);
    ctx.fillStyle = bg;
    ctx.fillRect(this.plotW + 1, top, this.axisW - 1, h + (sub ? COUNTDOWN_H : 0));
    ctx.fillStyle = fg;
    ctx.font = FONT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, this.plotW + 8, top + h / 2 + 0.5);
    if (sub) {
      ctx.fillText(sub, this.plotW + 8, top + h + COUNTDOWN_H / 2 - 1.5);
    }
  }

  private drawCrosshair() {
    const h = this.hover;
    if (!h || h.x >= this.plotW || h.y >= this.plotH || this.drag?.kind === 'drawing') {
      return;
    }
    const { ctx, theme, time } = this;
    const idx = Math.round(time.index(h.x));
    const x = crisp(time.x(idx));
    const y = crisp(h.y);

    ctx.strokeStyle = theme.crosshair;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, this.plotH);
    ctx.moveTo(0, y);
    ctx.lineTo(this.plotW, y);
    ctx.stroke();
    ctx.setLineDash([]);

    const scale = this.paneAt(h.y);
    const prec = scale === this.main ? this.precision : pricePrecision(Math.max(Math.abs(scale.min), Math.abs(scale.max)));
    const text = scale === this.main ? this.mainLabel(scale.price(h.y)) : formatPrice(scale.price(h.y), prec);
    this.axisTag(text, h.y, theme.labelBg, theme.labelText);

    const { text: timeText, w } = this.crosshairTimeTag()!;
    const left = Math.max(0, Math.min(this.plotW - w, x - w / 2));
    ctx.fillStyle = theme.labelBg;
    ctx.fillRect(left, this.plotH + 1, w, TIME_AXIS_H - 1);
    ctx.fillStyle = theme.labelText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(timeText, left + w / 2, this.plotH + TIME_AXIS_H / 2);
  }

  private crosshairTimeTag() {
    const h = this.hover;
    if (!h || h.x >= this.plotW || h.y >= this.plotH || this.drag?.kind === 'drawing') {
      return null;
    }
    const idx = Math.round(this.time.index(h.x));
    const text = formatCrosshairTime(this.indexToTime(idx), this.context.intervalMs, this.zone);
    this.ctx.font = FONT;
    return { x: this.time.x(idx), text, w: this.ctx.measureText(text).width + 16 };
  }

  setLegendCollapsed(collapsed: boolean) {
    this.legend.setCollapsed(collapsed);
  }

  private updateLegend() {
    const { header, rows } = this.legendData();
    this.legend.setHeader(header);
    this.legend.setRows(rows);
  }

  private hoverIndex() {
    const n = this.candles.length;
    const h = this.hover;
    return h && h.x < this.plotW && h.y < this.plotH ? Math.max(0, Math.min(n - 1, Math.round(this.time.index(h.x)))) : n - 1;
  }

  dataWindow(): DataWindow | null {
    const { theme } = this;
    const idx = this.hoverIndex();
    const c = this.bars()[idx];
    if (!c) {
      return null;
    }
    const prev = this.bars()[idx - 1];
    const color = c.close >= c.open ? theme.up : theme.down;
    const diff = c.close - (prev ? prev.close : c.open);
    const sign = diff >= 0 ? '+' : '';
    const price = (label: string, v: number) => ({ label, text: formatPrice(v, this.precision), color });
    const bar: DataRow[] = [
      price('Open', c.open),
      price('High', c.high),
      price('Low', c.low),
      price('Close', c.close),
      { label: 'Change', text: `${sign}${formatPrice(diff, this.precision)}`, color },
      { label: 'Change %', text: `${sign}${((diff / (prev ? prev.close : c.open)) * 100).toFixed(2)}%`, color },
      ...(c.volume ? [{ label: 'Volume', text: formatVolume(c.volume), color: theme.text }] : []),
    ];
    const study = (a: ActiveIndicator, prec: number) => ({
      label: a.runner.def.label(a.runner.params),
      hidden: !!a.inst.hidden,
      rows: a.runner.series.flatMap((s, k): DataRow[] => {
        const style = this.styleOf(a, k);
        if (style.hidden) {
          return [];
        }
        const i = idx - (s.offset ?? 0);
        return [{ label: s.label, text: formatPrice(s.values[i], prec), color: style.color ?? s.colors?.[i] ?? s.color }];
      }),
    });
    const sections = [
      ...this.comparisons.map((cmp) => ({
        label: cmp.label,
        hidden: cmp.hidden,
        rows: [{ label: 'Close', text: formatPrice(cmp.closes[idx], pricePrecision(cmp.closes[idx])), color: cmp.color }],
      })),
      ...this.overlays.filter((o) => !o.runner.def.profile).map((o) => study(o, this.precision)),
      ...this.subs.map((s) => study(s.ind, pricePrecision(Math.max(Math.abs(s.scale.min), Math.abs(s.scale.max))))),
    ];
    return { time: formatCrosshairTime(c.time, this.context.intervalMs, this.zone), bar, sections };
  }

  private legendData(): { header: LegendText[]; rows: LegendRow[] } {
    const { theme } = this;
    const n = this.candles.length;
    const idx = this.hoverIndex();
    const c = this.bars()[idx];
    const prev = this.bars()[idx - 1];
    const color = c.close >= c.open ? theme.up : theme.down;
    const base = prev ? prev.close : c.open;
    const diff = c.close - base;
    const muted = (text: string) => ({ text, color: theme.textMuted });
    const value = (text: string) => ({ text, color });
    const sign = diff >= 0 ? '+' : '';
    const pct = `${sign}${((diff / base) * 100).toFixed(2)}%`;
    const change = `${sign}${formatPrice(diff, this.precision)} (${pct.slice(sign.length)})`;
    const header: LegendText[] =
      this.plotW < COMPACT_LEGEND_WIDTH
        ? [{ text: this.title, color: theme.text }, value(formatPrice(c.close, this.precision)), value(pct)]
        : [
            { text: this.title, color: theme.text },
            ...(['O', 'H', 'L', 'C'] as const).flatMap((k, i) => [muted(k), value(formatPrice([c.open, c.high, c.low, c.close][i], this.precision))]),
            value(change),
            ...(c.volume ? [muted('Vol'), { text: formatVolume(c.volume), color: theme.text }] : []),
          ];

    const profileValue = (a: ActiveIndicator) => {
      const p = this.profiles.get(a.uid)?.profile;
      return p ? [{ text: `POC ${formatPrice(p.low + (p.poc + 0.5) * p.step, this.precision)}`, color: theme.alert }] : [];
    };
    const row = (a: ActiveIndicator, prec: number, top?: number): LegendRow => ({
      uid: a.uid,
      label: a.runner.def.label(a.runner.params),
      hidden: !!a.inst.hidden,
      top,
      values: a.runner.def.profile ? profileValue(a) : a.runner.series.flatMap((s, k) => {
        const style = this.styleOf(a, k);
        if (style.hidden) {
          return [];
        }
        const i = idx - (s.offset ?? 0);
        return [{ text: formatPrice(s.values[i], prec), color: style.color ?? s.colors?.[i] ?? s.color }];
      }),
    });
    const [first] = this.time.visibleRange(n);
    const comparisonRows = this.comparisons.map((c): LegendRow => {
      const base = this.comparisonBase(c, first);
      const v = c.closes[idx];
      const pct = ((v / base - 1) * 100).toFixed(2);
      return {
        uid: `cmp:${c.id}`,
        label: c.label,
        hidden: c.hidden,
        actions: ['toggle', 'remove'],
        values: Number.isFinite(v) && Number.isFinite(base) ? [{ text: `${pct}%`, color: c.color }] : [],
      };
    });
    const rows = [
      ...comparisonRows,
      ...this.overlays.map((o) => row(o, this.precision)),
      ...this.subs.map((s) => row(s.ind, pricePrecision(Math.max(Math.abs(s.scale.min), Math.abs(s.scale.max))), s.scale.top + 4)),
    ];
    return { header, rows };
  }

  snapshot(caption: string): HTMLCanvasElement {
    const out = document.createElement('canvas');
    out.width = this.canvas.width;
    out.height = this.canvas.height;
    const ctx = out.getContext('2d')!;
    ctx.drawImage(this.canvas, 0, 0);
    ctx.drawImage(this.overlay, 0, 0);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.textBaseline = 'middle';
    const write = (parts: LegendText[], x: number, y: number, bold = false) => {
      for (const [k, part] of parts.entries()) {
        ctx.font = bold && k === 0 ? FONT_BOLD : FONT;
        ctx.fillStyle = part.color;
        ctx.fillText(part.text, x, y);
        x += ctx.measureText(part.text).width + 6;
      }
    };
    if (this.candles.length) {
      const { header, rows } = this.legendData();
      write(header, 10, 16, true);
      let y = 34;
      for (const row of rows) {
        const parts = [{ text: row.label, color: this.theme.textMuted }, ...(row.hidden ? [] : row.values)];
        if (row.top === undefined) {
          if (this.legend.collapsed) {
            continue;
          }
          write(parts, 10, y);
          y += 18;
        } else {
          write(parts, 10, row.top + 10);
        }
      }
    }
    ctx.font = FONT;
    ctx.fillStyle = this.theme.textMuted;
    ctx.fillText(caption, 10, this.plotH - 12);
    return out;
  }

  exportTable() {
    const indicators = this.indicators().filter((a) => !a.runner.def.profile);
    const header = ['time', 'open', 'high', 'low', 'close', 'volume'];
    for (const a of indicators) {
      const name = a.runner.def.label(a.runner.params);
      for (const s of a.runner.series) {
        header.push(a.runner.series.length > 1 ? `${name} ${s.label}` : name);
      }
    }
    for (const c of this.comparisons) {
      header.push(`${c.label} close`);
    }
    const cell = (v: number | undefined) => (v !== undefined && Number.isFinite(v) ? String(v) : '');
    const rows = this.candles.map((k, i) => [
      new Date(k.time).toISOString(),
      ...[k.open, k.high, k.low, k.close, k.volume].map(String),
      ...indicators.flatMap((a) => a.runner.series.map((s) => cell(s.values[i]))),
      ...this.comparisons.map((c) => cell(c.closes[i])),
    ]);
    return { header, rows };
  }

  // Series an indicator declares hidden (a script's alert conditions, fill helpers) are computed but never drawn.
  private styleOf(a: ActiveIndicator, k: number) {
    const o = a.inst.styles?.[k];
    const s = a.runner.series[k];
    return { color: o?.color, width: o?.width ?? s?.width ?? 1.5, hidden: !!o?.hidden || !!s?.hidden };
  }

  private hitIndicator(x: number, y: number): string | undefined {
    const idx = Math.round(this.time.index(x));
    for (let k = this.overlays.length - 1; k >= 0; k--) {
      const o = this.overlays[k];
      if (o.inst.hidden) {
        continue;
      }
      const near = o.runner.series.some((s, j) => {
        const v = s.values[idx - (s.offset ?? 0)];
        return !this.styleOf(o, j).hidden && Number.isFinite(v) && Math.abs(this.main.y(v) - y) < 6;
      });
      if (near) {
        return o.uid;
      }
    }
    return undefined;
  }

  private indexToTime(i: number) {
    const c = this.candles;
    const n = c.length;
    if (n === 0) {
      return 0;
    }
    if (i <= 0) {
      return c[0].time + i * this.context.intervalMs;
    }
    if (i >= n - 1) {
      return c[n - 1].time + (i - (n - 1)) * this.context.intervalMs;
    }
    const lo = Math.floor(i);
    return c[lo].time + (i - lo) * (c[lo + 1].time - c[lo].time);
  }

  private timeToIndex(t: number) {
    const c = this.candles;
    const n = c.length;
    if (n === 0) {
      return 0;
    }
    if (t <= c[0].time) {
      return (t - c[0].time) / this.context.intervalMs;
    }
    if (t >= c[n - 1].time) {
      return n - 1 + (t - c[n - 1].time) / this.context.intervalMs;
    }
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (c[mid].time <= t) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return lo + (t - c[lo].time) / (c[hi].time - c[lo].time);
  }

  private paneAt(y: number): PriceScale {
    for (const s of this.subs) {
      if (y >= s.scale.top) {
        return s.scale;
      }
    }
    return this.main;
  }

  private regionAt(x: number, y: number): Region {
    if (y >= this.plotH) {
      return { kind: 'timeAxis' };
    }
    const scale = this.paneAt(y);
    return x >= this.plotW ? { kind: 'priceAxis', scale } : { kind: 'plot', scale };
  }

  private hitTest(x: number, y: number): { drawing: Drawing; handle: Handle } | null {
    if (!kit || !this.showDrawings || y >= this.main.top + this.main.height || x >= this.plotW) {
      return null;
    }
    const view = this.drawingView();
    for (let k = this.drawings.length - 1; k >= 0; k--) {
      if (this.drawings[k].hidden) {
        continue;
      }
      const handle = kit.hitDrawing(view, this.drawings[k], x, y);
      if (handle) {
        return { drawing: this.drawings[k], handle };
      }
    }
    return null;
  }

  private snap(x: number, y: number) {
    const idx = Math.round(this.time.index(x));
    const yy = Math.min(y, this.main.top + this.main.height);
    let price = this.main.price(yy);
    const c = this.candles[idx];
    if (this.magnet && c) {
      const nearest = [c.open, c.high, c.low, c.close].reduce((a, b) =>
        Math.abs(this.main.y(b) - yy) < Math.abs(this.main.y(a) - yy) ? b : a,
      );
      if (Math.abs(this.main.y(nearest) - yy) < 40) {
        price = nearest;
      }
    }
    return { t: this.indexToTime(idx), p: price };
  }

  private pos(e: PointerEvent | WheelEvent | MouseEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private emitDrawings() {
    this.notifyHistory();
    this.callbacks.onDrawingsChange?.(this.drawings.map((d) => ({ ...d })));
  }

  private finishDraft() {
    const draft = this.draft;
    if (!draft) {
      return;
    }
    this.draft = null;
    this.draftOrigin = null;
    this.draftStage = 0;
    if (this.draftTransient) {
      this.transient = draft;
      this.invalidate();
      return;
    }
    this.commitDrawing(draft);
    this.setTool('cursor');
  }

  private advanceDraft() {
    if (this.draft && (this.draft.kind === 'channel' || isThreePoint(this.draft)) && this.draftStage === 1) {
      this.draftStage = 2;
      this.draftOrigin = null;
      this.invalidate();
      return;
    }
    this.finishDraft();
  }

  private editor(d: Note, b: { left: number; top: number }, text: string) {
    const color = colorOf(this.theme, d);
    return d.kind === 'callout'
      ? editText(this.container, b.left, b.top, text, textFont(d), inkOn(color), color)
      : editText(this.container, b.left, b.top, text, textFont(d), color);
  }

  // A callout's bubble starts up and to the right of the point it describes.
  private placeText(x: number, y: number, t: number, p: number) {
    const note =
      this.tool === 'callout'
        ? this.styled<Callout>({
            id: newId(),
            kind: 'callout',
            t,
            p,
            bt: this.indexToTime(Math.round(this.time.index(x + 40))),
            bp: this.main.price(Math.max(this.main.top + 20, y - 60)),
            text: '',
          })
        : this.styled<TextNote>({ id: newId(), kind: 'text', t, p, text: '' });
    this.setTool('cursor');
    const k = this.drawingKit();
    if (!k) {
      return;
    }
    const b = k.textBox(this.drawingView(), note);
    void this.editor(note, b, '').then((text) => {
      if (!text?.trim()) {
        return;
      }
      this.commitDrawing({ ...note, text });
      this.invalidate();
    });
  }

  private place(x: number, y: number, transient: boolean) {
    const { t, p } = this.snap(x, y);
    if (this.draft) {
      this.advanceDraft();
    } else if (this.tool === 'text' || this.tool === 'callout') {
      this.placeText(x, y, t, p);
    } else if (this.tool === 'hline' || this.tool === 'vline' || this.tool === 'hray' || this.tool === 'avwap') {
      const id = newId();
      const tool = this.tool;
      this.commitDrawing(
        this.styled<Drawing>(
          tool === 'hline'
            ? { id, kind: 'hline', price: p }
            : tool === 'hray'
              ? { id, kind: 'hray', time: t, price: p }
              : tool === 'avwap'
                ? { id, kind: 'avwap', time: t }
                : { id, kind: 'vline', time: t },
        ),
      );
      this.setTool('cursor');
    } else if (this.tool === 'brush') {
      this.draft = this.styled<Brush>({ id: newId(), kind: 'brush', points: [t, p] });
      this.draftOrigin = { x, y };
      this.draftTransient = false;
    } else if (threePointKind(this.tool)) {
      this.draft = this.styled<ThreePoint>({ id: newId(), kind: this.tool, t1: t, p1: p, t2: t, p2: p, t3: t, p3: p });
      this.draftOrigin = { x, y };
      this.draftTransient = false;
      this.draftStage = 1;
    } else if (this.tool === 'long' || this.tool === 'short') {
      this.commitDrawing(this.newPosition(this.tool, x, t, p));
      this.setTool('cursor');
    } else {
      const kind = transient || this.tool === 'cursor' ? 'measure' : (this.tool as TwoPoint['kind']);
      this.draft = this.styled<TwoPoint>({ id: newId(), kind, t1: t, p1: p, t2: t, p2: p, ...(kind === 'channel' ? { offset: 0 } : {}) });
      this.draftOrigin = { x, y };
      this.draftTransient = transient;
      this.draftStage = kind === 'channel' ? 1 : 0;
    }
    this.invalidate();
  }

  // A new position starts at the click: the stop two average bar ranges away (bounded to a quarter of the visible
  // price span so it stays on screen), the target at twice that for a 2:1 reward, about a sixth of the view wide.
  private newPosition(kind: 'long' | 'short', x: number, start: number, entry: number): Position {
    const at = Math.min(this.candles.length - 1, Math.max(0, Math.round(this.time.index(x))));
    let range = 0;
    let n = 0;
    for (let i = Math.max(0, at - 13); i <= at; i++, n++) {
      range += this.candles[i].high - this.candles[i].low;
    }
    const span = this.main.max - this.main.min;
    const risk = Math.min(n ? (2 * range) / n : span * 0.05, span / 4) || entry * 0.01;
    const sign = kind === 'long' ? 1 : -1;
    const [from, to] = this.time.visibleRange(this.candles.length);
    const width = Math.max(10, Math.round((to - from) / 6));
    return {
      id: newId(),
      kind,
      start,
      end: this.indexToTime(Math.round(this.time.index(x)) + width),
      entry,
      stop: entry - sign * risk,
      target: entry + sign * 2 * risk,
    };
  }

  private onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || this.candles.length === 0) {
      return;
    }
    this.canvas.setPointerCapture(e.pointerId);
    const { x, y } = this.pos(e);
    const region = this.regionAt(x, y);
    if (e.pointerType === 'touch') {
      this.lastTouch = performance.now();
      this.menuFromTouch = false;
      if (this.touch.crosshair) {
        this.touch.crosshair = false;
        this.hover = null;
      }
      if (this.touch.down(e.pointerId, x, y)) {
        return;
      }
    }

    if (region.kind === 'timeAxis') {
      this.drag = { kind: 'timeAxis', lastX: x };
      return;
    }
    if (region.kind === 'priceAxis') {
      region.scale.auto = false;
      this.drag = { kind: 'priceAxis', scale: region.scale, lastY: y };
      return;
    }

    const inMain = region.scale === this.main;
    const p = this.main.price(y);
    this.transient = null;

    if (this.picking) {
      const index = Math.max(0, Math.min(this.candles.length - 1, Math.round(this.time.index(x))));
      const onPick = this.picking;
      this.pickBar(null);
      onPick(index);
      return;
    }

    if (inMain && (this.tool !== 'cursor' || e.shiftKey || this.draft)) {
      this.place(x, y, this.tool === 'cursor');
      return;
    }

    const bell = this.tool === 'cursor' && inMain ? this.hitBell(x, y) : null;
    if (bell) {
      this.callbacks.onAlertBell?.(bell);
      return;
    }
    const alert = this.tool === 'cursor' && inMain ? this.hitAlert(x, y) : undefined;
    if (alert) {
      this.drag = { kind: 'alert', line: alert };
      return;
    }
    const trade = this.tool === 'cursor' && inMain ? this.hitTrade(x, y) : undefined;
    if (trade) {
      this.drag = { kind: 'trade', line: trade };
      return;
    }
    const hit = this.tool === 'cursor' ? this.hitTest(x, y) : null;
    if (hit?.drawing.locked) {
      this.selectedId = hit.drawing.id;
      this.invalidate();
      return;
    }
    if (hit) {
      this.selectedId = hit.drawing.id;
      this.dragSnapshot = structuredClone(this.drawings);
      this.drag = {
        kind: 'drawing',
        drawing: hit.drawing,
        handle: hit.handle,
        startIdx: this.time.index(x),
        startPrice: p,
        orig: { ...hit.drawing },
      };
    } else {
      this.selectedId = null;
      this.drag = { kind: 'pan', lastX: x, lastY: y, scale: region.scale };
      this.canvas.style.cursor = 'grabbing';
    }
    this.invalidate();
  };

  private onPointerMove = (e: PointerEvent) => {
    const { x, y } = this.pos(e);
    if (e.pointerType === 'touch') {
      if (this.touch.move(e.pointerId, x, y)) {
        return;
      }
      if (this.drag?.kind === 'crosshair') {
        this.hover = { x, y };
        this.invalidateOverlay();
        return;
      }
    } else {
      this.hover = { x, y };
      this.keyIndex = null;
    }
    const drag = this.drag;
    const n = this.candles.length;

    if (drag?.kind === 'pan') {
      this.time.pan(x - drag.lastX);
      this.time.constrain(n);
      if (!drag.scale.auto) {
        drag.scale.pan(y - drag.lastY);
      }
      drag.lastX = x;
      drag.lastY = y;
    } else if (drag?.kind === 'timeAxis') {
      this.time.zoom(Math.exp((x - drag.lastX) * 0.008), this.plotW);
      this.time.constrain(n);
      drag.lastX = x;
    } else if (drag?.kind === 'priceAxis') {
      drag.scale.scale(Math.exp((y - drag.lastY) * 0.006));
      drag.lastY = y;
    } else if (drag?.kind === 'drawing') {
      this.moveDrawing(drag, x, y);
    } else if (drag?.kind === 'alert' || drag?.kind === 'trade') {
      drag.line.price = this.snap(x, y).p;
    } else {
      if (this.draft) {
        this.moveDraft(this.draft, x, y);
      }
      const [alert, trade, hit] = [this.hoverAlert, this.hoverTrade, this.hoverHit];
      const bell = this.tool === 'cursor' ? this.hitBell(x, y) : null;
      const event = this.tool === 'cursor' && !bell ? this.hitEvent(x, y) : null;
      this.canvas.title = bell ? (this.bells.get(bell)?.title ?? '') : event ? event.lines.join('\n') : '';
      this.hoverAlert = this.tool === 'cursor' && !bell ? (this.hitAlert(x, y)?.id ?? null) : null;
      this.hoverTrade = this.tool === 'cursor' && !bell && !this.hoverAlert ? (this.hitTrade(x, y)?.id ?? null) : null;
      this.hoverHit = this.tool === 'cursor' && !bell && !this.hoverAlert && !this.hoverTrade ? this.hitTest(x, y) : null;
      this.canvas.style.cursor = bell ? 'pointer' : this.cursorFor(x, y);
      const highlightChanged =
        alert !== this.hoverAlert ||
        trade !== this.hoverTrade ||
        hit?.drawing.id !== this.hoverHit?.drawing.id ||
        hit?.handle !== this.hoverHit?.handle;
      if (!this.draft && !highlightChanged) {
        this.invalidateOverlay();
        return;
      }
    }
    this.invalidate();
  };

  private moveDraft(draft: TwoPoint | ThreePoint | Brush, x: number, y: number) {
    const { t, p } = this.snap(x, y);
    if (draft.kind === 'brush') {
      const pts = draft.points;
      const [lx, ly] = [this.time.x(this.timeToIndex(pts[pts.length - 2])), this.main.y(pts[pts.length - 1])];
      // The brush follows the raw pointer (no magnet), keeping a point every few pixels.
      if (Math.hypot(x - lx, y - ly) >= 3) {
        pts.push(this.indexToTime(this.time.index(x)), this.main.price(y));
      }
    } else if (isThreePoint(draft)) {
      if (this.draftStage === 2) {
        [draft.t3, draft.p3] = [t, p];
      } else {
        [draft.t2, draft.p2, draft.t3, draft.p3] = [t, p, t, p];
      }
    } else if (this.draftStage === 2) {
      if (kit) {
        draft.offset = kit.channelOffsetAt(this.drawingView(), draft, x, p);
      }
    } else {
      [draft.t2, draft.p2] = [t, p];
    }
  }

  private moveDrawing(drag: Extract<DragState, { kind: 'drawing' }>, x: number, y: number) {
    const { t, p } = this.snap(x, y);
    const dIdx = this.time.index(x) - drag.startIdx;
    const shift = (time: number) => this.indexToTime(Math.round(this.timeToIndex(time) + dIdx));
    moveDrawing(drag.drawing, drag.orig, drag.handle, t, p, shift, this.main.price(y) - drag.startPrice);
  }

  private cursorFor(x: number, y: number) {
    const region = this.regionAt(x, y);
    if (region.kind === 'timeAxis') {
      return 'ew-resize';
    }
    if (region.kind === 'priceAxis') {
      return 'ns-resize';
    }
    if (this.tool !== 'cursor') {
      return 'crosshair';
    }
    if (this.hoverAlert || this.hoverTrade) {
      return 'ns-resize';
    }
    if (this.hoverHit) {
      return this.hoverHit.handle === 'body' ? 'move' : 'pointer';
    }
    return 'crosshair';
  }

  private onPointerUp = (e: PointerEvent) => {
    if (this.canvas.hasPointerCapture(e.pointerId)) {
      this.canvas.releasePointerCapture(e.pointerId);
    }
    if (e.pointerType === 'touch') {
      const { x, y } = this.pos(e);
      const wasPinch = this.drag?.kind === 'pinch';
      this.touch.up(e.pointerId, x, y);
      if (wasPinch || this.drag?.kind === 'crosshair') {
        if (!wasPinch) {
          this.drag = null;
        }
        this.invalidate();
        return;
      }
      this.hover = null;
    }
    if (this.drag?.kind === 'drawing') {
      const before = this.dragSnapshot;
      if (before && JSON.stringify(before) !== JSON.stringify(this.drawings)) {
        this.history.record(before);
      }
      this.emitDrawings();
    }
    this.dragSnapshot = null;
    if (this.drag?.kind === 'alert') {
      this.callbacks.onAlertMove?.(this.drag.line.id, this.drag.line.price);
    }
    if (this.drag?.kind === 'trade' && this.drag.line.id) {
      this.callbacks.onTradeMove?.(this.drag.line.id, this.drag.line.price);
    }
    this.drag = null;

    // A trend line drawn with press-drag-release finishes on release;
    // a click without movement waits for the second click instead.
    if (this.draft?.kind === 'brush') {
      if (this.draft.points.length >= 4) {
        this.finishDraft();
      } else {
        this.draft = null;
      }
    } else if (this.draft && this.draftOrigin) {
      const { x, y } = this.pos(e);
      if (Math.hypot(x - this.draftOrigin.x, y - this.draftOrigin.y) > 6) {
        this.advanceDraft();
      }
    }
    const { x, y } = this.pos(e);
    this.canvas.style.cursor = this.cursorFor(x, y);
    this.invalidate();
  };

  private onPointerLeave = () => {
    if (this.drag || this.touch.crosshair) {
      return;
    }
    this.reportedCrosshair = null;
    this.callbacks.onCrosshair?.(null);
    this.hover = null;
    if (this.hoverHit) {
      this.hoverHit = null;
      this.invalidate();
    } else {
      this.invalidateOverlay();
    }
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (this.candles.length === 0) {
      return;
    }
    const { x } = this.pos(e);
    const scale = e.deltaMode === 1 ? 16 : 1;
    const dx = e.deltaX * scale;
    const dy = e.deltaY * scale;
    if (Math.abs(dx) > Math.abs(dy) && !e.ctrlKey) {
      this.time.pan(-dx);
    } else {
      this.time.zoom(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), Math.min(x, this.plotW));
    }
    this.time.constrain(this.candles.length);
    this.invalidate();
  };

  private onDoubleClick = (e: MouseEvent) => {
    const { x, y } = this.pos(e);
    const region = this.regionAt(x, y);
    if (region.kind === 'priceAxis') {
      region.scale.auto = true;
    } else if (region.kind === 'timeAxis') {
      this.resetView();
    } else if (this.tool === 'cursor') {
      const hit = this.hitTest(x, y);
      if (hit && isNote(hit.drawing) && !hit.drawing.locked) {
        this.editText(hit.drawing.id);
      }
    }
    this.invalidate();
  };

  private onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    // Touch browsers that fire contextmenu on a long press would open a second menu on top of the one the
    // long-press gesture opens, so the gesture owns menus for touch.
    if ((e as PointerEvent).pointerType === 'touch' || performance.now() - this.lastTouch < 1000) {
      return;
    }
    const { x, y } = this.pos(e);
    this.openMenuAt(x, y, e.clientX, e.clientY);
  };

  private openMenuAt(x: number, y: number, clientX: number, clientY: number) {
    if (this.candles.length === 0) {
      return;
    }
    const region = this.regionAt(x, y);
    const scale = region.kind === 'timeAxis' ? null : region.scale;
    const hit = region.kind === 'plot' ? this.hitTest(x, y) : null;
    const overlayUid = region.kind === 'plot' && scale === this.main && !hit ? this.hitIndicator(x, y) : undefined;
    if (hit) {
      this.selectedId = hit.drawing.id;
      this.invalidate();
    }
    const sub = scale && this.subs.find((s) => s.scale === scale);
    this.callbacks.onContextMenu?.({
      clientX,
      clientY,
      region: region.kind,
      mainPane: scale === this.main,
      price: scale?.price(y),
      precision: sub ? pricePrecision(Math.max(Math.abs(sub.scale.min), Math.abs(sub.scale.max))) : this.precision,
      drawingId: hit?.drawing.id,
      indicatorUid: sub?.ind.uid ?? overlayUid,
      alertId: region.kind === 'plot' ? this.hitAlert(x, y)?.id : undefined,
    });
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.focused) {
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.code === 'KeyZ' || e.code === 'KeyY')) {
      e.preventDefault();
      if (e.code === 'KeyY' || e.shiftKey) {
        this.redo();
      } else {
        this.undo();
      }
      return;
    }
    if (this.navigate(e)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape') {
      if (this.keyIndex !== null) {
        this.onBlur();
      }
      this.selectedId = null;
      this.transient = null;
      this.draft = null;
      this.draftStage = 0;
      if (this.tool !== 'cursor') {
        this.setTool('cursor');
      }
      this.invalidate();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedId) {
      this.deleteDrawing(this.selectedId);
    }
  };

  private navigate(e: KeyboardEvent) {
    const n = this.candles.length;
    if (document.activeElement !== this.canvas || n === 0 || e.altKey || e.ctrlKey || e.metaKey) {
      return false;
    }
    const current = this.keyIndex ?? n - 1;
    const step = e.shiftKey ? 10 : 1;
    let next: number;
    if (e.key === 'ArrowLeft') {
      next = current - step;
    } else if (e.key === 'ArrowRight') {
      next = current + step;
    } else if (e.key === 'Home') {
      next = 0;
    } else if (e.key === 'End') {
      next = n - 1;
    } else if (e.key === 'ArrowUp' || e.key === '+' || e.key === '=') {
      return this.zoomFromKeyboard(1.25);
    } else if (e.key === 'ArrowDown' || e.key === '-') {
      return this.zoomFromKeyboard(0.8);
    } else {
      return false;
    }
    this.keyIndex = clamp(next, 0, n - 1);
    const margin = Math.min(this.plotW / 4, 4 * this.time.barSpacing);
    const x = this.time.x(this.keyIndex);
    if (x < margin) {
      this.time.pan(margin - x);
    } else if (x > this.plotW - margin) {
      this.time.pan(this.plotW - margin - x);
    }
    this.time.constrain(n);
    this.announce(this.keyIndex);
    this.invalidate();
    return true;
  }

  private zoomFromKeyboard(factor: number) {
    const anchor = this.keyIndex === null ? this.plotW : this.time.x(this.keyIndex);
    this.time.zoom(factor, Math.min(anchor, this.plotW));
    this.time.constrain(this.candles.length);
    this.invalidate();
    return true;
  }

  // Coalesced so holding an arrow key announces where it stops rather than every bar along the way.
  private announce(index: number) {
    clearTimeout(this.announceTimer);
    this.announceTimer = setTimeout(() => {
      const bars = this.bars();
      const c = bars[index];
      if (!c) {
        return;
      }
      const base = bars[index - 1]?.close ?? c.open;
      const p = (v: number) => formatPrice(v, this.precision);
      const change = (((c.close - base) / base) * 100).toFixed(2);
      this.announcer.textContent =
        `${formatCrosshairTime(c.time, this.context.intervalMs, this.zone)}. Open ${p(c.open)}, high ${p(c.high)}, ` +
        `low ${p(c.low)}, close ${p(c.close)}, ${Number(change) >= 0 ? 'up' : 'down'} ${change.replace('-', '')}%. ` +
        `Volume ${formatVolume(c.volume)}.`;
    }, 250);
  }

  private onBlur = () => {
    if (this.keyIndex === null) {
      return;
    }
    this.keyIndex = null;
    this.hover = null;
    this.invalidateOverlay();
  };
}

function extend(s: RunnerSeries, from: number, to: number, lo: number, hi: number): [number, number] {
  const off = s.offset ?? 0;
  for (let i = Math.max(0, from - off); i <= to - off && i < s.values.length; i++) {
    const v = s.values[i];
    if (Number.isFinite(v)) {
      if (v < lo) {
        lo = v;
      }
      if (v > hi) {
        hi = v;
      }
    }
  }
  return [lo, hi];
}

// inkOn reads #rrggbb; marker colours can also come as rgb()/rgba() from scripts.
function toHexColor(color: string) {
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    return color;
  }
  const rgb = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color);
  return rgb ? `#${rgb.slice(1, 4).map((v) => Number(v).toString(16).padStart(2, '0')).join('')}` : '#000000';
}
const AXIS_TAG_H = 18;
const EVENT_STYLES: Record<MarketEvent['kind'], [letter: string, color: string]> = {
  earnings: ['E', '#2f80ed'],
  dividend: ['D', '#26b67f'],
  split: ['S', '#e8833a'],
};
const COUNTDOWN_H = 13;

export type ExtendedPhase = 'pre' | 'post' | 'overnight';
const PHASE_LABELS: Record<ExtendedPhase, string> = { pre: 'Pre', post: 'Post', overnight: 'Overnight' };
const phaseColor = (theme: Theme, phase: ExtendedPhase) =>
  phase === 'pre' ? theme.preMarket : phase === 'post' ? theme.postMarket : theme.overnight;
const sameStart = (a: Candle, b: Candle) => a.time === b.time && a.open === b.open;
const sameBar = (a: Candle, b: Candle) =>
  sameStart(a, b) && a.close === b.close && a.high === b.high && a.low === b.low && a.volume === b.volume;
