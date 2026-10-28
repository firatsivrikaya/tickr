import type { Candle, ExchangeZone } from '../data/types';
import { newYorkDay, utcDay } from '../data/sessions';
import type { Marker, Ray, ScriptDrawings, StrategyReport } from '../indicators/registry';
import { mergeIntrabar } from '../indicators/intrabars';
import { StudyRunner } from '../indicators/runner';
import { compile } from './index';

// What crosses between the chart and the script worker. Bars travel as flat arrays of six numbers each.
export type HostRequest =
  | {
      type: 'create';
      key: number;
      source: string;
      id: string;
      params: Record<string, number>;
      texts?: Record<string, string>;
      intervalMs: number;
      zone: ExchangeZone;
      regularHours: boolean;
    }
  | { type: 'begin'; key: number; bars: Float64Array }
  | { type: 'commit'; key: number; bar: number[] }
  | { type: 'tip'; key: number; bar: number[] }
  // Bars of a shorter timeframe the script requests: all of them, then each live one as it changes or starts.
  | { type: 'intrabars'; key: number; timeframe: string; bars: Float64Array }
  | { type: 'intrabar'; key: number; timeframe: string; bar: number[] }
  | { type: 'dispose'; key: number };

export interface StudyOutput {
  key: number;
  // Every bar's values from `from` on; `full` replaces what the chart had.
  full: boolean;
  from: number;
  length: number;
  values: number[][];
  colors: ((string | undefined)[] | undefined)[];
  // Closed-bar markers added since the last message (all of them when `full`).
  markers: Marker[];
  tipMarkers: Marker[];
  rays: Ray[];
  drawings: ScriptDrawings | null;
  // Left out of a tip on the same bar as the last report: it walks every bar, and the chart shows it once a bar.
  strategy?: StrategyReport | null;
  intrabars: string[];
  // Answers a tip; the chart sends the next one only after this, so a slow script never builds a queue.
  tip: boolean;
}

const unpack = (a: ArrayLike<number>, i = 0): Candle => ({
  time: a[i],
  open: a[i + 1],
  high: a[i + 2],
  low: a[i + 3],
  close: a[i + 4],
  volume: a[i + 5],
});

// Only the shapes cross to the chart: the objects around them belong to the script's runtime.
function plainDrawings(d: ScriptDrawings | null): ScriptDrawings | null {
  if (!d) {
    return null;
  }
  const shapes = <T,>(list: readonly { shape: T }[]) => list.map(({ shape }) => ({ shape }));
  return { lines: shapes(d.lines), labels: shapes(d.labels), boxes: shapes(d.boxes), tables: shapes(d.tables) };
}

interface Hosted {
  runner: StudyRunner;
  markers: number;
  intrabars: Map<string, Candle[]>;
  reportedAt: number;
}

// Runs scripts for the chart, one StudyRunner each, in whatever thread it lives in.
export class ScriptHost {
  private readonly studies = new Map<number, Hosted>();
  // Recent sources, so a chart setting the same script up again for another symbol or interval doesn't parse it again.
  private readonly sources = new Map<string, ReturnType<typeof compile>>();

  private compiled(source: string) {
    let compiled = this.sources.get(source);
    if (compiled) {
      this.sources.delete(source);
    } else {
      compiled = compile(source);
      if (this.sources.size >= 32) {
        this.sources.delete(this.sources.keys().next().value!);
      }
    }
    this.sources.set(source, compiled);
    return compiled;
  }

  handle(msg: HostRequest): StudyOutput | null {
    if (msg.type === 'create') {
      const compiled = this.compiled(msg.source);
      if (!compiled.ok) {
        return null;
      }
      const def = compiled.script.def(msg.id);
      const intrabars = new Map<string, Candle[]>();
      const ctx = {
        intervalMs: msg.intervalMs,
        sessionOf: msg.zone === 'new-york' ? newYorkDay : utcDay,
        zone: msg.zone,
        regularHours: msg.regularHours,
        intrabars: (tf: string) => intrabars.get(tf) ?? null,
      };
      this.studies.set(msg.key, { runner: new StudyRunner(def, msg.params, ctx, msg.texts), markers: 0, intrabars, reportedAt: -1 });
      return null;
    }
    if (msg.type === 'dispose') {
      this.studies.delete(msg.key);
      return null;
    }
    const hosted = this.studies.get(msg.key);
    if (!hosted) {
      return null;
    }
    const { runner } = hosted;
    if (msg.type === 'intrabars') {
      const bars: Candle[] = [];
      for (let i = 0; i < msg.bars.length; i += 6) {
        bars.push(unpack(msg.bars, i));
      }
      hosted.intrabars.set(msg.timeframe, bars);
      return null;
    }
    if (msg.type === 'intrabar') {
      const list = hosted.intrabars.get(msg.timeframe);
      if (list) {
        mergeIntrabar(list, unpack(msg.bar));
      }
      return null;
    }
    if (msg.type === 'begin') {
      const bars: Candle[] = [];
      for (let i = 0; i < msg.bars.length; i += 6) {
        bars.push(unpack(msg.bars, i));
      }
      runner.reset(bars);
      hosted.markers = 0;
      return this.output(msg.key, hosted, 0, true, false);
    }
    const length = runner.series[0]?.values.length ?? 0;
    if (msg.type === 'commit') {
      runner.commit(unpack(msg.bar));
      return this.output(msg.key, hosted, Math.max(0, length - 1), false, false);
    }
    runner.tip(unpack(msg.bar));
    return this.output(msg.key, hosted, Math.max(0, length - 1), false, true);
  }

  private output(key: number, hosted: Hosted, from: number, full: boolean, tip: boolean): StudyOutput {
    const { runner } = hosted;
    const length = runner.series[0]?.values.length ?? 0;
    const start = Math.min(from, length);
    const markers = runner.markers.slice(full ? 0 : hosted.markers);
    hosted.markers = runner.markers.length;
    const report = !tip || hosted.reportedAt !== length;
    if (report) {
      hosted.reportedAt = length;
    }
    return {
      key,
      full,
      from: start,
      length,
      values: runner.series.map((s) => s.values.slice(start)),
      colors: runner.series.map((s) => s.colors?.slice(start)),
      markers,
      tipMarkers: runner.tipMarkers,
      rays: runner.rays,
      drawings: plainDrawings(runner.drawings),
      ...(report && { strategy: runner.strategy }),
      intrabars: runner.intrabars,
      tip,
    };
  }
}
