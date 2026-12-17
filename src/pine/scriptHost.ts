import type { Candle, ExchangeZone } from '../data/types';
import { newYorkDay, utcDay } from '../data/sessions';
import { unpack, unpackAll } from './bars';
import type { Marker, Ray, ScriptDrawings, StrategyReport } from '../indicators/registry';
import { mergeIntrabar } from '../indicators/intrabars';
import { StudyRunner, Upstream } from '../indicators/runner';
import { compile } from './index';

export type HostRequest =
  | {
      type: 'create';
      key: number;
      source: string;
      id: string;
      params: Record<string, number>;
      texts?: Record<string, string>;
      intervalMs: number;
      symbol: string;
      zone: ExchangeZone;
      regularHours: boolean;
      // Which source inputs read another indicator's line.
      fed?: boolean[];
    }
  | { type: 'begin'; key: number; bars: Float64Array; lines?: (Float64Array | undefined)[] }
  | { type: 'commit'; key: number; bar: number[]; lines?: (number | undefined)[] }
  | { type: 'tip'; key: number; bar: number[]; lines?: (number | undefined)[] }
  | { type: 'intrabars'; key: number; timeframe: string; bars: Float64Array }
  | { type: 'intrabar'; key: number; timeframe: string; bar: number[] }
  | { type: 'dispose'; key: number };

export interface StudyOutput {
  key: number;
  full: boolean;
  from: number;
  length: number;
  values: number[][];
  colors: ((string | undefined)[] | undefined)[];
  markers: Marker[];
  tipMarkers: Marker[];
  rays: Ray[];
  // Left out when no shape changed since the last report: drawings usually change once a bar, and the chart would
  // otherwise copy them all on every tick.
  drawings?: ScriptDrawings | null;
  // Left out of a tip on the same bar as the last report: it walks every bar, and the chart shows it once a bar.
  strategy?: StrategyReport | null;
  // Set when strategy holds only the trades and equity added since these counts: both lists only ever grow.
  strategyFrom?: Counts;
  intrabars: string[];
  // Answers a tip; the chart sends the next one only after this, so a slow script never builds a queue.
  tip: boolean;
}

// Only the shapes cross to the chart: the objects around them belong to the script's runtime.
function plainDrawings(d: ScriptDrawings | null): ScriptDrawings | null {
  if (!d) {
    return null;
  }
  const shapes = <T,>(list: readonly { shape: T }[]) => list.map(({ shape }) => ({ shape }));
  return { lines: shapes(d.lines), labels: shapes(d.labels), boxes: shapes(d.boxes), tables: shapes(d.tables) };
}

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => Object.hasOwn(y, k) && same(x[k], y[k]));
}

interface Counts {
  trades: number;
  equity: number;
}

interface Hosted {
  runner: StudyRunner;
  sent: ScriptDrawings | null | undefined;
  // Each drawing sent, to the copy of its shape the chart has, while the lists hold the same drawings.
  shapes: WeakMap<object, unknown>;
  lists: number;
  reported: Counts | null;
  markers: number;
  intrabars: Map<string, Candle[]>;
  reportedAt: number;
  fed: ({ values: number[] } | undefined)[];
}

export class ScriptHost {
  private readonly studies = new Map<number, Hosted>();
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
        symbol: msg.symbol,
        sessionOf: msg.zone === 'new-york' ? newYorkDay : utcDay,
        zone: msg.zone,
        regularHours: msg.regularHours,
        intrabars: (tf: string) => intrabars.get(tf) ?? null,
      };
      const fed = (msg.fed ?? []).map((on) => (on ? { label: '', color: '', values: [] as number[] } : undefined));
      const upstream = msg.fed ? new Upstream(fed.map((s) => s && { from: { series: [s], settled: Infinity, version: 0 }, line: 0 })) : null;
      const runner = new StudyRunner(def, msg.params, ctx, msg.texts, upstream);
      this.studies.set(msg.key, { runner, sent: undefined, shapes: new WeakMap(), lists: NaN, reported: null, markers: 0, intrabars, reportedAt: -1, fed });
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
      hosted.intrabars.set(msg.timeframe, unpackAll(msg.bars));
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
      hosted.fed.forEach((s, k) => s && (s.values = Array.from(msg.lines?.[k] ?? [])));
      runner.reset(unpackAll(msg.bars));
      hosted.markers = 0;
      return this.output(msg.key, hosted, 0, true, false);
    }
    const length = runner.series[0]?.values.length ?? 0;
    hosted.fed.forEach((s, k) => s && (s.values[runner.settled] = msg.lines?.[k] ?? NaN));
    if (msg.type === 'commit') {
      runner.commit(unpack(msg.bar));
      return this.output(msg.key, hosted, Math.max(0, length - 1), false, false);
    }
    runner.tip(unpack(msg.bar));
    return this.output(msg.key, hosted, Math.max(0, length - 1), false, true);
  }

  // Comparing every drawing on every tick costs as much as sending them, so while the lists hold the same drawings only
  // the touched ones are compared.
  private redrawn(hosted: Hosted, full: boolean) {
    const { runner } = hosted;
    const changes = runner.drawn;
    const touched = changes ? [...changes.touched] : [];
    changes?.touched.clear();
    const listsKept = !full && changes !== null && changes.lists === hosted.lists;
    hosted.lists = changes?.lists ?? NaN;
    if (listsKept && touched.every((d) => !hosted.shapes.has(d) || same((d as { shape: unknown }).shape, hosted.shapes.get(d)))) {
      return false;
    }
    const live = runner.drawings;
    const drawings = plainDrawings(live);
    const redrawn = full || !same(drawings, hosted.sent);
    if (redrawn) {
      hosted.sent = structuredClone(drawings);
    }
    hosted.shapes = new WeakMap();
    const sent = hosted.sent;
    if (live && sent) {
      const pairs = [
        [live.lines, sent.lines],
        [live.labels, sent.labels],
        [live.boxes, sent.boxes],
        [live.tables, sent.tables],
      ] as const;
      for (const [now, copies] of pairs) {
        now.forEach((d, i) => hosted.shapes.set(d, copies[i].shape));
      }
    }
    return redrawn;
  }

  private strategy(hosted: Hosted, full: boolean): Pick<StudyOutput, 'strategy' | 'strategyFrom'> {
    const s = hosted.runner.strategy;
    const reported = hosted.reported;
    hosted.reported = s && { trades: s.trades.length, equity: s.equity.length };
    if (!s || full || !reported) {
      return { strategy: s };
    }
    return { strategy: { ...s, trades: s.trades.slice(reported.trades), equity: s.equity.slice(reported.equity) }, strategyFrom: reported };
  }

  private output(key: number, hosted: Hosted, from: number, full: boolean, tip: boolean): StudyOutput {
    const { runner } = hosted;
    const length = runner.series[0]?.values.length ?? 0;
    const start = Math.min(from, length);
    const markers = runner.markers.slice(full ? 0 : hosted.markers);
    hosted.markers = runner.markers.length;
    const report = !tip || hosted.reportedAt !== length;
    let strategy: Pick<StudyOutput, 'strategy' | 'strategyFrom'> = {};
    if (report) {
      hosted.reportedAt = length;
      strategy = this.strategy(hosted, full);
    }
    const redrawn = this.redrawn(hosted, full);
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
      ...(redrawn && { drawings: hosted.sent }),
      ...strategy,
      intrabars: runner.intrabars,
      tip,
    };
  }
}
