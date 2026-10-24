import type { Candle } from '../data/types.ts';
import type { BarMarker, ComputeContext } from '../indicators/registry.ts';
import type { Pos } from './ast.ts';
import { NA } from './values.ts';
import { pricePrecision } from '../chart/format.ts';
import type { Broker } from './broker.ts';

export class PineRuntimeError extends Error {
  readonly line: number;
  readonly column: number;

  constructor(message: string, pos: Pos) {
    super(message);
    this.line = pos.line;
    this.column = pos.column;
  }
}

export class Ring {
  private readonly items: unknown[];
  private head = 0;
  count = 0;

  constructor(size: number) {
    this.items = new Array<unknown>(Math.max(1, size)).fill(NA);
  }

  push(v: unknown) {
    this.items[this.head] = v;
    this.head = this.head + 1 === this.items.length ? 0 : this.head + 1;
    if (this.count < this.items.length) {
      this.count++;
    }
  }

  // `back` 1 is the latest committed value: `x[1]` on the forming bar.
  get(back: number): unknown {
    if (back < 1 || back > this.count) {
      return NA;
    }
    const i = this.head - back;
    return this.items[i < 0 ? i + this.items.length : i];
  }
}

export interface Layout {
  names: string[];
  isVar: boolean[];
  depth: number[];
  sites: number;
}

export const newLayout = (): Layout => ({ names: [], isVar: [], depth: [], sites: 0 });

// The slots of one scope that runs once per bar: the script body, or one call site of a user function.
// `var` slots keep their committed value apart from the working one, so previewing a forming bar can't leak.
export class Frame {
  readonly vals: unknown[];
  readonly sites: unknown[];
  readonly root: Frame;
  private readonly saved: unknown[];
  private readonly inited: Uint8Array;
  readonly work: Uint8Array;
  private readonly rings: (Ring | null)[];
  private readonly layout: Layout;
  touched = false;

  constructor(layout: Layout, root?: Frame) {
    this.layout = layout;
    const n = layout.names.length;
    this.vals = new Array<unknown>(n).fill(NA);
    this.saved = new Array<unknown>(n).fill(NA);
    this.inited = new Uint8Array(n);
    this.work = new Uint8Array(n);
    this.rings = layout.depth.map((d) => (d > 0 ? new Ring(d) : null));
    this.sites = new Array<unknown>(layout.sites).fill(undefined);
    this.root = root ?? this;
  }

  enter(rt: Runtime) {
    if (this.touched) {
      return;
    }
    this.touched = true;
    rt.touched.push(this);
    const { isVar } = this.layout;
    for (let i = 0; i < this.vals.length; i++) {
      if (isVar[i]) {
        this.work[i] = this.inited[i];
        this.vals[i] = this.inited[i] ? this.saved[i] : NA;
      } else {
        this.vals[i] = NA;
      }
    }
  }

  history(slot: number, back: number) {
    return back === 0 ? this.vals[slot] : (this.rings[slot]?.get(back) ?? NA);
  }

  commit() {
    this.touched = false;
    const { isVar } = this.layout;
    for (let i = 0; i < this.vals.length; i++) {
      this.rings[i]?.push(this.vals[i]);
      if (isVar[i]) {
        this.saved[i] = this.vals[i];
        this.inited[i] = this.work[i];
      }
    }
  }
}

export class PineArray {
  items: unknown[];
  private readonly rt: Runtime;

  constructor(rt: Runtime, items: unknown[]) {
    this.rt = rt;
    this.items = items;
  }

  // Arrays are shared by reference, so a preview snapshots any array before its first change, to be restored before
  // the next run.
  mutate(): unknown[] {
    if (!this.rt.commit && !this.rt.journal.has(this)) {
      const items = this.items.slice();
      this.rt.journal.set(this, () => (this.items = items));
    }
    return this.items;
  }
}

// A map, shared by reference and snapshotted before its first change in a preview, as arrays are.
export class PineMap {
  entries: Map<unknown, unknown>;
  private readonly rt: Runtime;

  constructor(rt: Runtime, entries: Map<unknown, unknown>) {
    this.rt = rt;
    this.entries = entries;
  }

  mutate(): Map<unknown, unknown> {
    if (!this.rt.commit && !this.rt.journal.has(this)) {
      const before = new Map(this.entries);
      this.rt.journal.set(this, () => (this.entries = before));
    }
    return this.entries;
  }
}

// A matrix, row by row in one list, shared by reference and snapshotted before its first change in a preview.
export class PineMatrix {
  rows: number;
  cols: number;
  data: unknown[];
  private readonly rt: Runtime;

  constructor(rt: Runtime, rows: number, cols: number, data: unknown[]) {
    this.rt = rt;
    this.rows = rows;
    this.cols = cols;
    this.data = data;
  }

  mutate(): unknown[] {
    if (!this.rt.commit && !this.rt.journal.has(this)) {
      const { rows, cols, data } = this;
      const before = data.slice();
      this.rt.journal.set(this, () => {
        [this.rows, this.cols, this.data] = [rows, cols, before];
      });
    }
    return this.data;
  }
}

// An object of a user-defined type. Shared by reference like arrays, so a preview of the forming bar snapshots its
// fields before the first change, to be put back before the next run.
export class PineObject {
  readonly type: string;
  fields: Record<string, unknown>;
  private readonly rt: Runtime;

  constructor(rt: Runtime, type: string, fields: Record<string, unknown>) {
    this.rt = rt;
    this.type = type;
    this.fields = fields;
  }

  mutate(): Record<string, unknown> {
    if (!this.rt.commit && !this.rt.journal.has(this)) {
      const before = { ...this.fields };
      this.rt.journal.set(this, () => (this.fields = before));
    }
    return this.fields;
  }
}

// Loop steps plus array elements created, per bar, across the whole script, so nesting cannot multiply the limit
// and one script cannot stall the chart or the server's alerts.
export const MAX_WORK = 1_000_000;
export const MAX_ARRAY_SIZE = 100_000;
export const TOO_MUCH_WORK = 'The script did too much work on one bar (over 1,000,000 loop steps or array elements)';

// Checks a collection may take `extra` more elements, and counts them towards the bar's work.
export function room(rt: Runtime, size: number, extra: number) {
  if (size + extra > MAX_ARRAY_SIZE) {
    throw new PineRuntimeError(`Arrays hold at most ${MAX_ARRAY_SIZE.toLocaleString('en-US')} elements`, { line: 0, column: 0 });
  }
  rt.work += extra;
  if (rt.work > MAX_WORK) {
    throw new PineRuntimeError(TOO_MUCH_WORK, { line: 0, column: 0 });
  }
}

const NO_MARKERS: BarMarker[] = [];

const SOURCES = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4', 'hlcc4'] as const;
export type SourceName = (typeof SOURCES)[number];
export const SOURCE_NAMES: readonly SourceName[] = SOURCES;

export class Runtime {
  bar: Candle = { time: 0, open: NaN, high: NaN, low: NaN, close: NaN, volume: NaN };
  commit = true;
  barIndex = 0;
  isNewBar = true;
  ctl: 0 | 1 | 2 = 0;
  work = 0;
  readonly touched: Frame[] = [];
  // How to undo what the last preview changed in shared objects (arrays, drawings), by object. The undo runs at the
  // start of the next run rather than at the end of the preview, so the preview's drawings stay up until then.
  readonly journal = new Map<object, () => void>();
  // The lines, labels and boxes currently drawn, oldest first, and how many of each a script keeps.
  readonly drawings = {
    line: new PineArray(this, []),
    label: new PineArray(this, []),
    box: new PineArray(this, []),
    table: new PineArray(this, []),
  };
  readonly drawingLimits = { line: 50, label: 50, box: 50 };
  readonly ctx: ComputeContext;
  inputs: unknown[] = [];
  values: number[] = [];
  colors: (string | undefined)[] = [];
  markers = NO_MARKERS;
  // What this run's security() calls returned this bar, by call, for a run on a lower timeframe to read.
  secured: unknown[] = [];
  // On the chart's own run: answers security() calls for higher timeframes.
  higherTimeframe: ((call: number, timeframe: string, lookahead: boolean) => unknown) | null = null;
  lowerTimeframe: ((call: number, timeframe: string, symbol: string) => unknown[]) | null = null;
  // On the chart's own run: answers security() calls for another symbol, at the chart's timeframe ('') or another.
  otherSymbol: ((call: number, symbol: string, timeframe: string, lookahead: boolean, gaps: boolean) => unknown) | null = null;
  // The symbol a run over another symbol's bars stands for, as the script names it; its own requests read it directly.
  symbol = '';
  // Set on a run over a shorter timeframe's bars, where every request.security_lower_tf() call reads its expression.
  intrabarRun = false;
  // A strategy's broker, on the chart's own run of a strategy() script.
  broker: Broker | null = null;
  // The symbol's price step, judged from its first bar's price.
  mintick = NaN;
  private readonly barRings = new Map<string, Ring>();
  private seed = 1;
  private committedSeed = 1;
  private lastTip = -1;

  constructor(ctx: ComputeContext) {
    this.ctx = ctx;
  }

  setup(inputs: unknown[], seriesCount: number, history: Map<string, number>) {
    this.inputs = inputs;
    this.values = new Array<number>(seriesCount).fill(NaN);
    this.colors = new Array<string | undefined>(seriesCount).fill(undefined);
    for (const [name, depth] of history) {
      this.barRings.set(name, new Ring(depth));
    }
  }

  begin(c: Candle, commit: boolean) {
    for (const undo of this.journal.values()) {
      undo();
    }
    this.journal.clear();
    if (Number.isNaN(this.mintick) && Number.isFinite(c.close)) {
      this.mintick = 10 ** -pricePrecision(c.close);
    }
    this.bar = c;
    this.commit = commit;
    this.isNewBar = commit || this.lastTip !== this.barIndex;
    if (!commit) {
      this.lastTip = this.barIndex;
    }
    this.ctl = 0;
    this.work = 0;
    this.seed = this.committedSeed;
    this.values.fill(NaN);
    this.colors.fill(undefined);
    this.secured.fill(NA);
    this.markers = NO_MARKERS;
  }

  mark(m: BarMarker) {
    if (this.markers === NO_MARKERS) {
      this.markers = [];
    }
    this.markers.push(m);
  }

  end() {
    if (this.commit) {
      for (const f of this.touched) {
        f.commit();
      }
      for (const [name, ring] of this.barRings) {
        ring.push(this.source(name));
      }
      this.committedSeed = this.seed;
      this.barIndex++;
    } else {
      for (const f of this.touched) {
        f.touched = false;
      }
    }
    this.touched.length = 0;
  }

  source(name: string): number {
    const c = this.bar;
    switch (name) {
      case 'open':
        return c.open;
      case 'high':
        return c.high;
      case 'low':
        return c.low;
      case 'close':
        return c.close;
      case 'volume':
        return c.volume;
      case 'time':
        return c.time;
      case 'hl2':
        return (c.high + c.low) / 2;
      case 'hlc3':
        return (c.high + c.low + c.close) / 3;
      case 'ohlc4':
        return (c.open + c.high + c.low + c.close) / 4;
      case 'hlcc4':
        return (c.high + c.low + 2 * c.close) / 4;
      case 'bar_index':
        return this.barIndex;
      default:
        return NaN;
    }
  }

  ring(name: string): Ring {
    return this.barRings.get(name)!;
  }

  random(min: number, max: number) {
    this.seed = (this.seed * 16807) % 2147483647;
    return min + ((this.seed - 1) / 2147483646) * (max - min);
  }
}
