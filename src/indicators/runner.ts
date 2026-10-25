import type { Candle } from '../data/types';
import {
  seriesOf,
  type ComputeContext,
  type IndicatorDef,
  type Marker,
  type Params,
  type Texts,
  type Ray,
  type SeriesStyle,
  type Study,
  type StudyBar,
} from './registry.ts';

export interface RunnerSeries extends SeriesStyle {
  values: number[];
  colors?: (string | undefined)[];
}

const NO_MARKERS: Marker[] = [];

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

  readonly def: IndicatorDef;
  readonly params: Params;
  private readonly ctx: ComputeContext;
  private readonly texts: Texts | undefined;

  constructor(def: IndicatorDef, params: Params, ctx: ComputeContext, texts?: Texts) {
    this.def = def;
    this.params = params;
    this.texts = texts;
    this.ctx = { ...ctx, lastBar: this.last };
    this.series = seriesOf(def, params).map((s) => ({ ...s, values: [] }));
    this.out = this.series;
    this.study = def.create(params, this.ctx, texts);
  }

  get pending() {
    return this.source !== null;
  }

  get drawings() {
    return this.pending ? null : (this.study.drawings?.() ?? null);
  }

  get strategy() {
    return this.pending ? null : (this.study.strategy?.() ?? null);
  }

  get intrabars() {
    return this.study.intrabars?.() ?? [];
  }

  reset(candles: Candle[]) {
    this.begin(candles);
    this.advance(Infinity);
  }

  // Starts over on `candles`, which may keep growing until advance() finishes; until then nothing is shown.
  begin(candles: Candle[]) {
    this.source = candles;
    this.study = this.def.create(this.params, this.ctx, this.texts);
    for (const s of this.series) {
      s.values = [];
      s.colors = undefined;
    }
    this.out = this.series.map(() => ({ values: new Array<number>(candles.length).fill(NaN) }));
    this.markers = [];
    this.outMarkers = [];
    this.tipMarkers = NO_MARKERS;
    this.rays = [];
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
