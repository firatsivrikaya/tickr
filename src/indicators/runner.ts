import type { Candle } from '../data/types';
import {
  fillsOf,
  seriesOf,
  type ComputeContext,
  type Fill,
  type IndicatorDef,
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

interface Shown {
  series: RunnerSeries[];
  markers: Marker[];
  tipMarkers: Marker[];
  rays: Ray[];
}

// Bars put in front of the chart's move everything already shown that many bars along, so it stays on screen until
// the recompute over the longer history replaces it.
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

// Bars before the last are committed; the last (forming) bar is re-evaluated on every tick
// from the committed state, so a tick costs one step per indicator instead of a full recompute.
export class StudyRunner {
  readonly series: RunnerSeries[];
  markers: Marker[] = [];
  tipMarkers: Marker[] = [];
  rays: Ray[] = [];
  private study: Study;
  private committed = 0;
  private readonly last = { index: -1, time: NaN };
  // While history is being computed in slices: the bars to work through, and the outputs being filled in, which
  // replace the visible ones only once the last bar is done.
  private source: Candle[] | null = null;
  private out: { values: number[]; colors?: (string | undefined)[] }[];
  private outMarkers: Marker[] = this.markers;
  // A script's drawings and strategy from before the recompute, and how many bars have been put in front since.
  private kept: { drawings: ScriptDrawings | null; strategy: StrategyReport | null } | null = null;
  private shift = 0;

  readonly def: IndicatorDef;
  readonly params: Params;
  private readonly ctx: ComputeContext;
  readonly texts: Texts | undefined;
  readonly fills: Fill[];

  constructor(def: IndicatorDef, params: Params, ctx: ComputeContext, texts?: Texts) {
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

  get drawings() {
    return this.pending ? (this.kept?.drawings ?? null) : (this.study.drawings?.() ?? null);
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

  // Starts over on `candles`, which may keep growing until advance() finishes. Until then nothing is shown, unless
  // the only change is `prepended` older bars: then what was shown stays, moved along.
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
    this.study = this.def.create(this.params, this.ctx, this.texts);
    this.out = this.series.map(() => ({ values: new Array<number>(candles.length).fill(NaN) }));
    this.outMarkers = [];
    this.committed = 0;
  }

  // Computes closed bars until `deadline` (a performance.now() time); true once every bar is done and shown.
  advance(deadline: number) {
    const candles = this.source;
    if (!candles) {
      return true;
    }
    this.last.index = candles.length - 1;
    this.last.time = candles[candles.length - 1]?.time ?? NaN;
    const start = this.committed;
    while (this.committed < candles.length - 1) {
      if (this.committed !== start && (this.committed & 63) === 0 && performance.now() >= deadline) {
        return false;
      }
      this.append(candles[this.committed]);
    }
    this.source = null;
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
    if (candles.length > 0) {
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

  private append(c: Candle) {
    const i = this.committed++;
    const bar = this.study.step(c, true);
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
    const bar = this.study.step(c, false);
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
