import { WORKER_FAILED } from '../staleBuild';
import type { Candle } from '../data/types';
import type { HostRequest, StudyOutput } from '../pine/scriptHost';
import { fillsOf, seriesOf, type ComputeContext, type Fill, type IndicatorDef, type Marker, type Params, type Ray, type Texts, type ScriptDrawings, type StrategyReport } from './registry';
import { moveAlong, type RunnerSeries } from './runner';

export interface ScriptChannel {
  key(source: string): number;
  post(msg: HostRequest, transfer?: Transferable[]): void;
  listen(key: number, onOutput: (out: StudyOutput) => void): () => void;
}

let shared: ScriptChannel | null = null;

// A few workers shared by every script on every chart, each started when a script is first given to it. Scripts are
// dealt out in turn, so a chart's scripts run side by side instead of queueing behind each other in one, and a script
// always goes to the same one, where it is already compiled and V8 has already optimised it.
function workerChannel(): ScriptChannel {
  if (shared) {
    return shared;
  }
  const size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  const workers: Worker[] = [];
  const listeners = new Map<number, (out: StudyOutput) => void>();
  const scripts = new Map<string, number>();
  const owner = new Map<number, number>();
  const workerFor = (key: number) => {
    const i = owner.get(key) ?? 0;
    if (!workers[i]) {
      workers[i] = new Worker(new URL('../pine/worker.ts', import.meta.url), { type: 'module' });
      workers[i].onmessage = (e: MessageEvent<StudyOutput>) => listeners.get(e.data.key)?.(e.data);
      workers[i].onerror = () => dispatchEvent(new Event(WORKER_FAILED));
    }
    return workers[i];
  };
  let next = 0;
  shared = {
    key: (source) => {
      let i = scripts.get(source);
      if (i === undefined) {
        scripts.set(source, (i = scripts.size % size));
      }
      owner.set(++next, i);
      return next;
    },
    post: (msg, transfer = []) => workerFor(msg.key).postMessage(msg, transfer),
    listen: (key, onOutput) => {
      listeners.set(key, onOutput);
      return () => {
        listeners.delete(key);
        owner.delete(key);
      };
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
  readonly given = new Set<string>();
  readonly pending = false;
  readonly def: IndicatorDef;
  readonly params: Params;
  readonly texts: Texts | undefined;
  readonly fills: Fill[];
  private shownDrawings: ScriptDrawings | null = null;
  private shownStrategy: StrategyReport | null = null;
  private shift = 0;
  private ready = false;
  private tipBusy = false;
  private nextTip: Candle | null = null;
  private readonly key: number;
  private readonly channel: ScriptChannel;
  private readonly stop: () => void;
  private readonly onUpdate: (full: boolean) => void;
  // The script is set up in the worker only once there are bars to run it on: a chart switching symbol or interval
  // replaces its runners before the bars arrive, and those never cost the worker anything.
  private create: HostRequest | null;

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
    this.texts = texts;
    this.onUpdate = onUpdate;
    this.channel = channel;
    this.series = seriesOf(def, params).map((s) => ({ ...s, values: [] }));
    this.fills = fillsOf(def, params);
    this.key = channel.key(def.source ?? def.id);
    this.stop = channel.listen(this.key, (out) => this.receive(out));
    this.create = {
      type: 'create',
      key: this.key,
      source: def.source ?? '',
      id: def.id,
      params,
      ...(texts ? { texts } : {}),
      intervalMs: ctx.intervalMs,
      zone: ctx.zone ?? 'utc',
      regularHours: ctx.regularHours ?? false,
    };
  }

  private post(msg: HostRequest, transfer?: Transferable[]) {
    if (this.create) {
      this.channel.post(this.create);
      this.create = null;
    }
    this.channel.post(msg, transfer);
  }

  get drawings() {
    return this.shownDrawings;
  }

  get drawingShift() {
    return this.ready ? 0 : this.shift;
  }

  // The script sees these bars only after the next begin().
  setIntrabars(timeframe: string, bars: readonly Candle[]) {
    this.given.add(timeframe);
    const packed = new Float64Array(bars.length * 6);
    bars.forEach((c, i) => packed.set(pack(c), i * 6));
    this.post({ type: 'intrabars', key: this.key, timeframe, bars: packed }, [packed.buffer]);
  }

  updateIntrabar(timeframe: string, bar: Candle) {
    this.post({ type: 'intrabar', key: this.key, timeframe, bar: pack(bar) });
  }

  get strategy() {
    return this.shownStrategy;
  }

  // Starts over on `candles`. What was shown stays, moved along, when the only change is `prepended` older bars.
  begin(candles: Candle[], prepended = 0) {
    this.ready = false;
    this.tipBusy = false;
    this.nextTip = null;
    if (prepended > 0) {
      moveAlong(this, prepended);
      this.shift += prepended;
    } else {
      for (const s of this.series) {
        s.values = [];
        s.colors = undefined;
      }
      this.markers = [];
      this.tipMarkers = [];
      this.rays = [];
      this.shownDrawings = null;
      this.shownStrategy = null;
      this.shift = 0;
    }
    if (this.create && candles.length === 0) {
      return;
    }
    const bars = new Float64Array(candles.length * 6);
    candles.forEach((c, i) => bars.set(pack(c), i * 6));
    this.post({ type: 'begin', key: this.key, bars }, [bars.buffer]);
  }

  advance() {
    return true;
  }

  commit(c: Candle) {
    this.post({ type: 'commit', key: this.key, bar: pack(c) });
  }

  tip(c: Candle) {
    if (this.tipBusy) {
      this.nextTip = c;
      return;
    }
    this.tipBusy = true;
    this.post({ type: 'tip', key: this.key, bar: pack(c) });
  }

  dispose() {
    if (!this.create) {
      this.channel.post({ type: 'dispose', key: this.key });
    }
    this.stop();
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
    this.shift = 0;
    this.ready = true;
    this.onUpdate(out.full);
  }
}
