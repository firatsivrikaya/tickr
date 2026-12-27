import type { Candle, Footprint, Funding, MarketEvent, SourceChange, TradingSession } from '../data/types';
import { utcDay } from '../data/sessions';
import { previousDayClose } from './dayClose';
import { AXIS_TAG_H, COUNTDOWN_H, spreadTags, type AxisTag } from './axisTags';
import {
  fromOutside,
  fullName,
  indicatorById,
  paramsOf,
  type ComputeContext,
  type IndicatorDef,
  type IndicatorInstance,
  type Params,
  type Texts,
} from '../indicators/registry';
import { shiftHue } from '../indicators/hue';
import { onTimeframe, supportsTimeframe } from '../indicators/timeframe';
import { intervalMs, type Interval } from '../data/intervals';
import { shownOn, type Frames } from '../frames';
import { sourceLabel, sourceOrder } from '../indicators/sources';
import { StudyRunner, Upstream, type LineSource, type RunnerSeries } from '../indicators/runner';
import { WORKER_FAILED } from '../staleBuild';
import { WorkerRunner, workersAvailable } from '../indicators/workerRunner';
import {
  inkOn,
  isNote,
  isThreePoint,
  isBrush,
  isShape,
  isPointer,
  isShapeKind,
  isTextKind,
  SHAPE_POINTS,
  type Pointer,
  type Shape,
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
import { History } from './history';
import { LOCAL_ZONE, type TimeZone } from './timeZone';
import { TouchGestures } from './touch';
import { tradeBar } from './tradeBar';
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
import * as priceBars from './priceBars';
import type { BarBuilder } from './priceBars';
type DrawingRender = typeof import('./drawingRender');
import { AnchoredVwap } from './avwap';
import { pickImage } from './pickImage';
import type { Tpo } from './tpo';
import { lazy, type Lazy } from './lazy';
import { editText } from './textEditor';
import * as studyRender from './studyRender';
import { heikinAshi } from './transforms';
import { textOn, type Theme } from './theme';
import { defaultLook, themed, type CandleColors, type ChartLook, type ChartTheme, type ThemeName } from './look';
import { drawLiquidations, type Liquidations } from './liquidations';
import type { BookHeat } from './bookHeat';
import type { ChartLayer } from './layer';
import { mergeIntrabar } from '../indicators/intrabars';
import { FONT, FONT_BOLD, FONT_FAMILY, FONT_SMALL } from './fonts';
import { eachExtendedRun } from './extendedRuns';

export type ChartType =
  | 'candles'
  | 'hollow'
  | 'volcandles'
  | 'heikin'
  | 'bars'
  | 'highlow'
  | 'line'
  | 'linemarkers'
  | 'stepline'
  | 'area'
  | 'hlcarea'
  | 'baseline'
  | 'columns'
  | 'renko'
  | 'linebreak'
  | 'range'
  | 'kagi'
  | 'pnf'
  | 'footprint'
  | 'tpo';

let drawingRender: DrawingRender | undefined;
let drawingRenderLoad: Promise<DrawingRender> | undefined;

function loadDrawingRender() {
  drawingRenderLoad ??= import('./drawingRender').then(
    (m) => (drawingRender = m),
    (e: unknown) => {
      drawingRenderLoad = undefined;
      throw e;
    },
  );
  return drawingRenderLoad;
}

export const BUILT = new Set<ChartType>(['renko', 'linebreak', 'range', 'kagi', 'pnf']);
export const BOXED = new Set<ChartType>(['renko', 'range', 'kagi', 'pnf']);
const CLOSE_LINES = new Set<ChartType>(['line', 'linemarkers', 'stepline', 'area', 'baseline']);
const SHAPED = new Set<ChartType>(['hlcarea', 'highlow', 'columns', 'kagi', 'pnf']);
const CLOSE_ONLY = new Set<ChartType>([...CLOSE_LINES, 'columns']);

const MAX_SPACING = 80;
const tpoLib = lazy(() => import('./tpo'));
const barLib = lazy(() => import('./barRender'));
const heatLib = lazy(() => import('./bookHeat'));
const footprintLib = lazy(() => import('./footprint'));
const FOOTPRINT_MAX_SPACING = 240;
const FOOTPRINT_SPACING = 90;
const DEFAULT_SPACING = 6;
const LEGEND_ROW_ROOM = 26;
const LEGEND_ROW_ROOM_COMPACT = 34;
const TOUCH_OFFSET = 48;
const MARGIN_OVER_VOLUME = 0.22;
const MARGIN_BOTTOM = 0.1;
const COLLAPSED_SUB_H = 24;
const AXIS_DRAG_SLOP = 6;
const PAN_UNLOCK_SLOP = 12;
const SAME_SPOT = 4;
const NAVIGATING = new Set(['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);
const COLLAPSED_SUB_H_COMPACT = 32;
const MIN_SUB_H = 40;
const MIN_MAIN_SHARE = 0.25;
const BORDER_SLOP = 4;
const PLUS_SIZE = 18;
const BORDER_SLOP_TOUCH = 12;
const NARROW = 600;
const SHORT = 500;

const membersOf = (s: SubPane) => [s.ind, ...s.guests];
const folded = (s: SubPane) => membersOf(s).every((a) => a.inst.hidden);

const wantsIntrabars = (a: ActiveIndicator, timeframe: string) =>
  !!a.runner.def.intrabars?.includes(timeframe) || a.runner.intrabars.includes(timeframe);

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

export interface DataColumn {
  label: string;
  value(i: number): number;
  text(value: number): string;
  color(i: number): string;
}

export interface DataGroup {
  label: string;
  hidden: boolean;
  columns: DataColumn[];
}

export interface DataColumns {
  count: number;
  time(i: number): number;
  bar: DataColumn[];
  groups: DataGroup[];
}

export interface DataWindow {
  time: string;
  bar: DataRow[];
  sections: { label: string; hidden: boolean; rows: DataRow[] }[];
}

export interface TradeLine {
  price: number;
  label: string;
  tone: 'up' | 'down' | 'order' | 'holding';
  id?: string;
}

export interface TradeMark {
  time: number;
  side: 'buy' | 'sell';
  lines: string[];
}

export interface AlertBell {
  active: boolean;
  title: string;
  price?: number;
}

export interface ChartCallbacks {
  onNeedHistory?: () => void;
  onDrawingsChange?: (drawings: Drawing[]) => void;
  onPaneSizes?: (sizes: Record<string, number>) => void;
  onDrawingAdded?: (drawing: Drawing) => void;
  onToolChange?: (tool: Tool) => void;
  onContextMenu?: (info: ChartContextInfo) => void;
  onIndicatorAction?: (uid: string, action: LegendAction, x: number, y: number) => void;
  onScaleModeChange?: (mode: ScaleMode) => void;
  onScaleFlip?: (flipped: boolean) => void;
  onPricePlus?: (price: number, clientX: number, clientY: number) => void;
  onAlertMove?: (id: string, price: number) => void;
  onTradeMove?: (id: string, price: number) => void;
  onCrosshair?: (time: number | null) => void;
  onHistoryChange?: (canUndo: boolean, canRedo: boolean) => void;
  onExtendedHoursToggle?: () => void;
  onAlertBell?: (drawingId: string) => void;
  onAlertOpen?: (id: string) => void;
  onAlertDelete?: (id: string) => void;
  onDrawingEdit?: (id: string) => void;
  onLegendCollapse?: (collapsed: boolean) => void;
  onStudiesReady?: () => void;
  onSelectionChange?: (drawingIds: string[]) => void;
  onViewChange?: (from: number, to: number) => void;
}

interface ActiveIndicator {
  key: string;
  uid: string;
  inst: IndicatorInstance;
  runner: StudyRunner | WorkerRunner;
  scale?: PriceScale;
  tipCost?: number;
  tippedAt?: number;
  pendingTip?: Candle | null;
  tipTimer?: ReturnType<typeof setTimeout>;
}

interface SubPane {
  ind: ActiveIndicator;
  guests: ActiveIndicator[];
  scale: PriceScale;
}

type DragState =
  | { kind: 'pan'; lastX: number; lastY: number; scale: PriceScale }
  | { kind: 'priceAxis'; scale: PriceScale; lastX: number; lastY: number; scaling: boolean }
  | { kind: 'timeAxis'; lastX: number }
  | { kind: 'drawing'; drawing: Drawing; handle: Handle; startIdx: number; startPrice: number; orig: Drawing; others: { drawing: Drawing; orig: Drawing }[] }
  | { kind: 'alert'; line: AlertLine }
  | { kind: 'trade'; line: TradeLine }
  | { kind: 'pinch'; anchor: number; spacing: number }
  | { kind: 'crosshair' }
  | { kind: 'zoom'; from: number; to: number }
  | { kind: 'box'; x: number; y: number; toX: number; toY: number }
  | { kind: 'plus'; price: number }
  | { kind: 'paneBorder'; index: number; startY: number; above: number; below: number };

type Region = { kind: 'plot'; scale: PriceScale } | { kind: 'priceAxis'; scale: PriceScale } | { kind: 'timeAxis' };

const CROSSHAIR_DASH = { solid: [], dashed: [4, 4], dotted: [1, 3] };
const COMPACT_LEGEND_WIDTH = 480;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const MIN_SESSION_PROFILE_PX = 24;
const TIME_AXIS_H = 28;

const SLOW_TIP_MS = 8;
const SLOW_TIP_EVERY_MS = 1000;
const FIRST_STUDY_SLICE_MS = 40;
const STUDY_SLICE_MS = 12;
const HISTORY_THRESHOLD = 40;

const crisp = (v: number) => Math.round(v) + 0.5;
const sameCandle = (a: Candle, b: Candle) =>
  a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume;

let copied: Drawing[] = [];

export class Chart {
  private readonly canvas: HTMLCanvasElement;
  private readonly baseCtx: CanvasRenderingContext2D;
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
  private leftW = 0;
  private leftScale: PriceScale | undefined;
  private leftAxis: { scale: PriceScale; ticks: number[]; label: (p: number) => string } | null = null;
  private narrow = false;
  private compact = false;
  private readonly paneSizes = new Map<string, number>();
  private paneRoom = 0;
  private plotW = 0;
  private plotH = 0;

  private candles: Candle[] = [];
  private ha: Candle[] = [];
  private raw: Candle[] | null = null;
  private builder: BarBuilder | null = null;
  private builtCommitted = 0;
  private renkoBox: number | null = null;
  private kagiThick: boolean[] = [];
  private footprint: Footprint | null = null;
  private liquidations: Liquidations | null = null;
  private bookHeat: BookHeat | null = null;
  private layer: ChartLayer | null = null;
  private readonly intrabars = new Map<string, Candle[]>();
  private readonly readIntrabars = (tf: string) => this.intrabars.get(tf) ?? null;
  private funding: Funding | null = null;
  private footprintNote = '';
  private kagiSwitch: number[] = [];
  private readonly corner: HTMLDivElement;
  private cornerKey = '';
  private context: ComputeContext = { intervalMs: 3_600_000, sessionOf: utcDay };
  private interval: Interval = '1h';
  private instances: IndicatorInstance[] = [];
  private title = '';
  private marketNote: string | null = null;
  private precision = 2;
  private chartType: ChartType = 'candles';
  private look = defaultLook();
  private theme: ChartTheme = themed('dark', this.look);
  private showVolume = true;

  private readonly reached = new WeakMap<RunnerSeries, { values: number[]; start: number; length: number; at: number }>();
  private readonly time = new TimeScale();
  private readonly main = new PriceScale(0.12, 0.22);
  private overlays: ActiveIndicator[] = [];
  private subs: SubPane[] = [];
  private order: ActiveIndicator[] = [];

  private drawings: Drawing[] = [];
  private tool: Tool = 'cursor';
  private pointer: Pointer = 'cursor';
  private draft: TwoPoint | ThreePoint | Brush | Shape | null = null;
  private draftOrigin: { x: number; y: number } | null = null;
  private draftTransient = false;
  private transient: Drawing | null = null;
  private magnet = false;
  private touchOffset = false;
  private alertLines: AlertLine[] = [];
  private bells = new Map<string, AlertBell>();
  private sessions: TradingSession[] | null = null;
  private zone: TimeZone = LOCAL_ZONE;
  private comparisons: Comparison[] = [];
  private readonly profiles = new Map<string, { key: string; profile: VolumeProfile | null }>();
  private readonly sessionProfiles = new Map<string, VolumeProfile | null>();
  private readonly tpoProfiles = new Map<string, Tpo | null>();
  private readonly sessionCache: { candles: Candle[] | null; sessionOf: ((t: number) => number) | null; days: number[] } = {
    candles: null,
    sessionOf: null,
    days: [],
  };
  private readonly closeCache = {
    last: 0,
    sessions: null as TradingSession[] | null,
    dayOf: null as ((t: number) => number) | null,
    price: null as number | null,
  };
  private refLines: { price: number; from: number | null; label: string }[] = [];
  private byMouse = false;
  private picking: ((index: number) => void) | null = null;
  private focused = true;
  private syncedTime: number | null = null;
  private hoverAlert: string | null = null;
  private selectedAlert: string | null = null;
  private hoverTrade: string | null = null;
  private selectedId: string | null = null;
  private together: { lead: string; ids: Set<string> } | null = null;
  private reportedTogether: typeof this.together = null;
  private reportedSelection: string | null = null;
  private tradeLines: TradeLine[] = [];
  private extendedPrice: { price: number; phase: ExtendedPhase; delayed: boolean } | null = null;
  private barClose: ((time: number) => number | null) | null = null;
  private events: MarketEvent[] = [];
  private tradeMarks: TradeMark[] = [];
  private sourceChange: SourceChange | null = null;
  private markSpots: { x: number; y: number; lines: string[] }[] = [];
  private readonly markTip: HTMLDivElement;
  private tipLines: string[] | null = null;
  private tipShown: string[] | null = null;
  private readonly rangeProfiles = new Map<string, VolumeProfile | null>();
  private countdownTimer: ReturnType<typeof setInterval> | undefined;
  private countdownShown = false;
  private symbolLabel = '';
  private readonly reportedView = { from: NaN, to: NaN };
  private reportedCrosshair: number | null = null;
  private hoverHit: { drawing: Drawing; handle: Handle } | null = null;

  private hover: { x: number; y: number } | null = null;
  private keyIndex: number | null = null;
  private readonly announcer: HTMLDivElement;
  private announceTimer: ReturnType<typeof setTimeout> | undefined;
  private drag: DragState | null = null;
  private frame = 0;
  private readonly studyQueue = new MessageChannel();
  private studiesQueued = false;
  private readonly history = new History<Drawing[]>(100);
  private dragSnapshot: Drawing[] | null = null;
  private showDrawings = true;
  private defaults: Partial<Record<DrawingKind, DrawingStyle>> = {};
  private draftStage = 0;
  private readonly vwaps = new Map<number, AnchoredVwap>();
  private lastTouch = -Infinity;
  private menuFromTouch = false;
  private readonly touch = new TouchGestures({
    longPress: (x, y) => {
      if (this.drag?.kind === 'drawing') {
        this.drawings = this.dragSnapshot ?? this.drawings;
        this.dragSnapshot = null;
        this.drag = null;
      }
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
      this.openMenuAt(x, y, box.left + this.leftW + x, box.top + y);
    },
    tap: (x, y) => {
      if (this.pointing) {
        this.tipLines = this.hitMark(x, y);
        this.placeMarkTip();
      }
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
    this.markTip = document.createElement('div');
    this.markTip.className = 'mark-tip';
    this.markTip.hidden = true;
    container.appendChild(this.markTip);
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
      () => this.invalidate(),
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
    this.instances = [];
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

  setInterval(interval: Interval) {
    this.interval = interval;
  }

  onTimeframe(item: { frames?: Frames }) {
    return shownOn(item.frames, this.interval);
  }

  private unseen(d: Drawing) {
    return !!d.hidden || !this.onTimeframe(d);
  }

  setData(candles: Candle[], context: ComputeContext) {
    this.raw = BUILT.has(this.chartType) ? candles.slice() : null;
    this.candles = this.raw ? this.buildFrom(this.raw, this.boxFor(this.raw)) : candles.slice();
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
    this.sessionProfiles.clear();
    this.tpoProfiles.clear();
    for (const a of this.indicators()) {
      this.release(a);
    }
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
      a.runner.begin(this.candles, fresh.length);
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

  private boxFor(raw: Candle[]) {
    const fixed = this.renkoBox;
    if (fixed === null) {
      return priceBars.atrBox(raw);
    }
    let boxes = 0;
    let at = raw[0]?.close ?? 0;
    for (const c of raw) {
      const moved = Math.trunc((c.close - at) / fixed);
      at += moved * fixed;
      boxes += Math.abs(moved) + (this.chartType === 'range' ? Math.floor((c.high - c.low) / fixed) : 0);
    }
    return boxes > MAX_BOXES ? priceBars.atrBox(raw) : fixed;
  }

  private buildFrom(raw: Candle[], box: number) {
    const builder = (this.builder = priceBars.builderFor(this.chartType, box));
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
        if (!a.runner.upstream) {
          a.runner.commit(last);
        }
      }
      this.candles.push(c);
      if (following) {
        this.time.rightIndex += 1;
      }
    }
    this.updateDisplay(appended);
    const read = new Set<LineSource>();
    for (const a of this.order) {
      if (!a.runner.upstream) {
        this.tipIndicator(a, c);
        read.add(a.runner);
      }
    }
    this.follow(read);
    this.invalidate();
  }

  private follow(moved: Set<LineSource>) {
    for (const { runner } of this.order) {
      if (runner.upstream?.feeds.some((f) => f && moved.has(f.from))) {
        runner.follow(this.candles);
        moved.add(runner);
      }
    }
  }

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
          this.follow(new Set([a.runner]));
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

  strategies() {
    return this.indicators().flatMap((a) => {
      const report = a.inst.hidden ? null : a.runner.strategy;
      return report ? [{ uid: a.uid, name: a.runner.def.label(a.runner.params, a.runner.texts), report, runner: a.runner }] : [];
    });
  }

  lastCandle(): Candle | undefined {
    const candles = this.raw ?? this.candles;
    return candles[candles.length - 1];
  }

  firstCandle(): Candle | undefined {
    return (this.raw ?? this.candles)[0];
  }

  get loadedBars() {
    return (this.raw ?? this.candles).length;
  }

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

  setMarketNote(note: string | null) {
    if (note !== this.marketNote) {
      this.marketNote = note;
      this.invalidate();
    }
  }

  private release(a: ActiveIndicator) {
    clearTimeout(a.tipTimer);
    if (a.runner instanceof WorkerRunner) {
      a.runner.dispose();
    }
  }

  setIndicators(instances: IndicatorInstance[]) {
    this.instances = instances;
    this.paneSizes.clear();
    const existing = new Map<string, ActiveIndicator>(this.indicators().map((a) => [a.key, a]));
    const scales = new Map(this.subs.map((s) => [s.ind.key, s.scale]));
    const overlays: ActiveIndicator[] = [];
    const subs: SubPane[] = [];
    const active = new Map<string, ActiveIndicator>();
    const homes = new Map<string, string>();
    this.order = [];
    for (const inst of sourceOrder(instances)) {
      if (!this.onTimeframe(inst)) {
        continue;
      }
      const base = indicatorById(inst.id);
      const sources = Object.entries(inst.sources ?? {});
      const loading = base?.load?.();
      if (loading) {
        loading.then(() => this.setIndicators(this.instances)).catch(() => dispatchEvent(new Event(WORKER_FAILED)));
      }
      if (!base || loading || sources.some(([, s]) => !active.has(s.uid))) {
        continue;
      }
      const tf = inst.timeframe && supportsTimeframe(base) && intervalMs(inst.timeframe) > this.context.intervalMs ? inst.timeframe : '';
      let def = tf ? onTimeframe(base, tf) : base;
      const params = paramsOf(def, inst.params);
      const read = sources.map(([k, s]) => `${k}=${active.get(s.uid)!.key}/${s.line}`);
      const key = `${inst.uid}:${def.revision ?? 0}:${tf}:${JSON.stringify(params)}:${JSON.stringify(inst.texts ?? {})}:${read}`;
      let a = existing.get(key);
      existing.delete(key);
      if (!a) {
        if (read.length) {
          const { label } = def;
          const suffix = sourceLabel(instances, inst);
          def = { ...def, label: (p, texts, full) => label(p, texts, full) + suffix };
        }
        const feeds = def.inputs.filter((i) => i.source).map((i) => {
          const s = inst.sources?.[i.key];
          return s && { from: active.get(s.uid)!.runner, line: s.line };
        });
        a = { key, uid: inst.uid, inst, runner: this.runnerFor(def, params, inst.texts, feeds.some(Boolean) ? new Upstream(feeds) : null) };
        if (inst.hue) {
          for (const s of a.runner.series) {
            s.color = shiftHue(s.color, inst.hue);
          }
        }
        a.runner.begin(this.candles);
      }
      a.inst = inst;
      const home = def.overlay ? sources.map(([, s]) => homes.get(s.uid)).find(Boolean) : inst.uid;
      if (home) {
        homes.set(inst.uid, home);
      } else if (def.priceScale) {
        a.scale ??= new PriceScale();
      }
      active.set(inst.uid, a);
      this.order.push(a);
    }
    for (const { uid } of instances) {
      const a = active.get(uid);
      if (a && !homes.has(uid)) {
        overlays.push(a);
      } else if (a && homes.get(uid) === uid) {
        const guests = instances.flatMap((i) => (i.uid !== uid && homes.get(i.uid) === uid ? active.get(i.uid)! : []));
        subs.push({ ind: a, guests, scale: scales.get(a.key) ?? new PriceScale(0.12, 0.08) });
      }
    }
    for (const gone of existing.values()) {
      this.release(gone);
    }
    this.overlays = overlays;
    this.subs = subs;
    this.computeStudies(FIRST_STUDY_SLICE_MS);
    this.invalidate();
  }

  private runnerFor(def: IndicatorDef, params: Params, texts: Texts | undefined, upstream: Upstream | null) {
    const context = { ...this.context, intrabars: this.readIntrabars };
    if (def.source && workersAvailable()) {
      const runner: WorkerRunner = new WorkerRunner(def, params, context, (full) => {
        this.invalidate();
        if (full && this.handIntrabars(runner)) {
          this.computeStudies(FIRST_STUDY_SLICE_MS);
          return;
        }
        this.follow(new Set([runner]));
        if (full) {
          this.computeStudies(FIRST_STUDY_SLICE_MS);
          this.callbacks.onStudiesReady?.();
        }
      }, undefined, texts, upstream);
      for (const tf of def.intrabars ?? []) {
        const bars = this.intrabars.get(tf);
        if (bars) {
          runner.setIntrabars(tf, bars);
        }
      }
      return runner;
    }
    return new StudyRunner(def, params, context, texts, upstream);
  }

  setIntrabars(timeframe: string, bars: Candle[]) {
    this.intrabars.set(timeframe, bars);
    for (const a of this.indicators()) {
      if (wantsIntrabars(a, timeframe)) {
        if (a.runner instanceof WorkerRunner) {
          a.runner.setIntrabars(timeframe, bars);
        }
        a.runner.begin(this.candles);
      }
    }
    this.computeStudies(FIRST_STUDY_SLICE_MS);
    this.invalidate();
  }

  updateIntrabar(timeframe: string, bar: Candle) {
    const list = this.intrabars.get(timeframe);
    if (!list) {
      return;
    }
    mergeIntrabar(list, bar);
    for (const a of this.indicators()) {
      if (a.runner instanceof WorkerRunner && wantsIntrabars(a, timeframe)) {
        a.runner.updateIntrabar(timeframe, bar);
      }
    }
  }

  clearIntrabars() {
    this.intrabars.clear();
  }

  private handIntrabars(runner: WorkerRunner) {
    let handed = false;
    for (const tf of runner.intrabars) {
      const bars = this.intrabars.get(tf);
      if (bars && !runner.given.has(tf)) {
        runner.setIntrabars(tf, bars);
        handed = true;
      }
    }
    if (handed) {
      runner.begin(this.candles);
    }
    return handed;
  }

  wantedIntrabars() {
    const out = new Set<string>();
    for (const a of this.indicators()) {
      for (const tf of [...(a.runner.def.intrabars ?? []), ...a.runner.intrabars]) {
        out.add(tf);
      }
    }
    return [...out];
  }

  refreshTimeframes(intervals: string[]) {
    for (const a of this.indicators()) {
      if (a.inst.timeframe && intervals.includes(a.inst.timeframe)) {
        a.runner.begin(this.candles);
      }
    }
    this.computeStudies(FIRST_STUDY_SLICE_MS);
    this.invalidate();
  }

  refreshFetched() {
    for (const a of this.indicators()) {
      if (fromOutside(a.runner.def)) {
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
    for (const a of this.order) {
      const { upstream } = a.runner;
      if (upstream && upstream.settled < 0) {
        continue;
      }
      if (upstream?.outdated) {
        a.runner.begin(this.candles);
      }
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
    const atEnd = anchor >= this.candles.length - 1;
    time.maxSpacing = type === 'footprint' ? FOOTPRINT_MAX_SPACING : MAX_SPACING;
    time.barSpacing = type === 'footprint' ? Math.max(time.barSpacing, FOOTPRINT_SPACING) : Math.min(time.barSpacing, MAX_SPACING);
    if (atEnd) {
      time.scrollToEnd(this.candles.length);
    } else {
      time.rightIndex = anchor;
    }
  }

  setFootprint(footprint: Footprint | null, note = '') {
    this.footprint = footprint;
    this.footprintNote = note;
    if (this.chartType === 'footprint') {
      this.invalidate();
    }
  }

  setFunding(funding: Funding | null) {
    this.funding = funding;
    this.invalidate();
  }

  setBookHeat(heat: BookHeat | null) {
    this.bookHeat = heat;
    this.invalidate();
  }

  setLayer(layer: ChartLayer | null, ahead = 0, follow = false) {
    this.layer = layer;
    this.time.ahead = ahead;
    if (follow && this.time.rightIndex >= this.candles.length - 1) {
      this.time.scrollToEnd(this.candles.length);
    }
    this.invalidate();
  }

  setLiquidations(liquidations: Liquidations | null) {
    this.liquidations = liquidations;
    this.invalidate();
  }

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

  get pricePrecision() {
    return this.precision;
  }

  get scaleMode() {
    return this.main.mode;
  }

  get scaleFlipped() {
    return this.main.flipped;
  }

  setScaleFlipped(flipped: boolean) {
    if (this.main.flipped === flipped) {
      return;
    }
    this.main.flipped = flipped;
    this.callbacks.onScaleFlip?.(flipped);
    this.invalidate();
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
      priceBars.kagiFrom(this.candles, this.kagiThick, this.kagiSwitch, 0);
    }
    if (this.chartType !== 'heikin') {
      return;
    }
    for (const c of this.candles) {
      this.ha.push(heikinAshi(c, this.ha[this.ha.length - 1]));
    }
  }

  private updateDisplay(appended: boolean) {
    if (this.chartType === 'kagi') {
      priceBars.kagiFrom(this.candles, this.kagiThick, this.kagiSwitch, Math.max(0, this.candles.length - (appended ? 2 : 1)));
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

  setLook(name: ThemeName, look: ChartLook) {
    this.look = look;
    this.theme = themed(name, look);
    const { style } = this.container;
    const own = { '--bg': this.theme.background, '--text': this.theme.text, '--muted': this.theme.textMuted, '--border': this.theme.border };
    for (const [variable, color] of Object.entries(own)) {
      if (look.colors[name].background) {
        style.setProperty(variable, color);
      } else {
        style.removeProperty(variable);
      }
    }
    this.invalidate();
  }

  get colors(): Theme {
    return this.theme;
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
    ctx.setLineDash(CROSSHAIR_DASH[this.look.crosshair]);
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

  setEvents(events: MarketEvent[]) {
    this.events = events;
    this.invalidate();
  }

  setSourceChange(change: SourceChange | null) {
    this.sourceChange = change;
    this.invalidate();
  }

  private drawSourceChange(from: number, to: number) {
    const change = this.sourceChange;
    if (!change || BUILT.has(this.chartType)) {
      return;
    }
    const i = Math.ceil(this.timeToIndex(change.time) - 1e-9);
    if (i < from || i > to || i >= this.candles.length) {
      return;
    }
    const { ctx, theme, main } = this;
    const x = this.time.x(i) - this.time.barSpacing / 2;
    const y = main.top + main.height - 10;
    ctx.strokeStyle = theme.textMuted;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, main.top);
    ctx.lineTo(x, main.top + main.height);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = theme.textMuted;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, 2 * Math.PI);
    ctx.fill();
    ctx.fillStyle = theme.background;
    ctx.font = `600 10px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('?', x, y + 0.5);
    this.markSpots.push({ x, y, lines: change.lines });
  }

  setTradeMarks(marks: TradeMark[]) {
    if (JSON.stringify(marks) === JSON.stringify(this.tradeMarks)) {
      return;
    }
    this.tradeMarks = marks;
    this.invalidate();
  }

  private drawEvents(from: number, to: number) {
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
      this.markSpots.push({ x, y, lines: event.lines });
    }
  }

  private drawTradeMarks(from: number, to: number) {
    if (!this.tradeMarks.length || BUILT.has(this.chartType)) {
      return;
    }
    const { ctx, theme } = this;
    const last = this.candles.length - 1;
    let barAt = NaN;
    let buys = 0;
    let sells = 0;
    ctx.font = `600 10px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const mark of this.tradeMarks) {
      const i = tradeBar(this.candles, Math.floor(this.timeToIndex(mark.time) + 1e-9), mark.time);
      if (i < from || i > to || i < 0 || i > last) {
        continue;
      }
      if (i !== barAt) {
        barAt = i;
        buys = 0;
        sells = 0;
      }
      const buy = mark.side === 'buy';
      const dir = buy === this.main.flipped ? -1 : 1;
      const x = this.time.x(i);
      const tip = this.main.y(buy ? this.candles[i].low : this.candles[i].high) + dir * (5 + 22 * (buy ? buys++ : sells++));
      ctx.fillStyle = buy ? theme.up : theme.down;
      ctx.beginPath();
      ctx.moveTo(x, tip);
      ctx.lineTo(x - 5, tip + dir * 7);
      ctx.lineTo(x + 5, tip + dir * 7);
      ctx.fill();
      ctx.fillText(buy ? 'B' : 'S', x, tip + dir * 13);
      this.markSpots.push({ x, y: tip + dir * 8, lines: mark.lines });
    }
  }

  private hitMark(x: number, y: number) {
    return this.markSpots.find((s) => Math.hypot(x - s.x, y - s.y) <= 10)?.lines ?? null;
  }

  private placeMarkTip() {
    const spot = this.tipLines && this.markSpots.find((s) => s.lines === this.tipLines);
    const tip = this.markTip;
    tip.hidden = !spot;
    if (!spot) {
      this.tipLines = null;
      return;
    }
    if (this.tipShown !== spot.lines) {
      this.tipShown = spot.lines;
      tip.replaceChildren(
        ...spot.lines.map((line) => {
          const row = document.createElement('div');
          row.textContent = line;
          return row;
        }),
      );
    }
    const [w, h] = [tip.offsetWidth, tip.offsetHeight];
    const above = spot.y - h - 14;
    tip.style.left = `${this.leftW + Math.max(4, Math.min(this.plotW - w - 4, spot.x - w / 2))}px`;
    tip.style.top = `${above >= 4 ? above : spot.y + 14}px`;
  }

  setBarClose(barClose: ((time: number) => number | null) | null) {
    this.barClose = barClose;
    clearInterval(this.countdownTimer);
    if (barClose) {
      this.countdownTimer = setInterval(() => this.countdownShown && this.invalidateOverlay(), 1000);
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
    if (l.tone === 'holding') {
      return this.theme.holding;
    }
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
      ctx.strokeStyle = l.tone === 'holding' ? this.theme.holdingLine : color;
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
      ctx.fillStyle = textOn(color);
      ctx.fillText(l.label, this.plotW - w - 64, Math.round(y) + 0.5);
    }
    ctx.lineWidth = 1;
  }

  setAlertLines(lines: AlertLine[]) {
    if (this.drag?.kind === 'alert') {
      return;
    }
    this.alertLines = lines.map((l) => ({ ...l }));
    if (!this.alertLines.some((a) => a.id === this.selectedAlert)) {
      this.selectedAlert = null;
    }
    this.invalidate();
  }

  setMagnet(on: boolean) {
    this.magnet = on;
  }

  setTouchOffset(on: boolean) {
    this.touchOffset = on;
  }

  private placing(e: PointerEvent, y: number) {
    return this.touchOffset && e.pointerType === 'touch' ? Math.max(0, y - TOUCH_OFFSET) : y;
  }

  get activeTool() {
    return this.tool;
  }

  private get pointing() {
    return isPointer(this.tool);
  }

  setTool(tool: Tool) {
    this.tool = tool;
    if (isPointer(tool)) {
      this.pointer = tool;
    }
    this.draft = null;
    this.draftOrigin = null;
    this.draftStage = 0;
    this.canvas.style.cursor = this.pointing ? 'default' : 'crosshair';
    this.callbacks.onToolChange?.(tool);
    if (!this.pointing) {
      this.needDrawingRender();
    }
    this.invalidate();
  }

  private needDrawingRender() {
    if (!drawingRender) {
      loadDrawingRender().then(
        () => this.invalidate(),
        () => {},
      );
    }
  }

  setDrawings(drawings: Drawing[]) {
    this.drawings = drawings.map((d) => ({ ...d }));
    if (this.drawings.length) {
      this.needDrawingRender();
    }
    this.selectedId = null;
    this.hoverHit = null;
    this.history.clear();
    this.notifyHistory();
    this.invalidate();
  }

  cancelDraft() {
    this.draft = null;
    this.draftOrigin = null;
    this.draftStage = 0;
    this.transient = null;
    this.dragSnapshot = null;
    if (this.drag?.kind === 'drawing') {
      this.drag = null;
    }
    this.invalidate();
  }

  clearDrawings() {
    if (this.removableDrawings() === 0) {
      return;
    }
    this.record();
    this.drawings = this.drawings.filter((d) => d.locked);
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

  get selectedDrawings(): string[] {
    return this.selectedId === null ? [] : [...(this.together?.lead === this.selectedId ? this.together.ids : [this.selectedId])];
  }

  selectDrawings(ids: string[]) {
    const wanted = new Set(ids);
    const lead = this.showDrawings ? this.drawings.filter((d) => wanted.has(d.id) && !this.unseen(d)).at(-1) : undefined;
    this.selectedId = lead?.id ?? null;
    this.together = lead && wanted.size > 1 ? { lead: lead.id, ids: wanted } : null;
    this.invalidate();
  }

  private isSelected(id: string) {
    return id === this.selectedId || (!!this.together && this.together.lead === this.selectedId && this.together.ids.has(id));
  }

  private toggleSelected(id: string) {
    const ids = this.selectedDrawings;
    this.selectDrawings(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  }

  private selectHit(id: string) {
    if (this.together && this.isSelected(id)) {
      this.together.lead = id;
    } else {
      this.together = null;
    }
    this.selectedId = id;
  }

  getDrawing(id: string): Drawing | undefined {
    const d = this.drawings.find((x) => x.id === id);
    return d && structuredClone(d);
  }

  updateDrawing(id: string, change: (d: Drawing) => Drawing) {
    this.updateDrawings([id], change);
  }

  updateDrawings(ids: string[], change: (d: Drawing) => Drawing) {
    const wanted = new Set(ids);
    if (!this.drawings.some((d) => wanted.has(d.id))) {
      return;
    }
    const changed = this.drawings.map((d) => (wanted.has(d.id) ? change(structuredClone(d)) : d));
    if (JSON.stringify(changed) === JSON.stringify(this.drawings)) {
      return;
    }
    this.record();
    this.drawings = changed;
    const selected = this.drawings.find((d) => d.id === this.selectedId);
    if (selected && this.unseen(selected)) {
      this.selectedId = null;
    }
    this.emitDrawings();
    this.invalidate();
  }

  private drawingsOf(ids: string[]) {
    const wanted = new Set(ids);
    return this.drawings.filter((d) => wanted.has(d.id));
  }

  cloneDrawings(ids: string[]) {
    this.placeCopies(this.drawingsOf(ids));
  }

  private placeCopies(drawings: Drawing[]) {
    this.record();
    const shift = (t: number) => this.indexToTime(this.timeToIndex(t) + 5);
    const copies = drawings.map((d) => offsetDrawing(d, shift, -(this.main.max - this.main.min) * 0.03));
    this.drawings.push(...copies);
    this.selectDrawings(copies.map((d) => d.id));
    this.emitDrawings();
    return structuredClone(copies);
  }

  editText(id: string) {
    const d = this.drawings.find((x): x is Note => x.id === id && isNote(x));
    if (!d || !drawingRender) {
      return;
    }
    const b = drawingRender.textBox(this.drawingView(), d);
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
    if (drawings.length) {
      this.needDrawingRender();
    }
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
    this.needDrawingRender();
    this.record();
    this.drawings.push(d);
    this.selectedId = d.id;
    this.emitDrawings();
    this.callbacks.onDrawingAdded?.(d);
  }

  hasDrawings() {
    return this.drawings.length > 0;
  }

  drawingCount() {
    return this.drawings.length;
  }

  removableDrawings() {
    return this.drawings.reduce((n, d) => (d.locked ? n : n + 1), 0);
  }

  addHorizontalLine(price: number) {
    this.commitDrawing(this.styled({ id: newId(), kind: 'hline', price }));
    this.invalidate();
  }

  deleteDrawing(id: string) {
    this.deleteDrawings([id]);
  }

  deleteDrawings(ids: string[]) {
    const gone = new Set(this.drawings.flatMap((d) => (ids.includes(d.id) && !d.locked ? [d.id] : [])));
    if (!gone.size) {
      return;
    }
    this.record();
    this.drawings = this.drawings.filter((d) => !gone.has(d.id));
    if (this.selectedId !== null && gone.has(this.selectedId)) {
      this.selectedId = null;
    }
    this.hoverHit = null;
    this.emitDrawings();
    this.invalidate();
  }

  autoScale(indicatorUid?: string) {
    const scale = indicatorUid ? this.subs.find((s) => membersOf(s).some((a) => a.uid === indicatorUid))?.scale : this.main;
    if (scale) {
      scale.auto = true;
    }
    this.invalidate();
  }

  setExtendedPrice(quote: { price: number; phase: ExtendedPhase; delayed: boolean } | null) {
    const was = this.extendedPrice;
    if (was === quote || (was && quote && was.price === quote.price && was.phase === quote.phase && was.delayed === quote.delayed)) {
      return;
    }
    this.extendedPrice = quote;
    this.invalidate();
  }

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

  showTimeRange(from: number, to: number) {
    if (this.candles.length === 0 || this.time.width === 0 || !(to > from)) {
      return;
    }
    const i0 = this.timeToIndex(from);
    const i1 = this.timeToIndex(to);
    const spacing = this.time.width / Math.max(1e-9, i1 - i0);
    this.time.barSpacing = clamp(spacing, this.time.minSpacing, this.time.maxSpacing);
    this.time.rightIndex = (i0 + i1) / 2 + this.time.width / this.time.barSpacing / 2;
    this.time.constrain(this.candles.length);
    Object.assign(this.reportedView, this.viewRange());
    this.invalidate();
  }

  // The time in the middle of the screen, or null while the newest bar is in view.
  get heldTime() {
    const n = this.candles.length;
    if (n === 0 || this.time.width === 0 || this.time.rightIndex >= n - 1) {
      return null;
    }
    return this.indexToTime(this.time.index(this.time.width / 2));
  }

  showTime(t: number) {
    if (this.candles.length === 0 || this.time.width === 0) {
      return;
    }
    this.time.rightIndex = this.timeToIndex(t) + this.time.width / this.time.barSpacing / 2;
    this.time.constrain(this.candles.length);
    this.invalidate();
    this.reportView();
  }

  private zoomTo(x1: number, x2: number) {
    const [from, to] = [this.time.index(Math.min(x1, x2)), this.time.index(Math.max(x1, x2))];
    if (Math.abs(x2 - x1) < 4) {
      return;
    }
    const t = this.time;
    t.barSpacing = clamp(this.plotW / Math.max(1, to - from), t.minSpacing, t.maxSpacing);
    t.rightIndex = (from + to) / 2 + this.plotW / 2 / t.barSpacing;
    t.constrain(this.candles.length);
    this.main.auto = true;
  }

  resetView() {
    this.time.barSpacing = this.chartType === 'footprint' ? FOOTPRINT_SPACING : DEFAULT_SPACING;
    this.time.scrollToEnd(this.candles.length);
    this.main.auto = true;
    for (const s of this.subs) {
      s.scale.auto = true;
    }
    this.invalidate();
  }

  private indicators(): ActiveIndicator[] {
    return [...this.overlays, ...this.subs.flatMap(membersOf)];
  }

  // Canvases pick up a changed or newly loaded font only when redrawn.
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
      if (this.selectedId !== this.reportedSelection || this.together !== this.reportedTogether) {
        this.reportedSelection = this.selectedId;
        this.reportedTogether = this.together;
        this.callbacks.onSelectionChange?.(this.selectedDrawings);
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
    const last = this.lastCandle();
    const narrow = this.width < NARROW;
    this.narrow = narrow;
    ctx.font = this.axisFont;
    const axisWidth = (v: number, precision: number) =>
      Math.ceil(Math.max(44, ctx.measureText(formatPrice(v * (narrow ? 1.1 : 1.5), precision)).width) + (narrow ? 10 : 20));
    this.axisW = axisWidth(last ? last.close : 1000, this.precision);
    const left = this.overlays.find((o) => o.scale && o.runner.def.priceScale === 'left' && !o.inst.hidden);
    const leftValue = left ? lastFinite(left.runner.series[0]?.values ?? []) : NaN;
    this.leftScale = Number.isFinite(leftValue) ? left?.scale : undefined;
    this.leftW = this.leftScale ? axisWidth(leftValue, pricePrecision(leftValue)) : 0;
    this.plotW = Math.max(0, this.width - this.leftW - this.axisW);
    this.plotH = Math.max(0, this.height - TIME_AXIS_H);
    if (this.time.width !== this.plotW) {
      this.time.width = this.plotW;
      this.time.constrain(this.candles.length);
    }

    let shown = 0;
    for (const s of this.subs) {
      if (!folded(s)) {
        shown++;
      }
    }
    const compact = narrow || this.height < SHORT;
    this.compact = compact;
    const foldedH = this.legend.closed ? 0 : compact ? COLLAPSED_SUB_H_COMPACT : COLLAPSED_SUB_H;
    const room = Math.max(0, this.plotH - (this.subs.length - shown) * foldedH);
    const subH = shown ? Math.min(compact ? 110 : 160, Math.floor(room * (compact ? 0.13 : 0.2)), Math.floor((room * 0.5) / shown)) : 0;
    this.paneRoom = room;
    const heights = this.subs.map((s) => {
      const size = this.paneSizes.get(s.ind.uid) ?? s.ind.inst.size;
      return folded(s) ? foldedH : size === undefined ? subH : Math.max(MIN_SUB_H, Math.round(size * room));
    });
    let panes = 0;
    for (const [k, s] of this.subs.entries()) {
      panes += folded(s) ? 0 : heights[k];
    }
    const fit = Math.min(1, (room * (1 - MIN_MAIN_SHARE)) / Math.max(1, panes));
    let top = room;
    for (const [k, s] of this.subs.entries()) {
      if (!folded(s)) {
        heights[k] = Math.floor(heights[k] * fit);
        top -= heights[k];
      }
    }
    this.main.top = 0;
    this.main.height = top;
    for (const [k, s] of this.subs.entries()) {
      s.scale.top = top;
      s.scale.height = heights[k];
      s.scale.clearTop = compact ? LEGEND_ROW_ROOM_COMPACT : LEGEND_ROW_ROOM;
      top += s.scale.height;
    }
  }

  private autoscale(from: number, to: number) {
    const c = this.bars();
    this.main.setMarginBottom(this.showVolume && !this.footprintShown() ? MARGIN_OVER_VOLUME : MARGIN_BOTTOM);
    if (this.main.auto) {
      const closeOnly = CLOSE_ONLY.has(this.chartType);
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
      [lo, hi] = this.layer?.extend(lo, hi, this.indexToTime(this.time.rightIndex)) ?? [lo, hi];
      for (const o of this.overlays) {
        if (o.runner.def.autoscale === false || o.scale || o.inst.hidden) {
          continue;
        }
        o.runner.series.forEach((s, k) => {
          if (!studyRender.styleOf(o, k).hidden) {
            [lo, hi] = extend(s, Math.max(from, this.reachedPrice(s, c)), to, lo, hi);
          }
        });
      }
      this.main.fit(lo, hi);
    }
    for (const o of this.overlays) {
      if (o.scale) {
        [o.scale.top, o.scale.height] = [this.main.top, this.main.height];
        let [lo, hi] = [Infinity, -Infinity];
        o.runner.series.forEach((s, k) => {
          if (!studyRender.styleOf(o, k).hidden) {
            [lo, hi] = extend(s, from, to, lo, hi);
          }
        });
        o.scale.fit(lo, hi);
      }
    }
    for (const sub of this.subs) {
      if (!sub.scale.auto) {
        continue;
      }
      const fixed = sub.ind.runner.def.range;
      let [lo, hi] = fixed ?? [Infinity, -Infinity];
      for (const a of membersOf(sub)) {
        if (a === sub.ind ? fixed : a.inst.hidden) {
          continue;
        }
        a.runner.series.forEach((s, k) => {
          if (studyRender.styleOf(a, k).hidden) {
            return;
          }
          if (s.style === 'histogram') {
            [lo, hi] = [Math.min(lo, 0), Math.max(hi, 0)];
          }
          [lo, hi] = extend(s, from, to, lo, hi);
        });
      }
      sub.scale.fit(lo, hi);
    }
  }

  private reachedPrice(s: RunnerSeries, c: Candle[]) {
    const known = this.reached.get(s);
    if (known && known.values === s.values && known.start === c[0].time && (known.at < Infinity || known.length === c.length)) {
      return known.at;
    }
    const at = reachesPrice(s, c);
    if (at !== null) {
      this.reached.set(s, { values: s.values, start: c[0].time, length: c.length, at });
    }
    return at ?? 0;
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
    ctx.translate(this.leftW, 0);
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
    this.findRefLines(from, to);
    this.renderCorner();

    this.drawExtendedHours(from, to);
    const timeTicks = this.timeTicks(from, to);
    this.timeLabels = timeTicks;
    ctx.lineWidth = 1;
    if (this.look.vertGrid) {
      ctx.strokeStyle = theme.vertGrid;
      ctx.beginPath();
      for (const t of timeTicks) {
        ctx.moveTo(crisp(t.x), 0);
        ctx.lineTo(crisp(t.x), this.plotH);
      }
      ctx.stroke();
    }

    const mainTicks = this.mainTicks();
    this.horizontalGrid(this.main, mainTicks.ticks);
    this.clip(this.main, () => {
      for (const o of this.overlays) {
        this.drawBackgrounds(o, this.main, from, to);
      }
      if (this.bookHeat && !BUILT.has(this.chartType)) {
        this.lib(heatLib)?.drawBookHeat(ctx, this.bookHeat, this.candles, from, to, this.time, this.main, this.plotW);
      }
      if (this.showVolume && !this.footprintShown()) {
        this.drawVolume(from, to);
      }
      this.layer?.draw(this.drawingView());
      this.drawPriceSeries(from, to);
      this.drawComparisons(from, to);
      for (const o of this.overlays) {
        this.drawIndicator(o, o.scale ?? this.main);
      }
      this.drawRefLines();
      this.drawLastPriceLine();
      this.drawAlertLines();
      this.drawTradeLines();
      this.markSpots = [];
      this.drawEvents(from, to);
      this.drawTradeMarks(from, to);
      this.drawSourceChange(from, to);
      if (this.tipLines) {
        this.placeMarkTip();
      }
      if (this.liquidations && !BUILT.has(this.chartType)) {
        drawLiquidations(ctx, this.liquidations, this.candles, from, to, this.time, this.main, theme);
      }
      this.drawDrawings();
    });

    const subTicks = this.subs.map((s) => {
      if (folded(s)) {
        return { ticks: [], step: 1 };
      }
      const t = priceTicks(s.scale.min, s.scale.max, s.scale.height);
      this.horizontalGrid(s.scale, t.ticks);
      this.clip(s.scale, () => {
        for (const a of membersOf(s)) {
          this.drawBackgrounds(a, s.scale, from, to);
          this.drawIndicator(a, s.scale);
        }
      });
      return t;
    });

    ctx.strokeStyle = theme.border;
    ctx.beginPath();
    for (const s of this.subs) {
      ctx.moveTo(-this.leftW, crisp(s.scale.top));
      ctx.lineTo(this.width, crisp(s.scale.top));
    }
    ctx.moveTo(crisp(this.plotW), 0);
    ctx.lineTo(crisp(this.plotW), this.plotH);
    if (this.leftW) {
      ctx.moveTo(-0.5, 0);
      ctx.lineTo(-0.5, this.plotH);
    }
    ctx.moveTo(-this.leftW, crisp(this.plotH));
    ctx.lineTo(this.width, crisp(this.plotH));
    ctx.stroke();

    const leftScale = this.leftScale;
    if (leftScale) {
      const t = priceTicks(leftScale.min, leftScale.max, leftScale.height);
      const prec = stepPrecision(t.step);
      this.leftAxis = { scale: leftScale, ticks: t.ticks, label: (p) => formatPrice(p, prec) };
    } else {
      this.leftAxis = null;
    }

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
    ctx.setTransform(this.dpr, 0, 0, this.dpr, this.leftW * this.dpr, 0);
    if (this.keyIndex !== null) {
      const i = Math.min(this.keyIndex, n - 1);
      this.hover = { x: this.time.x(i), y: this.main.y(this.bars()[i].close) };
    }
    this.ctx = ctx;
    try {
      this.drawAxes();
      this.drawPickShade();
      this.drawSyncedTime();
      this.drawDragBox();
      this.drawCrosshair();
    } finally {
      this.ctx = this.baseCtx;
    }
    this.updateLegend();
  }

  private drawAxes() {
    const { ctx, theme } = this;
    for (const p of this.priceLabels) {
      this.priceAxisLabels(p.scale, p.ticks, p.label);
    }
    if (this.leftAxis) {
      this.priceAxisLabels(this.leftAxis.scale, this.leftAxis.ticks, this.leftAxis.label, true);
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
    if (!this.look.horzGrid) {
      return;
    }
    const { ctx } = this;
    ctx.strokeStyle = this.theme.horzGrid;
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
    if (mode === 'percent' || mode === 'indexed') {
      const zero = mode === 'percent' ? 100 : 0;
      const shares = priceTicks((min / base) * 100 - zero, (max / base) * 100 - zero, height);
      const prec = stepPrecision(shares.step);
      return {
        ticks: shares.ticks.map((v) => (base * (v + zero)) / 100),
        label: (p) => `${formatPrice((p / base) * 100 - zero, prec)}${zero ? '%' : ''}`,
      };
    }
    const log = mode === 'log' ? logTicks(min, max, height) : null;
    if (log) {
      return { ticks: log, label: (p) => formatPrice(p, p >= 1 ? 0 : stepPrecision(p / 10)) };
    }
    const linear = priceTicks(min, max, height);
    const prec = stepPrecision(linear.step);
    const ticks = this.main.positive ? linear.ticks.filter((p) => p >= 0) : linear.ticks;
    return { ticks, label: (p) => formatPrice(p, prec) };
  }

  private mainLabel(p: number) {
    if (this.main.mode === 'percent') {
      return `${formatPrice((p / this.main.base - 1) * 100, 2)}%`;
    }
    return this.main.mode === 'indexed' ? formatPrice((p / this.main.base) * 100, 2) : formatPrice(p, this.precision);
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

  private priceAxisLabels(scale: PriceScale, ticks: number[], label: (p: number) => string, left = false) {
    const { ctx } = this;
    const avoid: [number, number][] = [];
    const clear = (y: number, below = 0) => avoid.push([y - 14, y + 14 + below]);
    const last = this.lastCandle();
    if (last && scale === this.main) {
      clear(this.main.y(last.close), this.countdownShown ? COUNTDOWN_H : 0);
    }
    if (this.extendedPrice && scale === this.main) {
      clear(this.main.y(this.extendedPrice.price));
    }
    if (this.hover && this.hover.x < this.plotW && this.hover.y < this.plotH) {
      clear(this.hover.y);
    }

    ctx.fillStyle = this.theme.text;
    ctx.font = this.axisFont;
    ctx.textAlign = left ? 'right' : 'left';
    ctx.textBaseline = 'middle';
    const x = left ? -this.axisPad : this.plotW + this.axisPad;
    for (const p of ticks) {
      const y = scale.y(p);
      if (y < scale.top + 8 || y > scale.top + scale.height - 8) {
        continue;
      }
      if (avoid.some(([lo, hi]) => y > lo && y < hi)) {
        continue;
      }
      ctx.fillText(label(p), x, y);
    }
  }

  private get axisFont() {
    return this.narrow ? FONT_SMALL : FONT;
  }

  private get axisPad() {
    return this.narrow ? 6 : 8;
  }

  private timeTicks(from: number, to: number) {
    const step = chooseTimeStep(this.time.barSpacing, this.context.intervalMs);
    const out: { x: number; label: string }[] = [];
    const dayOf = (t: number) => Math.floor((t + this.zone.offset(t)) / DAY_MS);
    let prevKey = from > 0 ? timeBucket(this.candles[from - 1].time, step, this.zone) : NaN;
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
    if (CLOSE_LINES.has(type)) {
      this.drawCloseLine(from, to);
    } else if (SHAPED.has(type) && !(type === 'pnf' && this.boxSize <= 0)) {
      this.drawShaped(from, to);
    } else if (type === 'hollow') {
      this.drawHollow(from, to);
    } else if (type === 'footprint') {
      this.drawFootprint(from, to);
    } else if (type === 'tpo') {
      this.drawTpo(from, to);
    } else {
      this.drawCandles(from, to);
    }
  }

  private drawShaped(from: number, to: number) {
    const lib = this.lib(barLib);
    if (!lib) {
      return;
    }
    const { ctx, theme, main, time, chartType: type } = this;
    if (type === 'kagi') {
      lib.drawKagi(ctx, theme, main, time, this.candles, this.kagiThick, this.kagiSwitch, from, to);
    } else if (type === 'pnf') {
      lib.drawPointFigure(ctx, theme, main, time, this.candles, this.boxSize, from, to);
    } else if (type === 'hlcarea') {
      lib.drawHlcArea(ctx, theme, main, time, this.bars(), from, to);
    } else if (type === 'highlow') {
      const label = (p: number) => formatPrice(p, this.precision);
      lib.drawHighLow(ctx, theme, main, time, this.bars(), from, to, studyRender.bodyWidth(time), label);
    } else {
      lib.drawColumns(ctx, theme, main, time, this.bars(), from, to, studyRender.bodyWidth(time));
    }
  }

  private closePath(from: number, to: number) {
    const path = new Path2D();
    const c = this.bars();
    const step = this.chartType === 'stepline';
    for (let i = from; i <= to; i++) {
      const x = this.time.x(i);
      const y = this.main.y(c[i].close);
      if (i === from) {
        path.moveTo(x, y);
      } else if (step) {
        path.lineTo(x, this.main.y(c[i - 1].close));
        path.lineTo(x, y);
      } else {
        path.lineTo(x, y);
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
    if (this.chartType === 'linemarkers') {
      const r = Math.min(4, Math.max(2.5, time.barSpacing * 0.4));
      const c = this.bars();
      const dots = new Path2D();
      for (let i = from; i <= to; i++) {
        const x = time.x(i);
        const y = main.y(c[i].close);
        dots.moveTo(x + r, y);
        dots.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fillStyle = theme.line;
      ctx.fill(dots);
    }
  }


  private lib<T>(source: Lazy<T>) {
    const lib = source.get();
    if (!lib) {
      void source.load().then((loaded) => loaded && this.invalidate());
    }
    return lib;
  }

  private footprintShown() {
    const fp = this.footprint;
    if (this.chartType !== 'footprint' || !fp || fp.step <= 0) {
      return false;
    }
    const lib = this.lib(footprintLib);
    return !!lib && this.time.barSpacing >= lib.MIN_SPACING;
  }

  private drawFootprint(from: number, to: number) {
    const fp = this.footprint;
    const wide = this.footprintShown();
    if (wide) {
      footprintLib.get()!.drawFootprints(this.ctx, fp!, this.candles, from, to, this.time, this.main, this.theme);
    }
    this.drawCandles(from, to, wide ? fp : null);
    const note = this.footprintNote || (fp ? (wide ? this.footprintCoverage(fp, from) : 'Zoom in to see the volume at each price') : '');
    if (note) {
      const { ctx } = this;
      ctx.font = FONT;
      ctx.fillStyle = this.theme.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(note, 8, this.main.top + this.main.height - 6);
    }
  }

  private drawTpo(from: number, to: number) {
    const { ctx, theme, main, time } = this;
    const c = this.candles;
    const interval = this.context.intervalMs;
    if (interval >= DAY_MS) {
      this.drawCandles(from, to);
      ctx.font = FONT;
      ctx.fillStyle = theme.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText('TPO needs an intraday interval', 8, main.top + main.height - 6);
      return;
    }
    const tpo = this.lib(tpoLib);
    if (!tpo) {
      return;
    }
    const days = this.sessionDays();
    const block = Math.max(tpo.TPO_BLOCK_MS, interval);
    const step = tpo.tpoRowSize(c, to, 10 ** -this.precision);
    const cellW = (time.barSpacing * block) / interval;
    let start = from;
    while (start > 0 && days[start - 1] === days[from]) {
      start--;
    }
    while (start <= to) {
      let end = start;
      while (end + 1 < c.length && days[end + 1] === days[start]) {
        end++;
      }
      const p = this.tpoSession(tpo, start, end, step, block);
      if (p) {
        tpo.drawTpo(ctx, theme, main, p, step, time.x(start) - time.barSpacing / 2, cellW);
      }
      start = end + 1;
    }
  }

  private tpoSession(tpo: typeof import('./tpo'), start: number, end: number, step: number, block: number) {
    const c = this.candles;
    const last = c[end];
    const key = `tpo|${c[start].time}|${end - start}|${step}|${block}${end === c.length - 1 ? `|${last.high}|${last.low}` : ''}`;
    const cached = this.tpoProfiles.get(key);
    if (cached !== undefined) {
      return cached;
    }
    if (this.tpoProfiles.size > 512) {
      this.tpoProfiles.clear();
    }
    const profile = tpo.tpoProfile(c, start, end, step, block);
    this.tpoProfiles.set(key, profile);
    return profile;
  }

  private footprintCoverage(fp: Footprint, from: number) {
    const first = this.candles[from];
    if (!first || first.time > fp.from || !(fp.start > -Infinity)) {
      return '';
    }
    if (fp.loading) {
      return fp.start < Infinity ? `Loading trades · back to ${formatCrosshairTime(fp.start, MINUTE_MS, this.zone)}` : 'Loading trades…';
    }
    return `Trades from ${formatCrosshairTime(fp.start, MINUTE_MS, this.zone)} · earlier bars show candles`;
  }

  private drawCandles(from: number, to: number, skip: Footprint | null = null) {
    const { ctx, theme, main, time } = this;
    const c = this.bars();
    const bodyW = studyRender.bodyWidth(this.time);
    const tick = Math.max(1, Math.floor(time.barSpacing * 0.35));
    const tint = skip ? null : this.barTint();
    let meanVolume = 0;
    if (this.chartType === 'volcandles') {
      for (let i = from; i <= to; i++) {
        meanVolume += c[i].volume / (to - from + 1);
      }
    }
    const widest = Math.max(bodyW, Math.min(time.barSpacing - 1, bodyW * 2));
    const { px, one, centered } = this.pixelGrid();
    const draw = (i: number, part?: keyof CandleColors) => {
      const k = c[i];
      const x = px(time.x(i));
      const yh = px(main.y(k.high));
      const yl = px(main.y(k.low));
      const yo = px(main.y(k.open));
      const yc = px(main.y(k.close));
      if (!part || part === 'wick') {
        ctx.fillRect(x, Math.min(yh, yl), one, Math.max(one, Math.abs(yl - yh)));
      }
      if (part === 'wick') {
        return;
      }
      if (this.chartType === 'bars') {
        const t = px(tick);
        ctx.fillRect(x - t, yo, t, one);
        ctx.fillRect(x + one, yc, t, one);
      } else {
        const share = meanVolume > 0 ? k.volume / meanVolume : 1;
        const w = centered(Math.max(1, Math.round(Math.min(widest, bodyW * Math.max(0.25, share)))));
        const h = Math.max(one, Math.abs(yc - yo));
        const rim = part === 'body' ? one : 0;
        if (w > 2 * rim && h > 2 * rim && w > one) {
          ctx.fillRect(x - (w - one) / 2 + rim, Math.min(yo, yc) + rim, w - 2 * rim, h - 2 * rim);
        }
      }
    };
    const pass = (up: boolean, color: string, part?: keyof CandleColors) => {
      ctx.fillStyle = color;
      for (let i = from; i <= to; i++) {
        if (c[i].close >= c[i].open === up && !tint?.[i] && !(skip && c[i].time >= skip.from && skip.bars.has(c[i].time))) {
          draw(i, part);
        }
      }
    };
    for (const up of [true, false]) {
      const { body, border, wick } = up ? theme.candleUp : theme.candleDown;
      if (this.chartType === 'bars' || centered(bodyW) < 3 * one) {
        pass(up, up ? theme.barUp : theme.barDown);
      } else if (body === border && body === wick) {
        pass(up, body);
      } else {
        pass(up, wick, 'wick');
        pass(up, border, 'border');
        pass(up, body, 'body');
      }
    }
    if (tint) {
      this.byColor(tint, from, to, (i) => draw(i));
    }
  }

  private drawHollow(from: number, to: number) {
    const { ctx, theme, main, time } = this;
    const c = this.candles;
    const { px, one, centered } = this.pixelGrid();
    const bodyW = centered(studyRender.bodyWidth(this.time));
    const tint = this.barTint();
    const draw = (i: number) => {
      const k = c[i];
      const x = px(time.x(i));
      const [yo, yc, yh, yl] = [main.y(k.open), main.y(k.close), main.y(k.high), main.y(k.low)];
      const top = px(Math.min(yo, yc));
      const bottom = Math.max(top + one, px(Math.max(yo, yc)));
      const upper = px(Math.min(yh, yl));
      ctx.fillRect(x, upper, one, Math.max(0, top - upper));
      ctx.fillRect(x, bottom, one, Math.max(0, px(Math.max(yh, yl)) - bottom));
      const left = x - (bodyW - one) / 2;
      if (k.close < k.open || bodyW < 3 * one) {
        ctx.fillRect(left, top, bodyW, bottom - top);
      } else {
        ctx.fillRect(left, top, bodyW, one);
        ctx.fillRect(left, bottom - one, bodyW, one);
        ctx.fillRect(left, top, one, bottom - top);
        ctx.fillRect(left + bodyW - one, top, one, bottom - top);
      }
    };
    for (const up of [true, false]) {
      const color = up ? theme.barUp : theme.barDown;
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      for (let i = from; i <= to; i++) {
        if (c[i].close >= (c[i - 1]?.close ?? c[i].open) === up && !tint?.[i]) {
          draw(i);
        }
      }
    }
    if (tint) {
      this.byColor(tint, from, to, (i) => draw(i));
    }
  }

  // On a display scaled by a fraction (125%, 150%), whole CSS pixels fall between device pixels and thin wicks blur.
  private pixelGrid() {
    const { dpr, time } = this;
    const one = Math.max(1, Math.round(dpr)) / dpr;
    const wick = Math.round(one * dpr);
    const room = time.barSpacing * dpr;
    return {
      one,
      px: (v: number) => Math.round(v * dpr) / dpr,
      centered: (width: number) => {
        let w = Math.max(wick, Math.round(width * dpr));
        if ((w - wick) % 2 !== 0) {
          w += w + 1 < room ? 1 : -1;
        }
        return w / dpr;
      },
    };
  }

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

  private byColor(colors: (string | undefined)[], from: number, to: number, draw: (i: number) => void) {
    const { ctx } = this;
    let last: string | undefined;
    for (let i = from; i <= to; i++) {
      const color = colors[i];
      if (!color) {
        continue;
      }
      if (color !== last) {
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        last = color;
      }
      draw(i);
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
    const { def } = active.runner;
    if (active.inst.hidden) {
      return;
    }
    if (def.profile && def.sessions) {
      this.drawSessionProfiles(active);
    } else if (def.profile) {
      this.drawProfile(active);
    } else {
      if (active.runner.drawings) {
        this.lib(studyRender.scriptLib);
      }
      studyRender.drawStudy(this.studyView(), active, scale);
    }
  }

  private studyView(): studyRender.StudyView {
    const { ctx, time, theme, candles, plotW, plotH } = this;
    return { ctx, time, theme, candles, intervalMs: this.context.intervalMs, plotW, plotH };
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
    if (p) {
      studyRender.drawProfileRows(this.studyView(), this.main, p, 0, this.plotW, (this.plotW * a.runner.params.width) / 100, false);
    }
  }

  private drawSessionProfiles(a: ActiveIndicator) {
    const n = this.candles.length;
    if (n === 0 || this.context.intervalMs >= DAY_MS) {
      return;
    }
    const days = this.sessionDays();
    const [from, to] = this.time.visibleRange(n);
    const spacing = this.time.barSpacing;
    const share = a.runner.params.width / 100;
    let start = from;
    while (start > 0 && days[start - 1] === days[from]) {
      start--;
    }
    while (start <= to) {
      let end = start;
      while (end + 1 < n && days[end + 1] === days[start]) {
        end++;
      }
      const left = this.time.x(start) - spacing / 2;
      const right = this.time.x(end) + spacing / 2;
      const p = right - left >= MIN_SESSION_PROFILE_PX ? this.sessionProfile(a, start, end) : null;
      if (p) {
        studyRender.drawProfileRows(this.studyView(), this.main, p, left, right, (right - left) * share, true);
      }
      start = end + 1;
    }
  }

  private hoveredSessionProfile(a: ActiveIndicator, i: number) {
    const n = this.candles.length;
    if (i < 0 || i >= n || this.context.intervalMs >= DAY_MS) {
      return null;
    }
    const days = this.sessionDays();
    let start = i;
    let end = i;
    while (start > 0 && days[start - 1] === days[i]) {
      start--;
    }
    while (end + 1 < n && days[end + 1] === days[i]) {
      end++;
    }
    return this.sessionProfile(a, start, end);
  }

  private sessionDays() {
    const c = this.candles;
    const cache = this.sessionCache;
    if (cache.candles !== c || cache.days.length > c.length || cache.sessionOf !== this.context.sessionOf) {
      cache.candles = c;
      cache.sessionOf = this.context.sessionOf;
      cache.days = [];
    }
    for (let i = cache.days.length; i < c.length; i++) {
      cache.days.push(this.context.sessionOf(c[i].time));
    }
    return cache.days;
  }

  private sessionProfile(a: ActiveIndicator, start: number, end: number) {
    const c = this.candles;
    const last = c[end];
    const { rows, valueArea } = a.runner.params;
    const key = `${a.uid}|${c[start].time}|${end - start}|${rows}|${valueArea}${end === c.length - 1 ? `|${last.high}|${last.low}|${last.close}|${last.volume}` : ''}`;
    const cached = this.sessionProfiles.get(key);
    if (cached !== undefined) {
      return cached;
    }
    if (this.sessionProfiles.size > 512) {
      this.sessionProfiles.clear();
    }
    const profile = volumeProfile(c, start, end, rows, valueArea);
    this.sessionProfiles.set(key, profile);
    return profile;
  }

  private drawLastPriceLine() {
    const last = this.lastCandle();
    if (!last) {
      return;
    }
    const { ctx } = this;
    ctx.setLineDash([2, 3]);
    if (this.look.priceLine) {
      const y = crisp(this.main.y(last.close));
      ctx.strokeStyle = last.close >= last.open ? this.theme.barUp : this.theme.barDown;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(this.plotW, y);
      ctx.stroke();
    }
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

  private previousClose() {
    const cache = this.closeCache;
    const candles = this.raw ?? this.candles;
    const last = candles[candles.length - 1]?.time ?? 0;
    if (cache.last !== last || cache.sessions !== this.sessions || cache.dayOf !== this.context.sessionOf) {
      cache.last = last;
      cache.sessions = this.sessions;
      cache.dayOf = this.context.sessionOf;
      cache.price = previousDayClose(candles, this.context.sessionOf, this.sessions);
    }
    return cache.price;
  }

  private findRefLines(from: number, to: number) {
    this.refLines = [];
    if (this.candles.length === 0) {
      return;
    }
    const close = this.look.previousClose && this.context.intervalMs <= DAY_MS ? this.previousClose() : null;
    if (close !== null) {
      this.refLines.push({ price: close, from: null, label: 'Prev close' });
    }
    if (this.look.highLow && from <= to) {
      const c = this.candles;
      let [high, low] = [from, from];
      for (let i = from + 1; i <= to; i++) {
        high = c[i].high > c[high].high ? i : high;
        low = c[i].low < c[low].low ? i : low;
      }
      this.refLines.push({ price: c[high].high, from: high, label: 'High' }, { price: c[low].low, from: low, label: 'Low' });
    }
  }

  private drawRefLines() {
    if (this.refLines.length === 0) {
      return;
    }
    const { ctx } = this;
    ctx.strokeStyle = this.theme.levels;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    for (const l of this.refLines) {
      const y = crisp(this.main.y(l.price));
      ctx.moveTo(l.from === null ? 0 : Math.max(0, this.time.x(l.from)), y);
      ctx.lineTo(this.plotW, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private drawAlertLines() {
    const { ctx, theme } = this;
    for (const a of this.alertLines) {
      const y = crisp(this.main.y(a.price));
      ctx.strokeStyle = a.active ? theme.alert : theme.levels;
      ctx.lineWidth = a.id === this.hoverAlert || a.id === this.selectedAlert ? 2 : 1;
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
      ticks: (change) => formatPrice(Math.round(change * 10 ** this.precision), 0),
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
      regression: (t1, t2) => this.regression(t1, t2),
      lastTime: this.candles[this.candles.length - 1]?.time ?? null,
      barSpacing: this.time.barSpacing,
      repaint: () => this.invalidate(),
    };
  }

  private regression(t1: number, t2: number) {
    const c = this.candles;
    const from = this.firstBarAt(Math.min(t1, t2));
    const to = Math.min(c.length - 1, Math.floor(this.timeToIndex(Math.max(t1, t2)) + 1e-9));
    const n = to - from + 1;
    if (n < 2) {
      return null;
    }
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < n; i++) {
      const y = c[from + i].close;
      sx += i;
      sy += y;
      sxx += i * i;
      sxy += i * y;
    }
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    const base = (sy - slope * sx) / n;
    let squares = 0;
    for (let i = 0; i < n; i++) {
      squares += (c[from + i].close - (base + slope * i)) ** 2;
    }
    return { t1: c[from].time, p1: base, t2: c[to].time, p2: base + slope * (n - 1), deviation: Math.sqrt(squares / n) };
  }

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
      const at = this.unseen(d) ? null : this.bellAt(view, d);
      if (at && Math.hypot(x - at[0], y - at[1]) <= 9) {
        return d.id;
      }
    }
    return null;
  }

  private bellAt(view: DrawingView, d: Drawing): [number, number] | null {
    const bell = this.bells.get(d.id);
    const anchor = bell && drawingRender ? drawingRender.bellAnchor(view, d) : null;
    return anchor && bell?.price !== undefined ? [anchor[0], view.y(bell.price) - 12] : anchor;
  }

  private drawBells(view: DrawingView) {
    if (this.bells.size === 0) {
      return;
    }
    for (const d of this.drawings) {
      if (this.unseen(d)) {
        continue;
      }
      const bell = this.bells.get(d.id);
      const at = bell && this.bellAt(view, d);
      if (!bell || !at || at[1] < this.main.top || at[1] > this.main.top + this.main.height) {
        continue;
      }
      drawingRender?.renderBell(this.ctx, at[0], at[1], bell.active ? this.theme.alert : this.theme.textMuted, this.theme.background);
    }
  }

  private drawDrawings() {
    const render = drawingRender;
    if (!render || (!this.drawings.length && !this.transient && !this.draft)) {
      return;
    }
    const view = this.drawingView();
    for (const d of this.showDrawings ? this.drawings : []) {
      if (this.unseen(d)) {
        continue;
      }
      const state = this.isSelected(d.id) ? 'active' : this.hoverHit?.drawing.id === d.id ? 'hover' : 'normal';
      render.renderDrawing(view, d, state);
    }
    if (this.transient) {
      render.renderDrawing(view, this.transient, 'normal');
    }
    if (this.draft) {
      render.renderDrawing(view, this.draft, 'active');
    }
    if (this.showDrawings) {
      this.drawBells(view);
    }
  }

  private axisMarkers() {
    const { theme } = this;
    const tags: AxisTag[] = [];
    const visible = (y: number) => y >= this.main.top && y <= this.main.top + this.main.height;
    for (const d of this.showDrawings ? this.drawings : []) {
      if (this.unseen(d)) {
        continue;
      }
      if (d.kind === 'vline') {
        this.timeTag(d.time, colorOf(theme, d));
      }
      if (d.kind !== 'hline' && d.kind !== 'hray') {
        continue;
      }
      const y = this.main.y(d.price);
      if (visible(y)) {
        tags.push({ text: this.mainLabel(d.price), y, bg: colorOf(theme, d) });
      }
    }
    for (const a of this.alertLines) {
      const y = this.main.y(a.price);
      if (visible(y)) {
        tags.push({ text: this.mainLabel(a.price), y, bg: a.active ? theme.alert : theme.labelBg });
      }
    }
    for (const l of this.tradeLines) {
      const y = this.main.y(l.price);
      if (visible(y)) {
        tags.push({ text: this.mainLabel(l.price), y, bg: this.tradeColor(l) });
      }
    }
    for (const t of this.layer?.tags() ?? []) {
      const y = this.main.y(t.price);
      if (visible(y)) {
        tags.push({ text: this.mainLabel(t.price), y, bg: t.color });
      }
    }
    for (const l of this.refLines) {
      const y = this.main.y(l.price);
      if (visible(y)) {
        tags.push({ text: this.mainLabel(l.price), y, bg: theme.border, side: l.label });
      }
    }
    const last = this.lastCandle();
    const left = last ? this.countdown(last) : null;
    this.countdownShown = left !== null;
    let pinned: AxisTag | null = null;
    if (last && visible(this.main.y(last.close))) {
      const bg = last.close >= last.open ? theme.barUp : theme.barDown;
      pinned = { text: this.mainLabel(last.close), y: this.main.y(last.close), bg, sub: left, side: (this.look.symbolLabel && this.symbolLabel) || undefined };
      tags.push(pinned);
    }
    const ext = this.extendedPrice;
    if (ext && visible(this.main.y(ext.price))) {
      const side = `${PHASE_LABELS[ext.phase]}${ext.delayed ? ' · 15m' : ''}`;
      tags.push({ text: this.mainLabel(ext.price), y: this.main.y(ext.price), bg: phaseColor(theme, ext.phase), side });
    }
    spreadTags(tags, pinned, this.main.top, this.main.top + this.main.height);
    for (const t of tags) {
      this.axisTag(t.text, t.y, t.bg, textOn(t.bg), t.sub ?? null);
      if (t.side) {
        this.sideTag(t.side, t.y, t.bg);
      }
    }
  }

  private sideTag(text: string, y: number, color: string) {
    const { ctx } = this;
    ctx.font = FONT;
    const w = ctx.measureText(text).width + 10;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(this.plotW - w - 4, Math.round(y - 8), w, 16, 3);
    ctx.fill();
    ctx.fillStyle = textOn(color);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, this.plotW - 4 - w / 2, Math.round(y) + 0.5);
  }

  private drawExtendedHours(from: number, to: number) {
    const sessions = this.sessions;
    if (!sessions?.length || this.context.intervalMs >= DAY_MS) {
      return;
    }
    const { ctx } = this;
    const half = this.time.barSpacing / 2;
    eachExtendedRun(this.candles, from, to, this.context.intervalMs, sessions, (first, last, part) => {
      const left = Math.max(0, this.time.x(first) - half);
      ctx.fillStyle = part === 'pre' ? this.theme.preMarketBg : part === 'post' ? this.theme.postMarketBg : this.theme.overnightBg;
      ctx.fillRect(left, 0, Math.min(this.plotW, this.time.x(last) + half) - left, this.plotH);
    });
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
    ctx.fillStyle = textOn(bg);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + w / 2, this.plotH + TIME_AXIS_H / 2);
  }

  private leftAxisTag(text: string, y: number) {
    const { ctx } = this;
    const top = Math.round(y - AXIS_TAG_H / 2);
    ctx.fillStyle = this.theme.labelBg;
    ctx.fillRect(-this.leftW, top, this.leftW - 1, AXIS_TAG_H);
    ctx.fillStyle = this.theme.labelText;
    ctx.font = this.axisFont;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, -this.axisPad, top + AXIS_TAG_H / 2 + 0.5);
  }

  private axisTag(text: string, y: number, bg: string, fg: string, sub: string | null = null) {
    const { ctx } = this;
    const h = AXIS_TAG_H;
    const top = Math.round(y - h / 2);
    ctx.fillStyle = bg;
    ctx.fillRect(this.plotW + 1, top, this.axisW - 1, h + (sub ? COUNTDOWN_H : 0));
    ctx.fillStyle = fg;
    ctx.font = this.axisFont;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, this.plotW + this.axisPad, top + h / 2 + 0.5);
    if (sub) {
      ctx.fillText(sub, this.plotW + this.axisPad, top + h + COUNTDOWN_H / 2 - 1.5);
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

    if (this.pointer === 'cursor' || !this.pointing) {
      ctx.strokeStyle = theme.crosshair;
      ctx.setLineDash(CROSSHAIR_DASH[this.look.crosshair]);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, this.plotH);
      ctx.moveTo(0, y);
      ctx.lineTo(this.plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (this.pointer === 'dot') {
      ctx.fillStyle = theme.text;
      ctx.beginPath();
      ctx.arc(h.x, h.y, 3, 0, Math.PI * 2);
      ctx.fill();
    } else if (this.pointer === 'demo') {
      const pressed = this.drag !== null;
      ctx.fillStyle = withAlpha(theme.drawing, pressed ? 0.35 : 0.2);
      ctx.beginPath();
      ctx.arc(h.x, h.y, pressed ? 22 : 16, 0, Math.PI * 2);
      ctx.fill();
    }

    const scale = this.paneAt(h.y);
    const prec = scale === this.main ? this.precision : pricePrecision(Math.max(Math.abs(scale.min), Math.abs(scale.max)));
    if (!this.subs.some((s) => s.scale === scale && folded(s))) {
      const text = scale === this.main ? this.mainLabel(scale.price(h.y)) : formatPrice(scale.price(h.y), prec);
      this.axisTag(text, h.y, theme.labelBg, theme.labelText);
    }
    if (scale === this.main && this.plusShown) {
      this.drawPlus(h.y, this.onPlus(h.x, h.y));
    }
    const leftAxis = this.leftAxis;
    if (leftAxis && scale === this.main) {
      this.leftAxisTag(formatPrice(leftAxis.scale.price(h.y), pricePrecision(Math.abs(leftAxis.scale.max))), h.y);
    }

    const { text: timeText, w } = this.crosshairTimeTag()!;
    const left = Math.max(0, Math.min(this.plotW - w, x - w / 2));
    ctx.fillStyle = theme.labelBg;
    ctx.fillRect(left, this.plotH + 1, w, TIME_AXIS_H - 1);
    ctx.fillStyle = theme.labelText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(timeText, left + w / 2, this.plotH + TIME_AXIS_H / 2);
  }

  private drawDragBox() {
    const { ctx, drag } = this;
    if (drag?.kind !== 'zoom' && drag?.kind !== 'box') {
      return;
    }
    const [x1, y1, x2, y2] = drag.kind === 'zoom' ? [drag.from, 0, drag.to, this.plotH] : [drag.x, drag.y, drag.toX, drag.toY];
    ctx.fillStyle = withAlpha(this.theme.drawing, 0.15);
    ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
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
    this.invalidate();
  }

  private updateLegend() {
    const { header, rows } = this.legendData();
    this.legend.setHeader(header);
    this.legend.setRows(rows);
    this.legend.setHeight(this.main.top + this.main.height);
    this.legend.setLeft(this.leftW);
    this.legend.setInspecting(this.touch.crosshair);
  }

  private hoverIndex() {
    const n = this.candles.length;
    const h = this.hover;
    return h && h.x < this.plotW && h.y < this.plotH ? Math.max(0, Math.min(n - 1, Math.round(this.time.index(h.x)))) : n - 1;
  }

  dataColumns(): DataColumns {
    const { theme, precision } = this;
    const bars = this.bars();
    const change = (i: number) => bars[i].close - (bars[i - 1]?.close ?? bars[i].open);
    const ink = (i: number) => barInk(theme, bars[i].close >= bars[i].open);
    const price = (v: number) => formatPrice(v, precision);
    const signed = (v: number, text: string) => (v >= 0 ? '+' : '') + text;
    const column = (label: string, value: DataColumn['value'], text = price, color = ink): DataColumn => ({ label, value, text, color });
    const study = (a: ActiveIndicator, prec: number): DataGroup => ({
      label: a.runner.def.label(a.runner.params, a.runner.texts),
      hidden: !!a.inst.hidden,
      columns: a.runner.series.flatMap((s, k) => {
        const style = studyRender.styleOf(a, k);
        const at = (i: number) => i - (s.offset ?? 0);
        const color = (i: number) => style.color ?? s.colors?.[at(i)] ?? s.color;
        return style.hidden ? [] : [column(s.label, (i) => s.values[at(i)], (v) => formatPrice(v, prec), color)];
      }),
    });
    return {
      count: bars.length,
      time: (i) => bars[i].time,
      bar: [
        column('Open', (i) => bars[i].open),
        column('High', (i) => bars[i].high),
        column('Low', (i) => bars[i].low),
        column('Close', (i) => bars[i].close),
        column('Change', change, (v) => signed(v, price(v))),
        column('Change %', (i) => (change(i) / (bars[i].close - change(i))) * 100, (v) => signed(v, `${v.toFixed(2)}%`)),
        column('Volume', (i) => bars[i].volume, formatVolume, () => theme.text),
      ],
      groups: [
        ...this.comparisons.map((cmp) => ({
          label: cmp.label,
          hidden: cmp.hidden,
          columns: [column('Close', (i) => cmp.closes[i], (v) => formatPrice(v, pricePrecision(v)), () => cmp.color)],
        })),
        ...this.overlays.filter((o) => !o.runner.def.profile).map((o) => study(o, precision)),
        ...this.subs.flatMap((s) => membersOf(s).map((a) => study(a, pricePrecision(Math.max(Math.abs(s.scale.min), Math.abs(s.scale.max)))))),
      ],
    };
  }

  dataWindow(): DataWindow | null {
    const { count, time, bar, groups } = this.dataColumns();
    const idx = this.hoverIndex();
    if (!count) {
      return null;
    }
    const rows = (columns: DataColumn[]) => columns.map((c) => ({ label: c.label, text: c.text(c.value(idx)), color: c.color(idx) }));
    return {
      time: formatCrosshairTime(time(idx), this.context.intervalMs, this.zone),
      bar: rows(bar.filter((c) => c.label !== 'Volume' || c.value(idx))),
      sections: groups.map((g) => ({ label: g.label, hidden: g.hidden, rows: rows(g.columns) })),
    };
  }

  private fundingText(): LegendText[] {
    const f = this.funding;
    if (!f || !Number.isFinite(f.rate)) {
      return [];
    }
    const { theme } = this;
    const left = f.next - Date.now();
    return [
      { text: 'Funding', color: theme.textMuted },
      { text: `${(f.rate * 100).toFixed(4)}%`, color: f.rate >= 0 ? theme.upText : theme.downText },
      ...(left > 0 ? [{ text: formatDuration(left), color: theme.textMuted }] : []),
    ];
  }

  private liquidationText(time: number): LegendText[] {
    const bar = BUILT.has(this.chartType) ? undefined : this.liquidations?.get(time);
    if (!bar) {
      return [];
    }
    const { theme } = this;
    return [
      { text: 'Liq', color: theme.textMuted },
      ...(bar.long ? [{ text: `L $${formatVolume(bar.long)}`, color: theme.downText }] : []),
      ...(bar.short ? [{ text: `S $${formatVolume(bar.short)}`, color: theme.upText }] : []),
    ];
  }

  private legendData(): { header: LegendText[]; rows: LegendRow[] } {
    const { theme } = this;
    const n = this.candles.length;
    const idx = this.hoverIndex();
    const c = this.bars()[idx];
    const prev = this.bars()[idx - 1];
    const color = barInk(theme, c.close >= c.open);
    const base = prev ? prev.close : c.open;
    const diff = c.close - base;
    const muted = (text: string) => ({ text, color: theme.textMuted });
    const value = (text: string) => ({ text, color });
    const sign = diff >= 0 ? '+' : '';
    const pct = `${sign}${((diff / base) * 100).toFixed(2)}%`;
    const change = `${sign}${formatPrice(diff, this.precision)} (${pct.slice(sign.length)})`;
    const title = [{ text: this.title, color: theme.text }, ...(this.marketNote ? [muted(this.marketNote)] : [])];
    const header: LegendText[] =
      this.plotW < COMPACT_LEGEND_WIDTH
        ? [...title, value(formatPrice(c.close, this.precision)), value(pct)]
        : [
            ...title,
            ...(['O', 'H', 'L', 'C'] as const).flatMap((k, i) => [muted(k), value(formatPrice([c.open, c.high, c.low, c.close][i], this.precision))]),
            value(change),
            ...(c.volume ? [muted('Vol'), { text: formatVolume(c.volume), color: theme.text }] : []),
            ...this.liquidationText(c.time),
            ...this.fundingText(),
          ];

    const profileValue = (a: ActiveIndicator) => {
      const p = a.runner.def.sessions ? this.hoveredSessionProfile(a, idx) : this.profiles.get(a.uid)?.profile;
      return p ? [{ text: `POC ${formatPrice(p.low + (p.poc + 0.5) * p.step, this.precision)}`, color: theme.alert }] : [];
    };
    const row = (a: ActiveIndicator, prec: number, top?: number): LegendRow => ({
      uid: a.uid,
      label: a.runner.def.label(a.runner.params, a.runner.texts),
      title: fullName(a.runner.def, a.runner.params, a.runner.texts),
      hidden: !!a.inst.hidden,
      top,
      values: a.runner.def.profile ? profileValue(a) : a.runner.series.flatMap((s, k) => {
        const style = studyRender.styleOf(a, k);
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
      ...this.subs.flatMap((s) => {
        const prec = pricePrecision(Math.max(Math.abs(s.scale.min), Math.abs(s.scale.max)));
        const inPane = s.scale.height > 0;
        const top = s.scale.top + (this.compact && folded(s) ? 2 : 4);
        const each = this.compact ? LEGEND_ROW_ROOM_COMPACT : LEGEND_ROW_ROOM;
        return membersOf(s).map((a, k) => row(a, prec, inPane && (!k || (k + 1) * each <= s.scale.height) ? top + k * each : undefined));
      }),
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
      const name = a.runner.def.label(a.runner.params, a.runner.texts);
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
      ...indicators.flatMap((a) => a.runner.series.map((s) => cell(s.values[i - (s.offset ?? 0)]))),
      ...this.comparisons.map((c) => cell(c.closes[i])),
    ]);
    return { header, rows };
  }

  private hitIndicator(x: number, y: number, list: ActiveIndicator[], scale: PriceScale): string | undefined {
    const idx = Math.round(this.time.index(x));
    for (let k = list.length - 1; k >= 0; k--) {
      const o = list[k];
      if (o.inst.hidden) {
        continue;
      }
      const near = o.runner.series.some((s, j) => {
        const v = s.values[idx - (s.offset ?? 0)];
        return !studyRender.styleOf(o, j).hidden && Number.isFinite(v) && Math.abs((o.scale ?? scale).y(v) - y) < 6;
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
    for (let k = this.subs.length - 1; k >= 0; k--) {
      if (y >= this.subs[k].scale.top) {
        return this.subs[k].scale;
      }
    }
    return this.main;
  }

  private dragBorder(drag: Extract<DragState, { kind: 'paneBorder' }>, y: number) {
    const room = this.paneRoom;
    const pane = this.subs[drag.index];
    if (room <= 0 || !pane) {
      return;
    }
    const dy = y - drag.startY;
    if (drag.index === 0) {
      const most = Math.max(MIN_SUB_H, drag.below + drag.above - room * MIN_MAIN_SHARE);
      this.paneSizes.set(pane.ind.uid, clamp(drag.below - dy, MIN_SUB_H, most) / room);
    } else {
      const d = clamp(dy, MIN_SUB_H - drag.above, drag.below - MIN_SUB_H);
      this.paneSizes.set(this.subs[drag.index - 1].ind.uid, (drag.above + d) / room);
      this.paneSizes.set(pane.ind.uid, (drag.below - d) / room);
    }
    this.invalidate();
  }

  private borderAt(y: number, slop: number) {
    for (const [k, s] of this.subs.entries()) {
      const above = k === 0 ? null : this.subs[k - 1];
      if (!s.ind.inst.hidden && !above?.ind.inst.hidden && Math.abs(y - s.scale.top) <= slop) {
        return k;
      }
    }
    return -1;
  }

  private get plusShown() {
    return this.look.plusButton && this.candles.length > 0 && this.byMouse && this.pointing && !this.drag && !this.picking && this.keyIndex === null;
  }

  private onPlus(x: number, y: number) {
    return this.plusShown && x >= this.plotW - PLUS_SIZE - 1 && x < this.plotW && y < this.plotH && this.paneAt(y) === this.main;
  }

  private drawPlus(y: number, active: boolean) {
    const { ctx, theme } = this;
    const left = this.plotW - PLUS_SIZE - 1;
    const top = Math.round(y - PLUS_SIZE / 2);
    ctx.fillStyle = theme.labelBg;
    ctx.beginPath();
    ctx.roundRect(left, top, PLUS_SIZE, PLUS_SIZE, 3);
    ctx.fill();
    ctx.fillStyle = theme.labelText;
    const arm = active ? 5 : 4;
    ctx.fillRect(left + PLUS_SIZE / 2 - arm, top + PLUS_SIZE / 2 - 0.5, arm * 2, 1);
    ctx.fillRect(left + PLUS_SIZE / 2 - 0.5, top + PLUS_SIZE / 2 - arm, 1, arm * 2);
  }

  private regionAt(x: number, y: number): Region {
    if (y >= this.plotH) {
      return { kind: 'timeAxis' };
    }
    const scale = this.paneAt(y);
    return x >= this.plotW ? { kind: 'priceAxis', scale } : { kind: 'plot', scale };
  }

  private hitTest(x: number, y: number): { drawing: Drawing; handle: Handle } | null {
    const render = drawingRender;
    if (!render || !this.showDrawings || y >= this.main.top + this.main.height || x >= this.plotW) {
      return null;
    }
    const view = this.drawingView();
    for (let k = this.drawings.length - 1; k >= 0; k--) {
      if (this.unseen(this.drawings[k])) {
        continue;
      }
      const handle = render.hitDrawing(view, this.drawings[k], x, y);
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
    return { x: e.clientX - r.left - this.leftW, y: e.clientY - r.top };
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
    this.setTool(this.pointer);
    if (draft.kind === 'image') {
      void this.placeImage(draft);
    } else if (draft.kind !== 'barspattern' || this.copyBars(draft)) {
      this.commitDrawing(draft);
    }
  }

  private async placeImage(d: Shape) {
    const picked = await pickImage();
    if (!picked) {
      this.invalidate();
      return;
    }
    const [x1, x2] = [this.time.x(this.timeToIndex(d.points[0])), this.time.x(this.timeToIndex(d.points[2]))];
    const y1 = this.main.y(d.points[1]);
    const down = this.main.y(d.points[3]) >= y1 ? 1 : -1;
    d.points[3] = this.main.price(y1 + down * Math.abs(x2 - x1) * picked.aspect);
    this.commitDrawing({ ...d, src: picked.src });
    this.invalidate();
  }

  private copyBars(d: Shape) {
    const [t1, p1, t2] = d.points;
    const c = this.candles;
    const from = this.firstBarAt(Math.min(t1, t2));
    const to = Math.min(c.length - 1, Math.floor(this.timeToIndex(Math.max(t1, t2)) + 1e-9));
    if (from > to) {
      return false;
    }
    const bars: number[] = [];
    for (let i = from; i <= to; i++) {
      bars.push(c[i].open - p1, c[i].high - p1, c[i].low - p1, c[i].close - p1);
    }
    d.points = [c[from].time, p1, c[to].time, d.points[3]];
    d.bars = bars;
    return true;
  }

  private advanceDraft() {
    const draft = this.draft;
    if (draft && isShape(draft)) {
      const pts = draft.points;
      const n = pts.length / 2;
      const count = SHAPE_POINTS[draft.kind];
      const [lx, ly] = [this.time.x(this.timeToIndex(pts[n * 2 - 2])), this.main.y(pts[n * 2 - 1])];
      const [px, py] = [this.time.x(this.timeToIndex(pts[n * 2 - 4])), this.main.y(pts[n * 2 - 3])];
      if (count === 0 && n > 2 && Math.hypot(lx - px, ly - py) < 4) {
        pts.length -= 2;
        this.finishDraft();
        return;
      }
      if (count === 0 || n < count) {
        pts.push(pts[n * 2 - 2], pts[n * 2 - 1]);
        this.draftOrigin = null;
        this.invalidate();
        return;
      }
    }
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
    return d.kind === 'callout' || d.kind === 'comment'
      ? editText(this.container, this.leftW + b.left, b.top, text, textFont(d), inkOn(color), color)
      : editText(this.container, this.leftW + b.left, b.top, text, textFont(d), color);
  }

  private placeText(x: number, y: number, t: number, p: number) {
    const render = drawingRender;
    if (!render) {
      const { tool } = this;
      loadDrawingRender().then(
        () => {
          if (this.tool === tool) {
            this.placeText(x, y, t, p);
          }
        },
        () => {},
      );
      return;
    }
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
        : this.styled<TextNote>({ id: newId(), kind: isTextKind(this.tool) ? this.tool : 'text', t, p, text: '' });
    this.setTool(this.pointer);
    const b = render.textBox(this.drawingView(), note);
    const initial = note.kind === 'table' ? 'Header | Header\nCell | Cell' : note.kind === 'icon' ? '⭐' : '';
    void this.editor(note, b, initial).then((text) => {
      if (!text?.trim()) {
        return;
      }
      this.commitDrawing({ ...note, text });
      this.invalidate();
    });
  }

  private showPlacing(e: PointerEvent, x: number, y: number) {
    if (this.touchOffset && e.pointerType === 'touch') {
      this.hover = { x, y };
      this.invalidateOverlay();
    }
  }

  private place(x: number, y: number, transient: boolean) {
    const { t, p } = this.snap(x, y);
    if (this.draft && this.draftOrigin && Math.hypot(x - this.draftOrigin.x, y - this.draftOrigin.y) < SAME_SPOT) {
      return;
    }
    if (this.draft) {
      this.moveDraft(this.draft, x, y);
      this.advanceDraft();
    } else if (this.tool === 'callout' || isTextKind(this.tool)) {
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
      this.setTool(this.pointer);
    } else if (isShapeKind(this.tool)) {
      const single = SHAPE_POINTS[this.tool] === 1;
      const shape = this.styled<Shape>({ id: newId(), kind: this.tool, points: single ? [t, p] : [t, p, t, p] });
      if (single) {
        this.commitDrawing(shape);
        this.setTool(this.pointer);
      } else {
        this.draft = shape;
        this.draftOrigin = { x, y };
        this.draftTransient = false;
      }
    } else if (this.tool === 'brush' || this.tool === 'highlighter') {
      this.draft = this.styled<Brush>({ id: newId(), kind: this.tool, points: [t, p] });
      this.draftOrigin = { x, y };
      this.draftTransient = false;
    } else if (threePointKind(this.tool)) {
      this.draft = this.styled<ThreePoint>({ id: newId(), kind: this.tool, t1: t, p1: p, t2: t, p2: p, t3: t, p3: p });
      this.draftOrigin = { x, y };
      this.draftTransient = false;
      this.draftStage = 1;
    } else if (this.tool === 'long' || this.tool === 'short') {
      this.commitDrawing(this.newPosition(this.tool, x, t, p));
      this.setTool(this.pointer);
    } else {
      const kind = transient || this.pointing ? 'measure' : (this.tool as TwoPoint['kind']);
      this.draft = this.styled<TwoPoint>({ id: newId(), kind, t1: t, p1: p, t2: t, p2: p, ...(kind === 'channel' ? { offset: 0 } : {}) });
      this.draftOrigin = { x, y };
      this.draftTransient = transient;
      this.draftStage = kind === 'channel' ? 1 : 0;
    }
    this.invalidate();
  }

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
    this.canvas.classList.add('by-pointer');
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

    const border = y < this.plotH ? this.borderAt(y, e.pointerType === 'touch' ? BORDER_SLOP_TOUCH : BORDER_SLOP) : -1;
    if (border >= 0) {
      const s = this.subs[border];
      const above = border === 0 ? this.main : this.subs[border - 1].scale;
      this.drag = { kind: 'paneBorder', index: border, startY: y, above: above.height, below: s.scale.height };
      return;
    }
    if (region.kind === 'timeAxis') {
      this.drag = { kind: 'timeAxis', lastX: x };
      return;
    }
    if (region.kind === 'priceAxis') {
      this.drag = { kind: 'priceAxis', scale: region.scale, lastX: x, lastY: y, scaling: false };
      return;
    }

    if (e.pointerType !== 'touch' && this.onPlus(x, y)) {
      this.drag = { kind: 'plus', price: this.main.price(y) };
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

    if (this.tool === 'zoom') {
      this.drag = { kind: 'zoom', from: x, to: x };
      return;
    }

    if (this.tool === 'eraser') {
      const hit = inMain ? this.hitTest(x, y) : null;
      if (hit && !hit.drawing.locked) {
        this.deleteDrawing(hit.drawing.id);
      }
      return;
    }

    if (inMain && (!this.pointing || e.shiftKey || this.draft)) {
      const py = this.placing(e, y);
      this.showPlacing(e, x, py);
      this.place(x, py, this.pointing);
      return;
    }

    const bell = this.pointing && inMain ? this.hitBell(x, y) : null;
    if (bell) {
      this.callbacks.onAlertBell?.(bell);
      return;
    }
    const alert = this.pointing && inMain ? this.hitAlert(x, y) : undefined;
    this.selectedAlert = alert?.id ?? null;
    if (alert) {
      this.selectedId = null;
      this.drag = { kind: 'alert', line: alert };
      this.invalidate();
      return;
    }
    const trade = this.pointing && inMain ? this.hitTrade(x, y) : undefined;
    if (trade) {
      this.drag = { kind: 'trade', line: trade };
      return;
    }
    const hit = this.pointing ? this.hitTest(x, y) : null;
    if ((e.ctrlKey || e.metaKey) && inMain && this.pointing) {
      if (hit) {
        this.toggleSelected(hit.drawing.id);
      } else {
        this.drag = { kind: 'box', x, y, toX: x, toY: y };
      }
      return;
    }
    if (hit) {
      this.selectHit(hit.drawing.id);
    }
    if (hit?.drawing.locked) {
      this.invalidate();
      return;
    }
    if (hit) {
      const others = this.drawings.filter((d) => d !== hit.drawing && !d.locked && this.isSelected(d.id));
      this.dragSnapshot = structuredClone(this.drawings);
      this.drag = {
        kind: 'drawing',
        drawing: hit.drawing,
        others: others.map((drawing) => ({ drawing, orig: { ...drawing } })),
        handle: others.length ? 'body' : hit.handle,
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
    this.byMouse = e.pointerType !== 'touch';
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
      this.hover = x >= 0 ? { x, y } : null;
      this.keyIndex = null;
      this.focusLegend(y);
    }
    const drag = this.drag;
    const n = this.candles.length;

    if (drag?.kind === 'pan') {
      this.time.pan(x - drag.lastX);
      this.time.constrain(n);
      if (drag.scale.auto && Math.abs(y - drag.lastY) >= PAN_UNLOCK_SLOP) {
        drag.scale.auto = false;
      }
      if (!drag.scale.auto) {
        drag.scale.pan(y - drag.lastY);
        drag.lastY = y;
      }
      drag.lastX = x;
    } else if (drag?.kind === 'timeAxis') {
      this.time.zoom(Math.exp((x - drag.lastX) * 0.008), this.plotW);
      this.time.constrain(n);
      drag.lastX = x;
    } else if (drag?.kind === 'priceAxis') {
      this.dragPriceAxis(drag, x, y);
    } else if (drag?.kind === 'paneBorder') {
      this.dragBorder(drag, y);
    } else if (drag?.kind === 'drawing') {
      this.moveDrawing(drag, x, y);
    } else if (drag?.kind === 'alert' || drag?.kind === 'trade') {
      drag.line.price = this.snap(x, y).p;
    } else if (drag?.kind === 'box') {
      drag.toX = clamp(x, 0, this.plotW);
      drag.toY = clamp(y, this.main.top, this.main.top + this.main.height);
      this.invalidateOverlay();
      return;
    } else if (drag?.kind === 'zoom') {
      drag.to = Math.max(0, Math.min(this.plotW, x));
      this.invalidateOverlay();
      return;
    } else {
      if (this.draft) {
        const py = this.placing(e, y);
        this.showPlacing(e, x, py);
        this.moveDraft(this.draft, x, py);
      }
      const [alert, trade, hit] = [this.hoverAlert, this.hoverTrade, this.hoverHit];
      const bell = this.pointing ? this.hitBell(x, y) : null;
      this.canvas.title = bell ? (this.bells.get(bell)?.title ?? '') : '';
      const mark = this.pointing && !bell ? this.hitMark(x, y) : null;
      if (mark !== this.tipLines) {
        this.tipLines = mark;
        this.placeMarkTip();
      }
      this.hoverAlert = this.pointing && !bell ? (this.hitAlert(x, y)?.id ?? null) : null;
      this.hoverTrade = this.pointing && !bell && !this.hoverAlert ? (this.hitTrade(x, y)?.id ?? null) : null;
      const picking = this.pointing || this.tool === 'eraser';
      this.hoverHit = picking && !bell && !this.hoverAlert && !this.hoverTrade ? this.hitTest(x, y) : null;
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

  private moveDraft(draft: TwoPoint | ThreePoint | Brush | Shape, x: number, y: number) {
    const { t, p } = this.snap(x, y);
    if (isShape(draft)) {
      draft.points[draft.points.length - 2] = t;
      draft.points[draft.points.length - 1] = p;
    } else if (isBrush(draft)) {
      const pts = draft.points;
      const [lx, ly] = [this.time.x(this.timeToIndex(pts[pts.length - 2])), this.main.y(pts[pts.length - 1])];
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
      draft.offset = drawingRender?.channelOffsetAt(this.drawingView(), draft, x, p) ?? draft.offset;
    } else {
      [draft.t2, draft.p2] = [t, p];
    }
  }

  private moveDrawing(drag: Extract<DragState, { kind: 'drawing' }>, x: number, y: number) {
    const { t, p } = this.snap(x, y);
    const dIdx = this.time.index(x) - drag.startIdx;
    for (const { drawing, orig } of [drag, ...drag.others]) {
      const exact = isBrush(orig);
      const shift = (time: number) => {
        const i = this.timeToIndex(time) + dIdx;
        return this.indexToTime(exact ? i : Math.round(i));
      };
      moveDrawing(drawing, orig, drag.handle, t, p, shift, this.main.price(y) - drag.startPrice);
    }
  }

  private cursorFor(x: number, y: number) {
    if (this.onPlus(x, y)) {
      return 'pointer';
    }
    if (y < this.plotH && this.borderAt(y, BORDER_SLOP) >= 0) {
      return 'row-resize';
    }
    const region = this.regionAt(x, y);
    if (region.kind === 'timeAxis') {
      return 'ew-resize';
    }
    if (region.kind === 'priceAxis') {
      return 'ns-resize';
    }
    if (this.tool === 'eraser') {
      return this.hoverHit && !this.hoverHit.drawing.locked ? 'pointer' : 'default';
    }
    if (!this.pointing) {
      return this.tool === 'zoom' ? 'zoom-in' : 'crosshair';
    }
    if (this.hoverAlert || this.hoverTrade) {
      return 'ns-resize';
    }
    if (this.hoverHit) {
      return this.hoverHit.handle === 'body' ? 'move' : 'pointer';
    }
    return this.pointer === 'cursor' ? 'crosshair' : this.pointer === 'dot' ? 'none' : 'default';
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
    if (this.drag?.kind === 'plus') {
      const { price } = this.drag;
      this.drag = null;
      this.callbacks.onPricePlus?.(price, e.clientX, e.clientY);
      return;
    }
    if (this.drag?.kind === 'alert') {
      this.callbacks.onAlertMove?.(this.drag.line.id, this.drag.line.price);
    }
    if (this.drag?.kind === 'trade' && this.drag.line.id) {
      this.callbacks.onTradeMove?.(this.drag.line.id, this.drag.line.price);
    }
    if (this.drag?.kind === 'paneBorder' && this.paneSizes.size) {
      this.callbacks.onPaneSizes?.(Object.fromEntries(this.paneSizes));
    }
    if (this.drag?.kind === 'box') {
      const { x, y, toX, toY } = this.drag;
      const view = this.drawingView();
      const inside = this.drawings.filter((d) => this.showDrawings && !this.unseen(d) && drawingRender?.touchesBox(view, d, x, y, toX, toY));
      this.selectDrawings([...this.selectedDrawings, ...inside.map((d) => d.id)]);
    }
    if (this.drag?.kind === 'zoom') {
      this.zoomTo(this.drag.from, this.drag.to);
      this.setTool(this.pointer);
    }
    this.drag = null;

    if (this.draft && isBrush(this.draft)) {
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

  private dragPriceAxis(drag: Extract<DragState, { kind: 'priceAxis' }>, x: number, y: number) {
    const [dx, dy] = [x - drag.lastX, y - drag.lastY];
    if (!drag.scaling) {
      if (Math.hypot(dx, dy) < AXIS_DRAG_SLOP) {
        return;
      }
      if (Math.abs(dx) > Math.abs(dy)) {
        this.drag = { kind: 'pan', lastX: x, lastY: y, scale: drag.scale };
        return;
      }
      drag.scaling = true;
      drag.scale.auto = false;
    }
    drag.scale.scale(Math.exp(dy * 0.006));
    drag.lastY = y;
  }

  private focusLegend(y: number) {
    const scale = y < this.plotH ? this.paneAt(y) : this.main;
    let uid: string | null = null;
    for (const s of this.subs) {
      if (s.scale === scale) {
        uid = s.ind.uid;
      }
    }
    this.legend.focus(uid);
  }

  private onPointerLeave = (e: PointerEvent) => {
    this.legend.focus(null);
    if (e.pointerType === 'mouse' && this.tipLines) {
      this.tipLines = null;
      this.placeMarkTip();
    }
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
    } else if (this.pointing) {
      const alert = this.hitAlert(x, y);
      const hit = alert ? null : this.hitTest(x, y);
      if (alert) {
        this.callbacks.onAlertOpen?.(alert.id);
      } else if (hit && isNote(hit.drawing) && !hit.drawing.locked) {
        this.editText(hit.drawing.id);
      } else if (hit && !hit.drawing.locked) {
        this.callbacks.onDrawingEdit?.(hit.drawing.id);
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
    if (hit) {
      this.selectHit(hit.drawing.id);
      this.invalidate();
    }
    const sub = scale && this.subs.find((s) => s.scale === scale);
    const onLine = region.kind === 'plot' && scale && !hit ? this.hitIndicator(x, y, sub ? sub.guests : this.overlays, scale) : undefined;
    this.callbacks.onContextMenu?.({
      clientX,
      clientY,
      region: region.kind,
      mainPane: scale === this.main,
      price: scale?.price(y),
      precision: sub ? pricePrecision(Math.max(Math.abs(sub.scale.min), Math.abs(sub.scale.max))) : this.precision,
      drawingId: hit?.drawing.id,
      indicatorUid: onLine ?? sub?.ind.uid,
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
    if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyC' && this.selectedId) {
      e.preventDefault();
      copied = structuredClone(this.drawingsOf(this.selectedDrawings));
      return;
    }
    if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyV' && copied.length) {
      e.preventDefault();
      copied = this.placeCopies(copied);
      return;
    }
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
    if (e.key === 'Enter' && this.draft && isShape(this.draft) && SHAPE_POINTS[this.draft.kind] === 0 && this.draft.points.length >= 6) {
      this.draft.points.length -= 2;
      this.finishDraft();
      this.invalidate();
      return;
    }
    if (e.key === 'Escape') {
      if (this.keyIndex !== null) {
        this.onBlur();
      }
      this.selectedId = null;
      this.selectedAlert = null;
      this.transient = null;
      this.draft = null;
      this.draftStage = 0;
      if (!this.pointing) {
        this.setTool(this.pointer);
      }
      this.invalidate();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedAlert) {
      const id = this.selectedAlert;
      this.selectedAlert = null;
      this.callbacks.onAlertDelete?.(id);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedId) {
      this.deleteDrawings(this.selectedDrawings);
    }
  };

  private navigate(e: KeyboardEvent) {
    if (NAVIGATING.has(e.key)) {
      this.canvas.classList.remove('by-pointer');
    }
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

function lastFinite(values: ArrayLike<number>) {
  for (let i = values.length - 1; i >= 0; i--) {
    if (Number.isFinite(values[i])) {
      return values[i];
    }
  }
  return NaN;
}

// The candles' own green and red are too pale for small text on white. A colour the user picked stays as picked.
function barInk(theme: ChartTheme, up: boolean) {
  const bar = up ? theme.barUp : theme.barDown;
  return bar === (up ? theme.up : theme.down) ? (up ? theme.upText : theme.downText) : bar;
}

const FAR_FROM_PRICE = 0.4;

// Some scripts start an average at 0, so it climbs to the price over its first bars. Fitting that climb would flatten
// the candles, so such a line counts from the bar where it first meets the price. Null while nothing is computed yet.
export function reachesPrice(s: Pick<RunnerSeries, 'values' | 'offset'>, c: Candle[]): number | null {
  const off = s.offset ?? 0;
  const first = s.values.findIndex(Number.isFinite);
  const bar = c[clamp(first + off, 0, c.length - 1)];
  if (first < 0 || !bar) {
    return null;
  }
  if (Math.abs(s.values[first] - bar.close) <= FAR_FROM_PRICE * Math.abs(bar.close)) {
    return 0;
  }
  const below = s.values[first] < bar.close;
  for (let i = Math.max(first, -off); i < s.values.length && i + off < c.length; i++) {
    if (below ? s.values[i] >= c[i + off].low : s.values[i] <= c[i + off].high) {
      return i + off;
    }
  }
  return Infinity;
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

const MAX_BOXES = 50_000;

const EVENT_STYLES: Record<MarketEvent['kind'], [letter: string, color: string]> = {
  earnings: ['E', '#2f80ed'],
  dividend: ['D', '#26b67f'],
  split: ['S', '#e8833a'],
};

export type ExtendedPhase = 'pre' | 'post' | 'overnight';
const PHASE_LABELS: Record<ExtendedPhase, string> = { pre: 'Pre', post: 'Post', overnight: 'Overnight' };
const phaseColor = (theme: Theme, phase: ExtendedPhase) =>
  phase === 'pre' ? theme.preMarket : phase === 'post' ? theme.postMarket : theme.overnight;
const sameStart = (a: Candle, b: Candle) => a.time === b.time && a.open === b.open;
const sameBar = (a: Candle, b: Candle) =>
  sameStart(a, b) && a.close === b.close && a.high === b.high && a.low === b.low && a.volume === b.volume;
