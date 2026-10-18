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
} from './registry';

export interface RunnerSeries extends SeriesStyle {
  values: number[];
  colors?: (string | undefined)[];
}

// Bars before the last are committed; the last (forming) bar is re-evaluated on every tick
// from the committed state, so a tick costs one step per indicator instead of a full recompute.
export class StudyRunner {
  readonly series: RunnerSeries[];
  readonly markers: Marker[] = [];
  tipMarkers: Marker[] = [];
  rays: Ray[] = [];
  private study: Study;
  private committed = 0;

  constructor(
    readonly def: IndicatorDef,
    readonly params: Params,
    private readonly ctx: ComputeContext,
  ) {
    this.series = seriesOf(def, params).map((s) => ({ ...s, values: [] }));
    this.study = def.create(params, ctx);
  }

  reset(candles: Candle[]) {
    this.study = this.def.create(this.params, this.ctx);
    for (const s of this.series) {
      s.values = new Array<number>(candles.length);
      s.colors = undefined;
    }
    this.markers.length = 0;
    this.tipMarkers = [];
    this.rays = [];
    this.committed = 0;
    for (let i = 0; i < candles.length - 1; i++) this.commit(candles[i]);
    if (candles.length > 0) this.tip(candles[candles.length - 1]);
  }

  commit(c: Candle) {
    const i = this.committed++;
    const bar = this.study.step(c, true);
    this.write(i, bar);
    for (const m of this.place(i, bar)) this.markers.push(m);
    this.tipMarkers = [];
    if (this.study.rays) this.rays = this.study.rays();
  }

  tip(c: Candle) {
    const bar = this.study.step(c, false);
    this.write(this.committed, bar);
    this.tipMarkers = this.place(this.committed, bar);
  }

  private write(i: number, bar: StudyBar) {
    this.series.forEach((s, k) => {
      s.values[i] = bar.values[k] ?? NaN;
      const color = bar.colors?.[k];
      if (color !== undefined || s.colors) (s.colors ??= [])[i] = color;
    });
  }

  private place(i: number, bar: StudyBar): Marker[] {
    return bar.markers?.map(({ back = 0, ...m }) => ({ ...m, index: i - back })) ?? [];
  }
}
