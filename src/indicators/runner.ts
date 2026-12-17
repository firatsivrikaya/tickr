import type { Candle } from '../data/types.ts';
import {
  fillsOf,
  seriesOf,
  type ComputeContext,
  type Fill,
  type IndicatorDef,
  type Lines,
  type Marker,
  type Params,
  type Texts,
  type Ray,
  type ScriptDrawings,
  type SeriesStyle,
  type StrategyReport,
  type Study,
  type StudyBar,
} from './registry.ts';

export interface RunnerSeries extends SeriesStyle {
  values: number[];
  colors?: (string | undefined)[];
}

const NO_MARKERS: Marker[] = [];

export interface LineSource {
  readonly series: RunnerSeries[];
  // Bars whose values are final, or -1 while its history is being worked out.
  readonly settled: number;
  // Goes up each time its history is worked out afresh.
  readonly version: number;
}

export interface Feed {
  from: LineSource;
  line: number;
}

// The lines of other indicators that one reads as its sources.
export class Upstream {
  readonly feeds: readonly (Feed | undefined)[];
  private readonly lines: (number | undefined)[] = [];
  private builtOn = NaN;

  constructor(feeds: readonly (Feed | undefined)[]) {
    this.feeds = feeds;
  }

  get settled() {
    return this.feeds.reduce((least, f) => (f ? Math.min(least, f.from.settled) : least), Infinity);
  }

  private get version() {
    return this.feeds.reduce((sum, f) => sum + (f ? f.from.version : 0), 0);
  }

  get outdated() {
    return !Number.isNaN(this.builtOn) && this.builtOn !== this.version;
  }

  restart() {
    this.builtOn = NaN;
  }

  use() {
    this.builtOn = this.version;
  }

  at(i: number): Lines {
    for (let k = 0; k < this.feeds.length; k++) {
      const f = this.feeds[k];
      this.lines[k] = f && (f.from.series[f.line]?.values[i] ?? NaN);
    }
    return this.lines;
  }
}

interface Shown {
  series: RunnerSeries[];
  markers: Marker[];
  tipMarkers: Marker[];
  rays: Ray[];
}

export function moveAlong(shown: Shown, bars: number) {
  for (const s of shown.series) {
    if (s.values.length) {
      s.values = new Array<number>(bars).fill(NaN).concat(s.values);
    }
    if (s.colors) {
      s.colors = new Array<string | undefined>(bars).fill(undefined).concat(s.colors);
    }
  }
  const move = <T extends { index: number }>(list: T[]) => list.map((m) => ({ ...m, index: m.index + bars }));
  shown.markers = move(shown.markers);
  shown.tipMarkers = move(shown.tipMarkers);
  shown.rays = move(shown.rays);
}

export class StudyRunner {
  readonly series: RunnerSeries[];
  markers: Marker[] = [];
  tipMarkers: Marker[] = [];
  rays: Ray[] = [];
  private study: Study;
  private committed = 0;
  private readonly last = { index: -1, time: NaN };
  // Slices fill these outputs, which replace the visible ones only once the last bar is done.
  private source: Candle[] | null = null;
  private out: { values: number[]; colors?: (string | undefined)[] }[];
  private outMarkers: Marker[] = this.markers;
  private kept: { drawings: ScriptDrawings | null; strategy: StrategyReport | null } | null = null;
  private shift = 0;

  readonly def: IndicatorDef;
  readonly params: Params;
  private readonly ctx: ComputeContext;
  readonly texts: Texts | undefined;
  readonly fills: Fill[];
  readonly upstream: Upstream | null;
  version = 0;

  constructor(def: IndicatorDef, params: Params, ctx: ComputeContext, texts?: Texts, upstream: Upstream | null = null) {
    this.upstream = upstream;
    this.def = def;
    this.params = params;
    this.texts = texts;
    this.ctx = { ...ctx, lastBar: this.last };
    this.series = seriesOf(def, params).map((s) => ({ ...s, values: [] }));
    this.fills = fillsOf(def, params);
    this.out = this.series;
    this.study = def.create(params, this.ctx, texts);
  }

  get pending() {
    return this.source !== null;
  }

  get settled() {
    return this.pending ? -1 : this.committed;
  }

  get drawings() {
    return this.pending ? (this.kept?.drawings ?? null) : (this.study.drawings?.() ?? null);
  }

  get drawn() {
    return this.pending ? null : (this.study.drawn?.() ?? null);
  }

  get drawingShift() {
    return this.pending ? this.shift : 0;
  }

  get strategy() {
    return this.pending ? (this.kept?.strategy ?? null) : (this.study.strategy?.() ?? null);
  }

  get intrabars() {
    return this.study.intrabars?.() ?? [];
  }

  reset(candles: Candle[]) {
    this.begin(candles);
    this.advance(Infinity);
  }

  // Nothing shows until advance() finishes, unless only `prepended` older bars changed: then what was shown stays.
  begin(candles: Candle[], prepended = 0) {
    if (prepended > 0) {
      if (!this.pending) {
        this.kept = { drawings: this.drawings, strategy: this.strategy };
      }
      moveAlong(this, prepended);
      this.shift += prepended;
    } else {
      for (const s of this.series) {
        s.values = [];
        s.colors = undefined;
      }
      this.markers = [];
      this.tipMarkers = NO_MARKERS;
      this.rays = [];
      this.kept = null;
      this.shift = 0;
    }
    this.source = candles;
    this.upstream?.restart();
    this.study = this.def.create(this.params, this.ctx, this.texts);
    this.out = this.series.map(() => ({ values: new Array<number>(candles.length).fill(NaN) }));
    this.outMarkers = [];
    this.committed = 0;
  }

  advance(deadline: number) {
    const candles = this.source;
    if (!candles) {
      return true;
    }
    this.last.index = candles.length - 1;
    this.last.time = candles[candles.length - 1]?.time ?? NaN;
    this.upstream?.use();
    const end = Math.min(candles.length - 1, this.upstream?.settled ?? Infinity);
    const start = this.committed;
    while (this.committed < end) {
      if (this.committed !== start && (this.committed & 63) === 0 && performance.now() >= deadline) {
        return false;
      }
      this.append(candles[this.committed]);
    }
    this.source = null;
    this.version++;
    this.kept = null;
    this.shift = 0;
    this.series.forEach((s, k) => {
      s.values = this.out[k].values;
      s.colors = this.out[k].colors;
    });
    this.out = this.series;
    this.markers = this.outMarkers;
    if (this.study.rays) {
      this.rays = this.study.rays();
    }
    if (candles.length > 0 && this.committed === candles.length - 1) {
      this.tip(candles[candles.length - 1]);
    }
    return true;
  }

  commit(c: Candle) {
    if (this.pending) {
      return;
    }
    this.append(c);
    this.tipMarkers = NO_MARKERS;
    if (this.study.rays) {
      this.rays = this.study.rays();
    }
  }

  // Brings an indicator reading another's line up to the bars that line is final for.
  follow(candles: Candle[]) {
    const to = this.upstream!.settled;
    if (this.pending || to < 0) {
      return;
    }
    while (this.committed < to) {
      this.commit(candles[this.committed]);
    }
    if (to === candles.length - 1) {
      this.tip(candles[to]);
    }
  }

  private append(c: Candle) {
    const i = this.committed++;
    const bar = this.study.step(c, true, this.upstream?.at(i));
    this.write(i, bar);
    if (bar.markers) {
      for (const m of this.place(i, bar)) {
        this.outMarkers.push(m);
      }
    }
  }

  tip(c: Candle) {
    if (this.pending) {
      return;
    }
    if (this.committed >= this.last.index) {
      this.last.index = this.committed;
      this.last.time = c.time;
    }
    const bar = this.study.step(c, false, this.upstream?.at(this.committed));
    this.write(this.committed, bar);
    this.tipMarkers = this.place(this.committed, bar);
  }

  private write(i: number, bar: StudyBar) {
    const { values, colors } = bar;
    for (let k = 0; k < this.out.length; k++) {
      const s = this.out[k];
      s.values[i] = values[k] ?? NaN;
      const color = colors?.[k];
      if (color !== undefined || s.colors) {
        (s.colors ??= [])[i] = color;
      }
    }
  }

  private place(i: number, bar: StudyBar): Marker[] {
    if (!bar.markers?.length) {
      return NO_MARKERS;
    }
    return bar.markers.map(({ back = 0, ...m }) => ({ ...m, index: i - back }));
  }
}
