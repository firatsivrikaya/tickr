import type { Candle } from '../data/types.ts';
import type { BarMarker, ComputeContext, Lines } from '../indicators/registry.ts';
import type { Pos } from './ast.ts';
import { NA, num } from './values.ts';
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

// `var` slots keep their committed value apart from the working one, so previewing a forming bar can't leak.
export class Frame {
  readonly vals: unknown[];
  readonly sites: unknown[];
  readonly root: Frame;
  private readonly saved: unknown[];
  private readonly inited: Uint8Array;
  readonly work: Uint8Array;
  private readonly rings: (Ring | null)[];
  private readonly kept: number[] = [];
  private readonly vars: number[] = [];
  touched = false;

  constructor(layout: Layout, root?: Frame) {
    const n = layout.names.length;
    this.vals = new Array<unknown>(n).fill(NA);
    this.saved = new Array<unknown>(n).fill(NA);
    this.inited = new Uint8Array(n);
    this.work = new Uint8Array(n);
    this.rings = layout.depth.map((d) => (d > 0 ? new Ring(d) : null));
    this.sites = new Array<unknown>(layout.sites).fill(undefined);
    this.root = root ?? this;
    for (let i = 0; i < n; i++) {
      if (this.rings[i]) {
        this.kept.push(i);
      }
      if (layout.isVar[i]) {
        this.vars.push(i);
      }
    }
  }

  enter(rt: Runtime) {
    if (this.touched) {
      return;
    }
    this.touched = true;
    rt.touched.push(this);
    const { vals } = this;
    for (let i = 0; i < vals.length; i++) {
      vals[i] = NA;
    }
    for (const i of this.vars) {
      this.work[i] = this.inited[i];
      if (this.inited[i]) {
        this.vals[i] = this.saved[i];
      }
    }
  }

  history(slot: number, back: number) {
    return back === 0 ? this.vals[slot] : (this.rings[slot]?.get(back) ?? NA);
  }

  commit() {
    this.touched = false;
    for (const i of this.kept) {
      this.rings[i]!.push(this.vals[i]);
    }
    for (const i of this.vars) {
      this.saved[i] = this.vals[i];
      this.inited[i] = this.work[i];
    }
  }
}

export class PineArray {
  items: unknown[];
  private readonly rt: Runtime;
  // The sum and count of the numbers among the first `summed` items.
  private sum = 0;
  private count = 0;
  private summed = 0;
  private before: unknown[] | null = null;
  private appendedFrom = 0;
  private readonly drawing: boolean;

  constructor(rt: Runtime, items: unknown[], drawing = false) {
    this.rt = rt;
    this.items = items;
    this.drawing = drawing;
  }

  mutate(): unknown[] {
    this.snapshot();
    if (this.drawing) {
      this.rt.drawn++;
    }
    if (!this.rt.commit && this.before === null) {
      this.before = this.items.slice(0, this.appendedFrom);
    }
    this.summed = 0;
    return this.items;
  }

  append(value: unknown) {
    this.snapshot();
    if (this.drawing) {
      this.rt.drawn++;
    }
    this.items.push(value);
  }

  // Scripts average lists that grow by one each bar, so a total goes on from the last one unless an item changed.
  total() {
    if (this.summed === 0) {
      this.sum = 0;
      this.count = 0;
    }
    for (; this.summed < this.items.length; this.summed++) {
      const x = num(this.items[this.summed]);
      if (!Number.isNaN(x)) {
        this.sum += x;
        this.count++;
      }
    }
    return { sum: this.sum, count: this.count };
  }

  // Arrays are shared by reference, so a preview's changes are undone before the next run. Scripts mostly push one
  // item a bar, so until an item changes the undo only cuts the array back: copying it on every tick costs its length.
  private snapshot() {
    if (!this.rt.commit && !this.rt.journal.has(this)) {
      const { sum, count, summed } = this;
      const length = this.items.length;
      this.before = null;
      this.appendedFrom = length;
      this.rt.journal.set(this, () => {
        if (this.before) {
          this.items = this.before;
        } else {
          this.items.length = length;
        }
        this.sum = sum;
        this.count = count;
        this.summed = summed;
        if (this.drawing) {
          this.rt.drawn++;
        }
      });
    }
  }
}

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

// Row-major in `data`.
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
  // Undone at the start of the next run, not the end of the preview, so the preview's drawings stay up until then.
  readonly journal = new Map<object, () => void>();
  readonly drawings = {
    line: new PineArray(this, [], true),
    label: new PineArray(this, [], true),
    box: new PineArray(this, [], true),
    table: new PineArray(this, [], true),
  };
  drawn = 0;
  readonly touchedDrawings = new Set<object>();
  readonly drawingLimits = { line: 50, label: 50, box: 50 };
  readonly ctx: ComputeContext;
  inputs: unknown[] = [];
  lines: Lines | undefined;
  values: number[] = [];
  colors: (string | undefined)[] = [];
  markers = NO_MARKERS;
  secured: unknown[] = [];
  higherTimeframe: ((call: number, timeframe: string, lookahead: boolean, gaps: boolean) => unknown) | null = null;
  lowerTimeframe: ((call: number, timeframe: string, symbol: string) => unknown[]) | null = null;
  otherSymbol: ((call: number, symbol: string, timeframe: string, lookahead: boolean, gaps: boolean) => unknown) | null = null;
  symbol = '';
  intrabarRun = false;
  broker: Broker | null = null;
  mintick = NaN;
  previousTime = NaN;
  private committedTime = NaN;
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
    if (c.time !== this.committedTime) {
      this.previousTime = this.committedTime;
    }
    if (commit) {
      this.committedTime = c.time;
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
