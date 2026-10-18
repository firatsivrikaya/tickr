import type { Candle } from '../data/types';
import {
  seriesOf,
  type ComputeContext,
  type IndicatorDef,
  type Marker,
  type Params,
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
  readonly markers: Marker[] = [];
  tipMarkers: Marker[] = [];
  rays: Ray[] = [];
  private study: Study;
  private committed = 0;
  private readonly last = { index: -1, time: NaN };

  readonly def: IndicatorDef;
  readonly params: Params;
  private readonly ctx: ComputeContext;

  constructor(
    def: IndicatorDef,
    params: Params,
    ctx: ComputeContext,
  ) {
    this.def = def;
    this.params = params;
    this.ctx = { ...ctx, lastBar: this.last };
    this.series = seriesOf(def, params).map((s) => ({ ...s, values: [] }));
    this.study = def.create(params, this.ctx);
  }

  get drawings() {
    return this.study.drawings?.() ?? null;
  }

  get strategy() {
    return this.study.strategy?.() ?? null;
  }

  reset(candles: Candle[]) {
    this.last.index = candles.length - 1;
    this.last.time = candles[candles.length - 1]?.time ?? NaN;
    this.study = this.def.create(this.params, this.ctx);
    for (const s of this.series) {
      s.values = new Array<number>(candles.length).fill(NaN);
      s.colors = undefined;
    }
    this.markers.length = 0;
    this.tipMarkers = NO_MARKERS;
    this.rays = [];
    this.committed = 0;
    for (let i = 0; i < candles.length - 1; i++) this.append(candles[i]);
    if (this.study.rays) this.rays = this.study.rays();
    if (candles.length > 0) this.tip(candles[candles.length - 1]);
  }

  commit(c: Candle) {
    this.append(c);
    this.tipMarkers = NO_MARKERS;
    if (this.study.rays) this.rays = this.study.rays();
  }

  private append(c: Candle) {
    const i = this.committed++;
    const bar = this.study.step(c, true);
    this.write(i, bar);
    if (bar.markers) for (const m of this.place(i, bar)) this.markers.push(m);
  }

  tip(c: Candle) {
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
    for (let k = 0; k < this.series.length; k++) {
      const s = this.series[k];
      s.values[i] = values[k] ?? NaN;
      const color = colors?.[k];
      if (color !== undefined || s.colors) (s.colors ??= [])[i] = color;
    }
  }

  private place(i: number, bar: StudyBar): Marker[] {
    if (!bar.markers?.length) return NO_MARKERS;
    return bar.markers.map(({ back = 0, ...m }) => ({ ...m, index: i - back }));
  }
}
