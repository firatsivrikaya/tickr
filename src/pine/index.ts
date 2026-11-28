import type { Candle } from '../data/types.ts';
import type { ComputeContext, IndicatorDef, Input, Params, ScriptDrawings, Study, StudyBar, Texts } from '../indicators/registry.ts';
import { build, type Given, type InputSpec, type Program, type ShapeSpec } from './compile.ts';
import { PineSyntaxError } from './lexer.ts';
import { detectLicence } from './licence.ts';
import { link, splitBundle } from './link.ts';
import { parse } from './parser.ts';
import { Frame, PineRuntimeError, Runtime, SOURCE_NAMES } from './runtime.ts';
import { bucketEnd, bucketOf, parseTimeframe, type Timeframe } from './timeframes.ts';
import { NA, PALETTE, parseColor, rgba } from './values.ts';
import { Broker, type StrategyConfig } from './broker.ts';
import { symbolSeries } from '../indicators/intrabars.ts';
import { timeframePeriod } from './lib.ts';

export interface PineError {
  line: number;
  column: number;
  message: string;
}

// How `def()` keeps each input in tickr's numeric params: int and float as is, bool as 0 or 1, source and any input
// with options as an index (sources in SOURCE_NAMES order), a colour as the number 0xRRGGBBAA, or -1 for none. A
// string input without options lives in the instance's texts instead.
export interface ScriptInput {
  key: string;
  label: string;
  type: 'int' | 'float' | 'bool' | 'source' | 'string' | 'color';
  default: number | boolean | string;
  min?: number;
  max?: number;
  step?: number;
  options?: (string | number)[];
  group?: string;
  inline?: string;
  tooltip?: string;
}

export interface CompiledScript {
  title: string;
  library: boolean;
  shortTitle?: string;
  overlay: boolean;
  version: number;
  inputs: ScriptInput[];
  licence: string | null;
  warnings: PineError[];
  def(id: string): IndicatorDef;
}

export interface PineStudy extends Study {
  // Set once the script fails at run time; the study then yields na for every later bar.
  error: PineError | null;
}

const STATIC_CTX: ComputeContext = { intervalMs: 3_600_000, sessionOf: (t) => Math.floor(t / 86_400_000) };

export function compile(source: string): { ok: true; script: CompiledScript } | { ok: false; errors: PineError[] } {
  let program: Program;
  let script: ReturnType<typeof parse>;
  let runtime: Runtime;
  try {
    const { main, libraries } = splitBundle(source);
    script = link(parse(main), libraries, parse);
    runtime = new Runtime(STATIC_CTX);
    program = build(script, runtime);
  } catch (e) {
    if (e instanceof PineSyntaxError) {
      return { ok: false, errors: [{ line: e.line, column: e.column, message: e.message }] };
    }
    return { ok: false, errors: [{ line: 1, column: 1, message: `Internal error: ${e instanceof Error ? e.message : String(e)}` }] };
  }
  if (program.errors.length) {
    return { ok: false, errors: program.errors };
  }
  const parsed = script;
  return {
    ok: true,
    script: {
      title: program.title,
      library: program.library,
      shortTitle: program.shortTitle,
      overlay: program.overlay,
      version: program.version,
      inputs: program.inputs.map((i) => ({ ...i })),
      licence: detectLicence(parsed.comments),
      warnings: program.warnings,
      def: (id) => indicatorDef(id, parsed, program, runtime),
    },
  };
}

const LEGEND_VALUES = 4;

const NO_COLOR = -1;

function colorNumber(c: unknown) {
  const p = parseColor(c);
  return p ? p[0] * 0x1000000 + (p[1] << 16) + (p[2] << 8) + p[3] : NO_COLOR;
}

const numberColor = (n: number) => (n < 0 ? NA : rgba(Math.floor(n / 0x1000000) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255));

function numericInput(i: InputSpec): Input {
  const input: Input = { ...inputFor(i), legacyKey: i.legacyKey };
  if (i.group) {
    input.group = i.group;
  }
  if (i.inline) {
    input.inline = i.inline;
  }
  if (i.tooltip) {
    input.tooltip = i.tooltip;
  }
  return input;
}

function inputFor(i: InputSpec): Input {
  if (i.options) {
    const at = i.options.indexOf(i.default as string | number);
    const options = i.labels ?? i.options.map(String);
    return { key: i.key, label: i.label, value: Math.max(0, at), min: 0, max: options.length - 1, step: 1, options };
  }
  if (i.type === 'bool') {
    return { key: i.key, label: i.label, value: i.default ? 1 : 0, min: 0, max: 1, step: 1, toggle: true };
  }
  if (i.type === 'string') {
    return { key: i.key, label: i.label, value: 0, text: String(i.default) };
  }
  if (i.type === 'color') {
    return { key: i.key, label: i.label, value: colorNumber(i.default), color: true };
  }
  if (i.type === 'source') {
    const value = Math.max(0, SOURCE_NAMES.indexOf(i.default as never));
    return { key: i.key, label: i.label, value, min: 0, max: SOURCE_NAMES.length - 1, step: 1, options: [...SOURCE_NAMES] };
  }
  const input: Input = { key: i.key, label: i.label, value: i.default as number };
  if (i.min !== undefined) {
    input.min = i.min;
  }
  if (i.max !== undefined) {
    input.max = i.max;
  }
  input.step = i.step ?? (i.type === 'int' ? 1 : undefined);
  if (input.step === undefined) {
    delete input.step;
  }
  return input;
}

function inputValue(i: InputSpec, p: Params, texts?: Texts): unknown {
  if (i.type === 'string' && !i.options) {
    return texts?.[i.key] ?? texts?.[i.legacyKey] ?? i.default;
  }
  const raw = p[i.key] ?? p[i.legacyKey];
  if (raw === undefined || Number.isNaN(raw)) {
    return i.default;
  }
  const pick = <T>(list: readonly T[]) => list[Math.min(list.length - 1, Math.max(0, Math.round(raw)))];
  if (i.options) {
    return pick(i.options);
  }
  if (i.type === 'bool') {
    return raw !== 0;
  }
  if (i.type === 'source') {
    return pick(SOURCE_NAMES);
  }
  if (i.type === 'color') {
    return numberColor(Math.round(raw));
  }
  return i.type === 'int' ? Math.round(raw) : raw;
}

interface Built {
  program: Program;
  runtime: Runtime;
}

// A colour input is a constant of the build it is given to, so plots and fills keep fixed styles. Settings that
// change one get a build of their own to read those styles from; the last is kept, as a chart asks again and again.
function builder(script: ReturnType<typeof parse>, base: Built) {
  const colors = base.program.inputs.filter((i) => i.type === 'color' && !i.options);
  const defaults = colors.map((i) => colorNumber(i.default));
  let last: { key: string; built: Built } | null = null;
  return (p: Params): Built => {
    if (colors.every((i, k) => (p[i.key] ?? defaults[k]) === defaults[k])) {
      return base;
    }
    const key = colors.map((i) => p[i.key]).join();
    if (last?.key !== key) {
      const runtime = new Runtime(STATIC_CTX);
      try {
        last = { key, built: { runtime, program: build(script, runtime, { inputs: base.program.inputs.map((i) => inputValue(i, p)) }) } };
      } catch {
        last = { key, built: base };
      }
    }
    return last.built;
  };
}

// A plot offset like `offset = -rightBars` is fixed once the inputs are. It is worked out by running the script once,
// on the build's own runtime, with those inputs and a bar of na; an offset it can't work out counts as none.
function seriesAt({ program, runtime }: Built, p: Params) {
  if (program.offsets.size === 0) {
    return program.series;
  }
  runtime.setup(
    program.inputs.map((i) => inputValue(i, p)),
    program.series.length,
    program.history,
  );
  const frame = new Frame(program.layout);
  try {
    runtime.begin({ time: 0, open: NaN, high: NaN, low: NaN, close: NaN, volume: NaN }, false);
    frame.enter(runtime);
    program.run(frame);
    runtime.end();
  } catch {}
  return program.series.map((s, k) => {
    const offset = program.offsets.get(k);
    if (!offset) {
      return s;
    }
    let v = NaN;
    try {
      v = Math.trunc(Number(offset(frame)));
    } catch {}
    return Number.isFinite(v) && v !== 0 ? { ...s, offset: v } : s;
  });
}

// A script's own input keys never start with an underscore.
const FILL_ON_CLOSE = '_fill_on_close';

const shapeInput = (s: ShapeSpec): Input => ({ key: s.key, label: s.label, value: 1, min: 0, max: 1, step: 1, toggle: true, style: true });

function strategyInputs(program: Program): Input[] {
  if (!program.strategy) {
    return [];
  }
  const value = program.strategy.processOnClose ? 1 : 0;
  return [{ key: FILL_ON_CLOSE, label: 'Fill orders on bar close', value, min: 0, max: 1, step: 1, toggle: true }];
}

function indicatorDef(id: string, script: ReturnType<typeof parse>, program: Program, runtime: Runtime): IndicatorDef {
  const short = program.shortTitle ?? program.title;
  const built = builder(script, { program, runtime });
  const fixed = program.offsets.size === 0 && !program.inputs.some((i) => i.type === 'color' && !i.options);
  const def: IndicatorDef = {
    id,
    name: program.title,
    group: 'Scripts',
    overlay: program.overlay,
    inputs: [...program.inputs.map(numericInput), ...strategyInputs(program), ...program.shapes.map(shapeInput)],
    label: (p) => {
      // A legend row stays readable however many inputs a script has.
      const values = program.inputs.filter((i) => i.type === 'int' || i.type === 'float').map((i) => inputValue(i, p));
      return [short, ...values.slice(0, LEGEND_VALUES), ...(values.length > LEGEND_VALUES ? ['…'] : [])].join(' ');
    },
    series: fixed ? program.series.map((s) => ({ ...s })) : (p) => seriesAt(built(p), p),
    create: (p, ctx, texts) => createStudy(script, program, p, ctx, texts),
  };
  if (program.levels.length) {
    def.levels = program.levels.slice();
  }
  if (program.fills.length) {
    def.fills = fixed ? program.fills.map((f) => ({ ...f })) : (p) => built(p).program.fills;
  }
  if (program.alerts.length) {
    def.alerts = program.alerts.map((a) => ({ ...a }));
  }
  if (program.barColors !== null) {
    def.barColors = program.barColors;
  }
  if (program.intrabars.size) {
    def.intrabars = [...program.intrabars];
  }
  if (program.backgrounds.length) {
    def.backgrounds = program.backgrounds.slice();
  }
  return def;
}

const asError = (e: unknown): PineError =>
  e instanceof PineRuntimeError
    ? { line: e.line, column: e.column, message: e.message }
    : { line: 1, column: 1, message: e instanceof Error ? e.message : String(e) };

// One run of the compiled script over a series of bars. A strategy trades only on the chart's own run, which may
// override some of the script's strategy() settings.
function instance(
  script: ReturnType<typeof parse>,
  given: Given,
  ctx: ComputeContext,
  trades?: Partial<StrategyConfig>,
) {
  const rt = new Runtime(ctx);
  const program = build(script, rt, given);
  rt.setup(given.inputs, program.series.length, program.history);
  rt.secured = new Array<unknown>(program.securities).fill(NA);
  if (trades && program.strategy) {
    rt.broker = new Broker({ ...program.strategy, ...trades });
  }
  const root = new Frame(program.layout);
  const broker = rt.broker;
  const markFills = (from: number) => {
    for (let k = from; k < broker!.fills.length; k++) {
      const f = broker!.fills[k];
      const buy = f.direction === 1;
      rt.mark({ price: f.price, position: buy ? 'below' : 'above', color: buy ? PALETTE.blue : PALETTE.fuchsia, text: f.text });
    }
  };
  return {
    rt,
    program,
    run(c: Candle, commit: boolean) {
      rt.begin(c, commit);
      if (broker && commit) {
        broker.openBar(c, rt.barIndex, rt.mintick, ctx.sessionOf(c.time));
        markFills(0);
      }
      root.enter(rt);
      program.run(root);
      if (broker && commit) {
        const before = broker.fills.length;
        broker.closeBar(c);
        markFills(before);
      }
      rt.end();
    },
  };
}

// A run on a higher timeframe, fed bars it builds from the chart's. As on TradingView's history, a value shows once
// its bar has closed (on the chart bar that closes it, where that is known), so nothing repaints; with lookahead the
// developing bar's value shows, which is what `expression[1]` with lookahead relies on.
function higherTimeframe(script: ReturnType<typeof parse>, given: Given, ctx: ComputeContext, frame: Timeframe) {
  const run = instance(script, given, { ...ctx, intervalMs: frame.ms });
  let bucket = NaN;
  let forming: Candle | null = null;
  let confirmed: unknown[] = run.rt.secured.slice();
  let closing = false;
  let next: Candle | null = null;
  let seen = -1;
  // The chart bar a bar with no known end was confirmed on, which is the one gaps give it to.
  let confirmedOn = NaN;
  return (call: number, lookahead: boolean, gaps: boolean, step: number, bar: Candle, commit: boolean) => {
    if (seen !== step) {
      seen = step;
      const b = bucketOf(frame, bar.time, ctx);
      // The previous bar is complete once a chart bar of the next one arrives, even as a preview: none of its own
      // chart bars can change any more.
      if (forming && b !== bucket) {
        run.run(forming, true);
        confirmed = run.rt.secured.slice();
        forming = null;
        if (bucketEnd(frame, bucket) === null) {
          confirmedOn = bar.time;
        }
      }
      const start = frame.unit === 'S' || frame.unit === 'm' ? b * frame.ms : bar.time;
      next = forming
        ? {
            time: forming.time,
            open: forming.open,
            high: Math.max(forming.high, bar.high),
            low: Math.min(forming.low, bar.low),
            close: bar.close,
            volume: forming.volume + bar.volume,
          }
        : { ...bar, time: start };
      if (commit) {
        forming = next;
        bucket = b;
      }
      const end = bucketEnd(frame, b);
      closing = end !== null && bar.time + ctx.intervalMs >= end;
    }
    if (!lookahead && !closing) {
      return gaps && confirmedOn !== bar.time ? NA : confirmed[call];
    }
    // The developing bar is only read with lookahead or on its closing chart bar, so it is run on demand, once a step.
    if (next) {
      run.run(next, false);
      next = null;
    }
    return run.rt.secured[call];
  };
}

// A run on a shorter timeframe, over the bars the chart fetched for it. Each chart bar reads the values its own
// intrabars gave, in order; closed intrabars run once, and a forming last one is previewed like the chart's tip.
function lowerTimeframe(
  script: ReturnType<typeof parse>,
  given: Given,
  ctx: ComputeContext,
  key: string,
  symbol: string,
  frame: Timeframe,
) {
  const run = instance(script, given, { ...ctx, intervalMs: frame.ms });
  run.rt.intrabarRun = true;
  run.rt.symbol = symbol;
  const chart = parseTimeframe(timeframePeriod(ctx.intervalMs))!;
  let done = 0;
  let bucket = NaN;
  let closed: unknown[][] = [];
  let shown: unknown[][] = [];
  let seen = -1;
  const take = (into: unknown[][]) => {
    // A tuple's array is reused by the next run, so each intrabar keeps a copy.
    run.rt.secured.forEach((v, call) => (into[call] ??= []).push(Array.isArray(v) ? v.slice() : v));
  };
  return (call: number, step: number, bar: Candle, commit: boolean) => {
    if (seen !== step) {
      seen = step;
      const list = ctx.intrabars?.(key) ?? [];
      const b = bucketOf(chart, bar.time, ctx);
      if (b !== bucket) {
        bucket = b;
        closed = [];
      }
      while (done < list.length && bucketOf(chart, list[done].time, ctx) < b) {
        done++;
      }
      while (done < list.length && bucketOf(chart, list[done].time, ctx) === b && (commit || done < list.length - 1)) {
        run.run(list[done], true);
        take(closed);
        done++;
      }
      shown = closed.map((values) => values.slice());
      if (done < list.length && bucketOf(chart, list[done].time, ctx) === b) {
        run.run(list[done], false);
        take(shown);
      }
    }
    return shown[call] ?? [];
  };
}

const DAY = 86_400_000;

// When a bar of this timeframe closes. Daily and longer bars count in UTC days, so a stock's day (stamped at New York
// midnight) lines up with a coin's (stamped at UTC midnight).
function barEnd(frame: Timeframe, time: number) {
  if (frame.unit === 'M') {
    const d = new Date(time);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + frame.count, 1);
  }
  return frame.ms >= DAY ? Math.floor(time / DAY) * DAY + frame.ms : time + frame.ms;
}

// A run over another symbol's bars, which the chart fetched for it. As with a higher timeframe, a chart bar reads the
// value of the other symbol's latest bar to have closed by its own close, so history doesn't repaint; with lookahead
// it reads the bar its start falls in, and with gaps only the chart bar that bar closes on gets a value.
function otherSymbol(
  script: ReturnType<typeof parse>,
  given: Given,
  ctx: ComputeContext,
  symbol: string,
  key: string,
  frame: Timeframe,
) {
  const run = instance(script, given, { ...ctx, intervalMs: frame.ms });
  run.rt.symbol = symbol;
  const chart = parseTimeframe(timeframePeriod(ctx.intervalMs))!;
  let done = 0;
  let confirmed: unknown[] = run.rt.secured.slice();
  let fresh = false;
  let open: Candle | null = null;
  let closing = false;
  let previewed: unknown[] | null = null;
  let seen = -1;
  return (call: number, lookahead: boolean, gaps: boolean, step: number, bar: Candle, commit: boolean) => {
    if (seen !== step) {
      seen = step;
      const list = ctx.intrabars?.(key) ?? [];
      const closes = barEnd(chart, bar.time);
      fresh = false;
      while (done < list.length) {
        const end = barEnd(frame, list[done].time);
        if (!(end <= bar.time || (commit && end <= closes))) {
          break;
        }
        run.run(list[done], true);
        done++;
        fresh = true;
      }
      if (fresh) {
        confirmed = run.rt.secured.slice();
      }
      open = done < list.length && list[done].time <= bar.time ? list[done] : null;
      closing = !!open && barEnd(frame, open.time) <= closes;
      previewed = null;
    }
    // The bar still open is only read with lookahead or on the chart bar it closes on, so it runs on demand, once a step.
    if (open && (lookahead || closing)) {
      if (!previewed) {
        run.run(open, false);
        previewed = run.rt.secured.slice();
      }
      return previewed[call];
    }
    return gaps && !fresh ? NA : confirmed[call];
  };
}

function createStudy(
  script: ReturnType<typeof parse>,
  meta: Program,
  p: Params,
  ctx: ComputeContext,
  texts?: Texts,
): PineStudy {
  const given: Given = {
    inputs: meta.inputs.map((i) => inputValue(i, p, texts)),
    hidden: new Set(meta.shapes.filter((s) => p[s.key] === 0).map((s) => s.key)),
  };
  const onClose = p[FILL_ON_CLOSE];
  const main = instance(script, given, ctx, onClose === undefined ? {} : { processOnClose: onClose === 1 });
  const { rt, program } = main;
  const higher = new Map<string, ReturnType<typeof higherTimeframe> | null>();
  let step = 0;
  rt.higherTimeframe = (call, tf, lookahead, gaps) => {
    let read = higher.get(tf);
    if (read === undefined) {
      const frame = parseTimeframe(tf);
      read = frame && frame.ms > ctx.intervalMs ? higherTimeframe(script, given, ctx, frame) : null;
      higher.set(tf, read);
    }
    return read ? read(call, lookahead, gaps, step, rt.bar, rt.commit) : NA;
  };
  const lower = new Map<string, ReturnType<typeof lowerTimeframe> | null>();
  rt.lowerTimeframe = (call, tf, symbol) => {
    const key = symbol ? symbolSeries(symbol, tf) : tf;
    let read = lower.get(key);
    if (read === undefined) {
      const frame = parseTimeframe(tf);
      read = frame && frame.ms < ctx.intervalMs ? lowerTimeframe(script, given, ctx, key, symbol, frame) : null;
      lower.set(key, read);
    }
    return read ? read(call, step, rt.bar, rt.commit).slice() : [];
  };
  const chartFrame = parseTimeframe(timeframePeriod(ctx.intervalMs));
  const others = new Map<string, ReturnType<typeof otherSymbol> | null>();
  rt.otherSymbol = (call, symbol, tf, lookahead, gaps) => {
    const key = symbolSeries(symbol, tf);
    let read = others.get(key);
    if (read === undefined) {
      const frame = tf === '' ? chartFrame : parseTimeframe(tf);
      read = frame ? otherSymbol(script, given, ctx, symbol, key, frame) : null;
      others.set(key, read);
    }
    return read ? read(call, lookahead, gaps, step, rt.bar, rt.commit) : NA;
  };
  const bar: StudyBar = { values: rt.values };
  const study: PineStudy = {
    error: null,
    drawings: () =>
      ({
        lines: rt.drawings.line.items,
        labels: rt.drawings.label.items,
        boxes: rt.drawings.box.items,
        tables: rt.drawings.table.items,
      }) as ScriptDrawings,
    ...(rt.broker && { strategy: () => rt.broker!.report() }),
    // The shorter timeframes and other symbols the script has asked for, which the chart fetches and hands back
    // through ctx.intrabars.
    intrabars: () => [...lower.keys(), ...others.keys()].filter((key) => (lower.get(key) ?? others.get(key)) !== null),
    step(c: Candle, commit: boolean) {
      if (study.error) {
        rt.values.fill(NaN);
        bar.markers = undefined;
        return bar;
      }
      step++;
      try {
        main.run(c, commit);
      } catch (e) {
        study.error = asError(e);
        rt.values.fill(NaN);
      }
      bar.colors = program.dynamicColors ? rt.colors : undefined;
      bar.markers = rt.markers.length ? rt.markers : undefined;
      return bar;
    },
  };
  return study;
}

export { bundleLibraries, libraryName } from './link.ts';
