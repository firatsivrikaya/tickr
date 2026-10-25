import type { Candle } from '../data/types';
import type { HostRequest, StudyOutput } from '../pine/scriptHost';
import { seriesOf, type ComputeContext, type IndicatorDef, type Marker, type Params, type Ray, type Texts, type ScriptDrawings, type StrategyReport } from './registry';
import type { RunnerSeries } from './runner';

export interface ScriptChannel {
  key(): number;
  post(msg: HostRequest, transfer?: Transferable[]): void;
  listen(key: number, onOutput: (out: StudyOutput) => void): () => void;
}

let shared: ScriptChannel | null = null;

// One worker for every script on every chart, started with the first one.
function workerChannel(): ScriptChannel {
  if (shared) {
    return shared;
  }
  const worker = new Worker(new URL('../pine/worker.ts', import.meta.url), { type: 'module' });
  const listeners = new Map<number, (out: StudyOutput) => void>();
  let next = 0;
  worker.onmessage = (e: MessageEvent<StudyOutput>) => listeners.get(e.data.key)?.(e.data);
  shared = {
    key: () => ++next,
    post: (msg, transfer = []) => worker.postMessage(msg, transfer),
    listen: (key, onOutput) => {
      listeners.set(key, onOutput);
      return () => listeners.delete(key);
    },
  };
  return shared;
}

export const workersAvailable = () => typeof Worker !== 'undefined';

const pack = (c: Candle) => [c.time, c.open, c.high, c.low, c.close, c.volume];

// Runs a Pine script in the worker, so even a script that takes tens of milliseconds a tick never holds up panning,
// zooming or the next price. The chart reads it like a StudyRunner; its values arrive a moment later and `onUpdate`
// asks for a repaint. While the worker is busy with one tip, only the newest waits behind it.
export class WorkerRunner {
  readonly series: RunnerSeries[];
  markers: Marker[] = [];
  tipMarkers: Marker[] = [];
  rays: Ray[] = [];
  intrabars: string[] = [];
  // The timeframes whose bars the worker has.
  readonly given = new Set<string>();
  readonly pending = false;
  readonly def: IndicatorDef;
  readonly params: Params;
  private shownDrawings: ScriptDrawings | null = null;
  private shownStrategy: StrategyReport | null = null;
  private ready = false;
  private tipBusy = false;
  private nextTip: Candle | null = null;
  private readonly key: number;
  private readonly channel: ScriptChannel;
  private readonly stop: () => void;
  private readonly onUpdate: (full: boolean) => void;

  constructor(
    def: IndicatorDef,
    params: Params,
    ctx: ComputeContext,
    onUpdate: (full: boolean) => void,
    channel = workerChannel(),
    texts?: Texts,
  ) {
    this.def = def;
    this.params = params;
    this.onUpdate = onUpdate;
    this.channel = channel;
    this.series = seriesOf(def, params).map((s) => ({ ...s, values: [] }));
    this.key = channel.key();
    this.stop = channel.listen(this.key, (out) => this.receive(out));
    channel.post({
      type: 'create',
      key: this.key,
      source: def.source ?? '',
      id: def.id,
      params,
      ...(texts ? { texts } : {}),
      intervalMs: ctx.intervalMs,
      zone: ctx.zone ?? 'utc',
    });
  }

  get drawings() {
    return this.ready ? this.shownDrawings : null;
  }

  // The script sees these bars only after the next begin().
  setIntrabars(timeframe: string, bars: readonly Candle[]) {
    this.given.add(timeframe);
    const packed = new Float64Array(bars.length * 6);
    bars.forEach((c, i) => packed.set(pack(c), i * 6));
    this.channel.post({ type: 'intrabars', key: this.key, timeframe, bars: packed }, [packed.buffer]);
  }

  updateIntrabar(timeframe: string, bar: Candle) {
    this.channel.post({ type: 'intrabar', key: this.key, timeframe, bar: pack(bar) });
  }

  get strategy() {
    return this.ready ? this.shownStrategy : null;
  }

  begin(candles: Candle[]) {
    this.ready = false;
    this.tipBusy = false;
    this.nextTip = null;
    for (const s of this.series) {
      s.values = [];
      s.colors = undefined;
    }
    this.markers = [];
    this.tipMarkers = [];
    this.rays = [];
    const bars = new Float64Array(candles.length * 6);
    candles.forEach((c, i) => bars.set(pack(c), i * 6));
    this.channel.post({ type: 'begin', key: this.key, bars }, [bars.buffer]);
  }

  advance() {
    return true;
  }

  commit(c: Candle) {
    this.channel.post({ type: 'commit', key: this.key, bar: pack(c) });
  }

  tip(c: Candle) {
    if (this.tipBusy) {
      this.nextTip = c;
      return;
    }
    this.tipBusy = true;
    this.channel.post({ type: 'tip', key: this.key, bar: pack(c) });
  }

  dispose() {
    this.stop();
    this.channel.post({ type: 'dispose', key: this.key });
  }

  private receive(out: StudyOutput) {
    if (out.tip) {
      this.tipBusy = false;
      const next = this.nextTip;
      this.nextTip = null;
      if (next) {
        this.tip(next);
      }
    }
    // Answers to messages sent before the latest restart are about bars the chart no longer has.
    if (!this.ready && !out.full) {
      return;
    }
    this.series.forEach((s, k) => {
      const values = out.values[k] ?? [];
      const colors = out.colors[k];
      if (out.full) {
        s.values = values;
        s.colors = colors;
        return;
      }
      s.values.length = out.length;
      for (let i = 0; i < values.length; i++) {
        s.values[out.from + i] = values[i];
      }
      if (colors) {
        s.colors ??= [];
        for (let i = 0; i < colors.length; i++) {
          s.colors[out.from + i] = colors[i];
        }
      }
    });
    this.markers = out.full ? out.markers : out.markers.length ? [...this.markers, ...out.markers] : this.markers;
    this.tipMarkers = out.tipMarkers;
    this.rays = out.rays;
    this.shownDrawings = out.drawings;
    if (out.strategy !== undefined) {
      this.shownStrategy = out.strategy;
    }
    this.intrabars = out.intrabars;
    this.ready = true;
    this.onUpdate(out.full);
  }
}
