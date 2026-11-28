import type { Fill, SeriesStyle } from '../indicators/registry.ts';
import type { Block, Expr, Pos, Script, Stmt } from './ast.ts';
import type { Builtin, BuiltinValue } from './builtins.ts';
import { PineSyntaxError } from './lexer.ts';
import { FUNCTIONS, STYLE_NAMESPACES, VALUES, timeframePeriod } from './lib.ts';
import { DEFAULT_STRATEGY, type StrategyConfig } from './broker.ts';
import { Drawing, PineTable } from './drawings.ts';
import { parseTimeframe, sameTimeframe, type Timeframe } from './timeframes.ts';
import { Frame, MAX_WORK, PineArray, PineMap, PineMatrix, PineObject, PineRuntimeError, SOURCE_NAMES, TOO_MUCH_WORK, newLayout, type Layout, type Ring, type Runtime } from './runtime.ts';
import { NA, PALETTE, isNa, num, parseColor, toText, truthy, withTransparency } from './values.ts';
import { codegen, Gen, literal, type Emitter, type Fn } from './codegen.ts';

export type { Fn };

export interface Diagnostic {
  line: number;
  column: number;
  message: string;
}

export type InputType = 'int' | 'float' | 'bool' | 'source' | 'string' | 'color';

export interface InputSpec {
  // Named after the input's title, so saved settings follow an input when a script's update adds or reorders some.
  key: string;
  // The key settings were saved under before, by position.
  legacyKey: string;
  label: string;
  type: InputType;
  default: number | boolean | string;
  min?: number;
  max?: number;
  step?: number;
  options?: (string | number)[];
  // What the settings show for each option, where that differs from its value.
  labels?: string[];
  // The section the settings list it under, the row it shares with others of the same id, and its help text.
  group?: string;
  inline?: string;
  tooltip?: string;
}

// A plotshape(), plotchar() or plotarrow(), which the settings can hide.
export interface ShapeSpec {
  key: string;
  label: string;
}

// What a run is built with: each input's value (only colours are read, as constants) and the shapes hidden.
export interface Given {
  inputs: unknown[];
  hidden?: ReadonlySet<string>;
}

export interface AlertSpec {
  title: string;
  message: string;
  seriesIndex: number;
}

export interface Program {
  title: string;
  library: boolean;
  shortTitle?: string;
  overlay: boolean;
  version: number;
  inputs: InputSpec[];
  shapes: ShapeSpec[];
  series: SeriesStyle[];
  levels: number[];
  fills: Fill[];
  barColors: number | null;
  backgrounds: number[];
  securities: number;
  intrabars: Set<string>;
  strategy: StrategyConfig | null;
  // Plot offsets that depend on inputs, by series: fixed once the inputs are, so they are worked out per settings.
  offsets: Map<number, Fn>;
  alerts: AlertSpec[];
  errors: Diagnostic[];
  warnings: Diagnostic[];
  history: Map<string, number>;
  layout: Layout;
  dynamicColors: boolean;
  run: Fn;
}

const MAX_HISTORY = 5000;

// What TradingView draws a plot in when the script gives no colour.
const DEFAULT_COLOR = '#2962ff';

type Handle = { kind: 'plot'; index: number; source?: string } | { kind: 'hline'; price: number; index: number | null };

interface SlotBinding {
  kind: 'slot';
  slot: number;
  layout: Layout;
  value?: { v: unknown };
  intConst?: boolean;
  expr?: Expr;
  inputDefault?: unknown;
}

interface UserFunc {
  params: string[];
  defaults: (Fn | null)[];
  layout: Layout;
  body: Fn;
  // How many values it returns as a tuple, or 0.
  tuple: number;
}

type Binding = SlotBinding | { kind: 'handle'; handle: Handle };

class Scope {
  readonly names = new Map<string, Binding>();
  // Functions are named apart from variables, as in Pine: `ma = ma(src, 14)` calls one and declares the other, and a
  // method called close() leaves `close` the price.
  readonly funcs = new Map<string, UserFunc>();
  readonly parent: Scope | null;
  readonly layout: Layout;
  readonly inFunction: boolean;
  readonly depth: number;
  readonly loops: number;

  constructor(parent: Scope | null, layout: Layout, inFunction: boolean, depth: number, loops: number) {
    this.parent = parent;
    this.layout = layout;
    this.inFunction = inFunction;
    this.depth = depth;
    this.loops = loops;
  }

  child(loop = false) {
    return new Scope(this, this.layout, this.inFunction, this.depth + 1, this.loops + (loop ? 1 : 0));
  }

  lookup(name: string): Binding | undefined {
    for (let s: Scope | null = this; s; s = s.parent) {
      const b = s.names.get(name);
      if (b) {
        return b;
      }
    }
    return undefined;
  }

  lookupFunc(name: string): UserFunc | undefined {
    for (let s: Scope | null = this; s; s = s.parent) {
      const f = s.funcs.get(name);
      if (f) {
        return f;
      }
    }
    return undefined;
  }
}

const fail = (message: string, pos: Pos): never => {
  throw new PineSyntaxError(message, pos);
};

const runtimeError = (message: string, pos: Pos) => new PineRuntimeError(message, pos);

const locate = (err: unknown, pos: Pos) =>
  err instanceof PineRuntimeError && err.line === 0 ? new PineRuntimeError(err.message, pos) : err;

const dotted = (e: Expr): string | null => {
  if (e.kind === 'ident') {
    return e.name;
  }
  if (e.kind === 'member') {
    const head = dotted(e.object);
    return head === null ? null : `${head}.${e.name}`;
  }
  return null;
};

const add = (a: unknown, b: unknown) =>
  typeof a === 'number' && typeof b === 'number'
    ? a + b
    : typeof a === 'string' || typeof b === 'string'
      ? isNa(a) || isNa(b)
        ? NA
        : toText(a) + toText(b)
      : num(a) + num(b);

const eq = (a: unknown, b: unknown) =>
  typeof a === 'number' && typeof b === 'number' ? a === b : typeof a === 'string' || typeof b === 'string' ? a === b : num(a) === num(b);

const ARITH: Record<string, (a: unknown, b: unknown) => unknown> = {
  '+': add,
  '-': (a, b) => num(a) - num(b),
  '*': (a, b) => num(a) * num(b),
  '/': (a, b) => num(a) / num(b),
  '%': (a, b) => num(a) % num(b),
};

const loopEnd = (pos: string) =>
  `if (R.ctl === 1) { R.ctl = 0; break; }\nR.ctl = 0;\nif (++R.work > MAX_WORK) { throw runtimeError(TOO_MUCH_WORK, ${pos}); }`;

const emitBack = (g: Gen, backFn: Fn) => {
  const k = g.tmp();
  g.line(`let ${k} = Math.trunc(num(${g.value(backFn)}));\n${k} = ${k} >= 0 ? Math.min(${k}, ${MAX_HISTORY + 1}) : -1;`);
  return k;
};

const siteState = (g: Gen, site: number, create: () => object) => {
  const s = g.tmp();
  g.line(`let ${s} = S[${site}];\nif (${s} === undefined) { S[${site}] = ${s} = ${g.ref(create)}(); }`);
  return s;
};

const arith = (op: string, a: string, b: string) => (op === '+' ? `add(${a}, ${b})` : `num(${a}) ${op} num(${b})`);

const V4_ALIASES: Record<string, string> = { tostring: 'str.tostring' };

// Before v4 colours, plot styles, input types and chart properties were bare names.
const V3_NAMES: Record<string, string> = {
  ...Object.fromEntries(
    ['aqua', 'black', 'blue', 'fuchsia', 'gray', 'green', 'lime', 'maroon', 'navy', 'olive', 'orange', 'purple', 'red', 'silver', 'teal', 'white', 'yellow'].map(
      (c) => [c, `color.${c}`],
    ),
  ),
  ...Object.fromEntries(
    ['line', 'stepline', 'histogram', 'cross', 'area', 'columns', 'circles', 'linebr', 'areabr'].map((st) => [st, `plot.style_${st}`]),
  ),
  ...Object.fromEntries(['bool', 'integer', 'float', 'string', 'source', 'resolution', 'symbol', 'session'].map((t) => [t, `input.${t}`])),
  tickerid: 'syminfo.tickerid',
  ticker: 'syminfo.ticker',
  period: 'timeframe.period',
  interval: 'timeframe.multiplier',
  isintraday: 'timeframe.isintraday',
  isdaily: 'timeframe.isdaily',
  isweekly: 'timeframe.isweekly',
  ismonthly: 'timeframe.ismonthly',
};

const BARCOLOR_PARAMS = ['color', 'offset', 'editable', 'show_last', 'title', 'display'];
const V4_BGCOLOR_PARAMS = ['color', 'transp', 'offset', 'editable', 'show_last', 'title', 'display'];
const BGCOLOR_PARAMS = ['color', 'offset', 'editable', 'show_last', 'title', 'display', 'force_overlay'];

const METHOD_NAMESPACES = ['array', 'map', 'matrix', 'line', 'label', 'box', 'table', 'str'];
const POINT_FORMS: Record<string, string> = {
  'line.new': 'line.new_from_points',
  'label.new': 'label.new_from_point',
  'box.new': 'box.new_from_points',
};

const receiverKind = (v: unknown) =>
  v instanceof PineObject
    ? v.type
    : v instanceof PineArray
      ? 'array'
      : v instanceof PineMap
        ? 'map'
      : v instanceof PineMatrix
        ? 'matrix'
      : v instanceof Drawing
        ? v.kind
        : v instanceof PineTable
          ? 'table'
          : typeof v === 'string'
            ? 'str'
            : typeof v === 'boolean'
              ? 'bool'
              : '';

// Code for `receiverKind(v) === kind`, without working out the kind: the value classes are disjoint.
const KIND_TESTS: Record<string, (v: string) => string> = {
  array: (v) => `${v} instanceof PineArray`,
  map: (v) => `${v} instanceof PineMap`,
  matrix: (v) => `${v} instanceof PineMatrix`,
  table: (v) => `${v} instanceof PineTable`,
  str: (v) => `typeof ${v} === "string"`,
  bool: (v) => `typeof ${v} === "boolean"`,
};

const isKind = (g: Gen, v: string, kind: string) => {
  const k = literal(kind) ?? g.ref(kind);
  return KIND_TESTS[kind]?.(v) ?? (kind === '' ? `receiverKind(${v}) === ""` : `((${v} instanceof PineObject && ${v}.type === ${k}) || (${v} instanceof Drawing && ${v}.kind === ${k}))`);
};

const matrixRows = (rt: Runtime, m: PineMatrix) =>
  Array.from({ length: m.rows }, (_, r) => new PineArray(rt, m.data.slice(r * m.cols, (r + 1) * m.cols)));

const LOWER_SECURITY_PARAMS = ['symbol', 'timeframe', 'expression', 'ignore_invalid_symbol', 'currency', 'ignore_invalid_timeframe', 'calc_bars_count'];
const SECURITY_PARAMS = ['symbol', 'timeframe', 'expression', 'gaps', 'lookahead', 'ignore_invalid_symbol', 'currency', 'calc_bars_count'];
// The chart's own symbol is the empty string (syminfo.tickerid); heikinashi() of it marks its Heikin Ashi candles.
const HEIKIN_ASHI = 'heikinashi:';
// "show_asia" as "Show asia", "nyam" as "Nyam".
const variableLabel = (name: string) => {
  const words = name.replace(/_+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const HEIKIN_ASHI_PRICES = new Set(['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4']);

const FOLDABLE = /^(math\.(?!random|sum)|color\.|str\.|nz$|na$|int$|float$|bool$)/;

// Pure maths written as JavaScript's own, which V8 compiles to a few instructions, rather than called as built-ins.
const INLINE_MATH: Record<string, (...args: string[]) => string> = {
  ...Object.fromEntries(
    ['abs', 'acos', 'asin', 'atan', 'ceil', 'floor', 'cos', 'sin', 'tan', 'exp', 'log', 'log10', 'sqrt', 'sign'].map((f) => [
      `math.${f}`,
      (x: string) => `Math.${f}(${x})`,
    ]),
  ),
  'math.pow': (a, b) => `(${a} ** ${b})`,
  'math.max': (a, b) => `Math.max(${a}, ${b})`,
  'math.min': (a, b) => `Math.min(${a}, ${b})`,
};

function fits(b: Builtin, e: CallExpr) {
  if (!b.variadic && e.args.length > b.params.length) {
    return false;
  }
  const given = new Set(e.args.map((_, k) => k));
  for (const n of e.named) {
    const k = b.params.indexOf(n.name);
    if (k >= 0) {
      given.add(k);
    }
  }
  const firstDefault = b.defaults ? b.defaults.findIndex((d) => d !== undefined) : -1;
  return given.size >= (b.required ?? (firstDefault >= 0 ? firstDefault : b.params.length));
}

const DRAWINGS = new Set(['line', 'label', 'box', 'table', 'polyline', 'linefill', 'chart']);

const HIDDEN_DISPLAYS = new Set(['display.none', 'display.data_window', 'display.status_line', 'display.price_scale']);

const PLOT_STYLES: Record<string, Pick<SeriesStyle, 'style' | 'stepped'>> = {
  'plot.style_line': {},
  'plot.style_linebr': {},
  'plot.style_area': { style: 'area' },
  'plot.style_areabr': { style: 'area' },
  'plot.style_stepline': { stepped: true },
  'plot.style_steplinebr': { stepped: true },
  'plot.style_stepline_diamond': { stepped: true },
  'plot.style_histogram': { style: 'histogram' },
  'plot.style_columns': { style: 'histogram' },
  'plot.style_circles': { style: 'dots' },
  'plot.style_cross': { style: 'dots' },
};

const UP_SHAPES = new Set(['shape.triangleup', 'shape.arrowup', 'shape.labelup']);

const INPUT_TYPES: Record<string, InputType> = {
  'input.int': 'int',
  'input.float': 'float',
  'input.price': 'float',
  'input.time': 'int',
  'input.bool': 'bool',
  'input.source': 'source',
  'input.string': 'string',
  'input.text_area': 'string',
  'input.timeframe': 'string',
  'input.session': 'string',
  'input.symbol': 'string',
  'input.color': 'color',
};

const V4_INPUT_TYPES: Record<string, InputType> = {
  'input.integer': 'int',
  'input.float': 'float',
  'input.bool': 'bool',
  'input.source': 'source',
  'input.string': 'string',
  'input.resolution': 'string',
  'input.session': 'string',
  'input.symbol': 'string',
  'input.color': 'color',
  'input.time': 'int',
  'input.price': 'float',
};

const INPUT_PARAMS: Record<InputType, string[]> = {
  int: ['defval', 'title', 'minval', 'maxval', 'step', 'tooltip', 'inline', 'group', 'confirm', 'display', 'active', 'options'],
  float: ['defval', 'title', 'minval', 'maxval', 'step', 'tooltip', 'inline', 'group', 'confirm', 'display', 'active', 'options'],
  bool: ['defval', 'title', 'tooltip', 'inline', 'group', 'confirm', 'display', 'active'],
  source: ['defval', 'title', 'tooltip', 'inline', 'group', 'display', 'active'],
  string: ['defval', 'title', 'options', 'tooltip', 'inline', 'group', 'confirm', 'display', 'active'],
  color: ['defval', 'title', 'tooltip', 'inline', 'group', 'confirm', 'display', 'active'],
};

// A key for saved settings from an input's title: word characters only and at most 24 of them, which alerts accept.
const inputKey = (text: string) =>
  text
    .replace(/\W+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);

function uniqueKey(taken: Map<string, number>, base: string) {
  const seen = (taken.get(base) ?? 0) + 1;
  taken.set(base, seen);
  return seen > 1 ? `${base.slice(0, 21)}_${seen}` : base;
}

// A script's own input keys never start with an underscore.
const SHAPE_KEY = '_s_';

// The timeframes a timeframe input offers, as TradingView's menu does; '' is the chart's own.
const TIMEFRAMES = ['', '1', '3', '5', '15', '30', '45', '60', '120', '180', '240', 'D', 'W', 'M'];

const timeframeMs = (tf: string) => (tf === '' ? 0 : (parseTimeframe(tf)?.ms ?? Infinity));

// The menu with the script's default in it, in place of an entry that means the same.
function timeframeChoices(fallback: string) {
  const ms = timeframeMs(fallback);
  const list = TIMEFRAMES.filter((tf) => timeframeMs(tf) !== ms);
  return [...list, fallback].sort((a, b) => timeframeMs(a) - timeframeMs(b));
}

function timeframeLabel(tf: string) {
  const t = parseTimeframe(tf);
  if (!t) {
    return tf === '' ? 'Chart' : tf;
  }
  if (t.unit === 'm') {
    return t.count % 60 === 0 ? `${t.count / 60}h` : `${t.count}m`;
  }
  return `${t.count}${t.unit === 'S' ? 's' : t.unit}`;
}

const OPTIONS_PARAMS = ['defval', 'title', 'options', 'tooltip', 'inline', 'group', 'confirm', 'display', 'active'];
const V4_INPUT_PARAMS = ['defval', 'title', 'type', 'minval', 'maxval', 'confirm', 'step', 'options', 'tooltip', 'inline', 'group'];
const V5_INPUT_PARAMS = ['defval', 'title', 'tooltip', 'inline', 'group', 'display', 'active'];

const PLOT_PARAMS = [
  'series', 'title', 'color', 'linewidth', 'style', 'trackprice', 'histbase', 'offset', 'join', 'editable', 'show_last', 'display',
  'format', 'precision', 'force_overlay', 'linestyle', 'transp',
];
const SHAPE_PARAMS = [
  'series', 'title', 'style', 'location', 'color', 'offset', 'text', 'textcolor', 'editable', 'size', 'show_last', 'display',
  'format', 'precision', 'force_overlay', 'transp',
];
const CHAR_PARAMS = [
  'series', 'title', 'char', 'location', 'color', 'offset', 'text', 'textcolor', 'editable', 'size', 'show_last', 'display',
  'format', 'precision', 'force_overlay', 'transp',
];
const ARROW_PARAMS = [
  'series', 'title', 'colorup', 'colordown', 'offset', 'minheight', 'maxheight', 'editable', 'show_last', 'display', 'format',
  'precision', 'force_overlay', 'transp',
];
const HLINE_PARAMS = ['price', 'title', 'color', 'linestyle', 'linewidth', 'editable', 'display'];
const FILL_PARAMS = ['hline1', 'hline2', 'color', 'title', 'editable', 'fillgaps', 'display', 'transp'];
const GRADIENT_FILL_PARAMS = [
  'plot1', 'plot2', 'top_value', 'bottom_value', 'top_color', 'bottom_color', 'title', 'display', 'fillgaps', 'editable',
];
const INDICATOR_PARAMS = [
  'title', 'shorttitle', 'overlay', 'format', 'precision', 'scale', 'max_bars_back', 'timeframe', 'timeframe_gaps',
  'explicit_plot_zorder', 'max_lines_count', 'max_labels_count', 'max_boxes_count', 'calc_bars_count', 'max_polylines_count',
  'dynamic_requests', 'behind_chart',
];
const STRATEGY_PARAMS = [
  'title', 'shorttitle', 'overlay', 'format', 'precision', 'scale', 'pyramiding', 'calc_on_order_fills', 'calc_on_every_tick',
  'max_bars_back', 'backtest_fill_limits_assumption', 'default_qty_type', 'default_qty_value', 'initial_capital', 'currency',
  'slippage', 'commission_type', 'commission_value', 'process_orders_on_close', 'close_entries_rule', 'margin_long',
  'margin_short', 'explicit_plot_zorder', 'max_lines_count', 'max_labels_count', 'max_boxes_count', 'risk_free_rate',
  'use_bar_magnifier', 'fill_orders_on_standard_ohlc', 'max_polylines_count', 'dynamic_requests', 'behind_chart',
];
const LIBRARY_PARAMS = ['title', 'overlay', 'dynamic_requests'];
const STUDY_PARAMS = [
  'title', 'shorttitle', 'overlay', 'format', 'precision', 'scale', 'max_bars_back', 'resolution', 'resolution_gaps',
  'max_lines_count', 'max_labels_count', 'max_boxes_count',
];

interface Args {
  fns: (Fn | null)[];
  exprs: (Expr | null)[];
}

type CallExpr = Extract<Expr, { kind: 'call' }>;

class Compiler {
  private readonly rt: Runtime;
  private readonly script: Script;
  private readonly version: number;
  private readonly root = newLayout();
  private readonly consts = new Map<Fn, unknown>();
  private readonly inputDefaults = new Map<Fn, unknown>();
  private readonly inputNames = new Map<string, number>();
  private readonly shapeNames = new Map<string, number>();
  private readonly given: Given | undefined;
  private readonly handles = new Map<Fn, Handle>();
  private readonly reassigned = new Set<string>();
  private declaring: { expr: Expr; name: string } | null = null;
  private readonly extras: Fn[] = [];
  private readonly warned = new Set<string>();
  private readonly types = new Map<string, { name: string; value: Fn | null }[]>();
  private readonly enums = new Map<string, Map<string, string>>();
  private readonly methods = new Map<string, { receiver: string; fn: UserFunc }[]>();
  private readonly emitters = new Map<Fn, Emitter>();
  private readonly shared = new Set<number>();
  private declared = false;

  readonly program: Program;

  constructor(script: Script, rt: Runtime, given?: Given) {
    this.script = script;
    this.rt = rt;
    this.given = given;
    this.version = script.version;
    this.program = {
      title: 'Script',
      library: false,
      overlay: false,
      version: script.version,
      inputs: [],
      shapes: [],
      series: [],
      levels: [],
      fills: [],
      barColors: null,
      backgrounds: [],
      securities: 0,
      intrabars: new Set(),
      strategy: null,
      offsets: new Map(),
      alerts: [],
      errors: [],
      warnings: [],
      history: new Map(),
      layout: this.root,
      dynamicColors: false,
      run: () => NA,
    };
  }

  build(): Program {
    this.collectAssignments(this.script.body);
    const scope = new Scope(null, this.root, false, 0, 0);
    const stmts: Fn[] = [];
    for (const s of this.script.body) {
      try {
        const fn = this.stmt(s, scope);
        if (fn) {
          stmts.push(fn);
        }
      } catch (e) {
        if (!(e instanceof PineSyntaxError)) {
          throw e;
        }
        this.program.errors.push({ line: e.line, column: e.column, message: e.message });
      }
    }
    if (!this.declared && this.program.errors.length === 0) {
      this.warn('The script has no indicator() declaration', { line: 1, column: 1 });
    }
    const { extras } = this;
    const steps = [...stmts, ...extras];
    this.program.run =
      (!this.program.errors.length && codegen.enabled && this.gen().buildSteps(steps, this.root.names.map((_, slot) => this.keptAtRoot(slot)))) ||
      ((f) => {
        for (let k = 0; k < steps.length; k++) {
          steps[k](f);
        }
        return NA;
      });
    return this.program;
  }

  // Plot offsets are read from the frame after a run, and functions reach the global slots they use through it.
  private keptAtRoot(slot: number) {
    return this.program.offsets.size > 0 || this.root.depth[slot] > 0 || this.root.isVar[slot] || this.shared.has(slot);
  }

  // A closure that only works with its arguments' values, all worked out in order: its code works them out itself, so
  // the frame isn't handed to a closure.
  private applies(args: Fn[], apply: (...values: unknown[]) => unknown): Fn {
    return this.emits(
      (f) => apply(...args.map((a) => a(f))),
      (g) => {
        const values = args.map((a) => g.value(a));
        return `${g.ref(apply)}(${values.join(', ')})`;
      },
    );
  }

  private emits(fn: Fn, emit: Emitter): Fn {
    this.emitters.set(fn, emit);
    return fn;
  }

  private generate(fn: Fn, kept: boolean[]): Fn {
    return (codegen.enabled && this.gen().build(fn, kept)) || fn;
  }

  private gen() {
    return new Gen(this.emitters, {
      R: this.rt,
      isNa,
      truthy,
      num,
      add,
      eq,
      runtimeError,
      locate,
      receiverKind,
      matrixRows,
      MAX_WORK,
      TOO_MUCH_WORK,
      Frame,
      PineArray,
      PineMap,
      PineMatrix,
      PineObject,
      PineTable,
      Drawing,
    });
  }

  private collectAssignments(block: Block) {
    const visitExpr = (e: Expr | null): void => {
      if (!e) {
        return;
      }
      switch (e.kind) {
        case 'if':
          visitExpr(e.cond);
          this.collectAssignments(e.then);
          if (e.else) {
            this.collectAssignments(e.else);
          }
          break;
        case 'for':
        case 'forin':
        case 'while':
          this.collectAssignments(e.body);
          break;
        case 'switch':
          for (const c of e.cases) {
            this.collectAssignments(c.body);
          }
          if (e.fallback) {
            this.collectAssignments(e.fallback);
          }
          break;
        default:
      }
    };
    for (const s of block) {
      if (s.kind === 'assign') {
        this.reassigned.add(s.name);
      }
      if (s.kind === 'func') {
        this.collectAssignments(s.body);
      }
      if (s.kind === 'decl' || s.kind === 'tupledecl') {
        visitExpr(s.value);
      }
      if (s.kind === 'expr') {
        visitExpr(s.expr);
      }
      if (s.kind === 'fieldassign') {
        visitExpr(s.value);
      }
    }
  }

  private warn(message: string, pos: Pos) {
    if (this.warned.has(message)) {
      return;
    }
    this.warned.add(message);
    this.program.warnings.push({ line: pos.line, column: pos.column, message });
  }

  private konst(v: unknown): Fn {
    const fn = () => v;
    this.consts.set(fn, v);
    return this.emits(fn, (g) => literal(v) ?? g.ref(v));
  }

  private isConst(fn: Fn | null) {
    return fn !== null && this.consts.has(fn);
  }

  private fold(fn: Fn, deps: Fn[]): Fn {
    return deps.every((d) => this.consts.has(d)) ? this.konst(fn(null as unknown as Frame)) : fn;
  }

  private declareName(scope: Scope, name: string, isVar: boolean, pos: Pos): SlotBinding {
    if (scope.names.has(name) && name !== '_') {
      fail(`'${name}' is already defined; use := to assign to it`, pos);
    }
    const slot = this.slot(scope.layout, name, isVar);
    const b: SlotBinding = { kind: 'slot', slot, layout: scope.layout };
    scope.names.set(name, b);
    return b;
  }

  private slot(layout: Layout, name: string, isVar: boolean) {
    layout.names.push(name);
    layout.isVar.push(isVar);
    layout.depth.push(0);
    return layout.names.length - 1;
  }

  private viaRoot(b: SlotBinding, scope: Scope) {
    const via = b.layout === this.root && scope.layout !== this.root;
    if (via) {
      this.shared.add(b.slot);
    }
    return via;
  }

  private globalOnly(name: string, scope: Scope, pos: Pos) {
    if (scope.inFunction || scope.depth > 0) {
      fail(`${name}() can only be called in the global scope`, pos);
    }
  }

  private stmt(s: Stmt, scope: Scope): Fn | null {
    const { rt } = this;
    switch (s.kind) {
      case 'decl':
        return this.decl(s, scope);
      case 'tupledecl': {
        const value = this.expr(s.value, scope);
        const slots = s.names.map((n) => (n === '_' ? -1 : this.declareName(scope, n, false, s.pos).slot));
        const pos = s.pos;
        const fn: Fn = (f) => {
          const v = value(f);
          // A request with no data, such as another symbol's, gives na for every name.
          const none = isNa(v);
          if (!none && !Array.isArray(v)) {
            throw runtimeError('Expected a tuple on the right-hand side', pos);
          }
          for (let k = 0; k < slots.length; k++) {
            if (slots[k] >= 0) {
              f.vals[slots[k]] = none ? NA : ((v as unknown[])[k] ?? NA);
            }
          }
          return NA;
        };
        return this.emits(fn, (g) => {
          const v = g.value(value);
          g.line(`if (!isNa(${v}) && !Array.isArray(${v})) { throw runtimeError(${g.ref('Expected a tuple on the right-hand side')}, ${g.ref(pos)}); }`);
          slots.forEach((slot, k) => {
            if (slot >= 0) {
              g.line(`V[${slot}] = isNa(${v}) ? NaN : (${v}[${k}] ?? NaN);`);
            }
          });
          return 'NaN';
        });
      }
      case 'assign': {
        const b = scope.lookup(s.name);
        if (!b) {
          return fail(`Undeclared identifier '${s.name}'`, s.pos);
        }
        if (b.kind !== 'slot') {
          return fail(`Cannot assign to '${s.name}'`, s.pos);
        }
        const value = this.expr(s.value, scope);
        const slot = b.slot;
        const vals = this.viaRoot(b, scope) ? 'RV' : 'V';
        if (s.op === ':=') {
          const fn: Fn = this.viaRoot(b, scope) ? (f) => (f.root.vals[slot] = value(f)) : (f) => (f.vals[slot] = value(f));
          return this.emits(fn, (g) => {
            const v = g.value(value);
            g.line(`${vals}[${slot}] = ${v};`);
            return v;
          });
        }
        const op = s.op[0];
        const combine = ARITH[op];
        const fn: Fn = this.viaRoot(b, scope)
          ? (f) => (f.root.vals[slot] = combine(f.root.vals[slot], value(f)))
          : (f) => (f.vals[slot] = combine(f.vals[slot], value(f)));
        return this.emits(fn, (g) => {
          const old = g.tmp();
          g.line(`const ${old} = ${vals}[${slot}];`);
          const v = g.value(value);
          const out = g.tmp();
          g.line(`const ${out} = ${arith(op, old, v)};`);
          g.line(`${vals}[${slot}] = ${out};`);
          return out;
        });
      }
      case 'expr':
        return this.expr(s.expr, scope);
      case 'func':
        if (scope.inFunction || scope.depth > 0) {
          fail('Functions can only be declared in the global scope', s.pos);
        }
        this.func(s, scope);
        return null;
      case 'type':
        if (scope.inFunction || scope.depth > 0) {
          fail('Types can only be declared in the global scope', s.pos);
        }
        if (this.types.has(s.name)) {
          fail(`'${s.name}' is already defined`, s.pos);
        }
        this.types.set(
          s.name,
          s.fields.map((fd) => ({ name: fd.name, value: fd.value ? this.expr(fd.value, scope) : null })),
        );
        return null;
      case 'enum': {
        const members = new Map<string, string>();
        for (const m of s.members) {
          const title = m.value ? this.constArg(this.expr(m.value, scope)) : m.name;
          members.set(m.name, typeof title === 'string' ? title : m.name);
        }
        this.enums.set(s.name, members);
        return null;
      }
      case 'fieldassign':
        return this.fieldAssign(s, scope);
      case 'import':
        return fail('Libraries can only be imported at the top of a script', s.pos);
      case 'break':
        if (scope.loops === 0) {
          fail('break can only be used inside a loop', s.pos);
        }
        return this.emits(
          () => {
            rt.ctl = 1;
            return NA;
          },
          (g) => {
            g.line('R.ctl = 1;');
            return 'NaN';
          },
        );
      case 'continue':
        if (scope.loops === 0) {
          fail('continue can only be used inside a loop', s.pos);
        }
        return this.emits(
          () => {
            rt.ctl = 2;
            return NA;
          },
          (g) => {
            g.line('R.ctl = 2;');
            return 'NaN';
          },
        );
    }
  }

  private decl(s: Extract<Stmt, { kind: 'decl' }>, scope: Scope): Fn {
    // Up to v2 a declaration can read its own past, as in `i1 = c1*src + c2*nz(i1[1])`.
    if (this.version < 3 && s.mode === null && !scope.names.has(s.name) && mentions(s.value, s.name)) {
      const { slot } = this.declareName(scope, s.name, false, s.pos);
      const value = this.expr(s.value, scope);
      return this.store(slot, value);
    }
    let value: Fn;
    this.declaring = { expr: s.value, name: s.name };
    try {
      value = this.expr(s.value, scope);
    } catch (e) {
      if (!scope.names.has(s.name)) {
        this.declareName(scope, s.name, false, s.pos);
      }
      throw e;
    }
    const handle = this.handles.get(value);
    if (handle) {
      if (scope.names.has(s.name)) {
        fail(`'${s.name}' is already defined`, s.pos);
      }
      scope.names.set(s.name, { kind: 'handle', handle });
      return value;
    }
    const b = this.declareName(scope, s.name, s.mode !== null, s.pos);
    const slot = b.slot;
    // A var never reassigned keeps its first value, so one that starts as a constant is that constant on every bar.
    const once = s.mode === null || this.isConst(value);
    if (once && scope.depth === 0 && !scope.inFunction && !this.reassigned.has(s.name)) {
      if (this.isConst(value)) {
        b.value = { v: this.consts.get(value) };
      }
      b.intConst = this.isIntConst(s.value, scope);
      b.expr = s.value;
      b.inputDefault = this.inputDefaults.get(value);
    }
    if (s.mode !== null) {
      const fn: Fn = (f) => {
        if (f.work[slot] === 0) {
          f.vals[slot] = value(f);
          f.work[slot] = 1;
        }
        return f.vals[slot];
      };
      return this.emits(fn, (g) => {
        const first = g.block(value);
        g.line(`if (W[${slot}] === 0) {\n${first.code}\nV[${slot}] = ${first.value};\nW[${slot}] = 1;\n}`);
        const out = g.tmp();
        g.line(`const ${out} = V[${slot}];`);
        return out;
      });
    }
    return this.store(slot, value);
  }

  private store(slot: number, value: Fn): Fn {
    return this.emits(
      (f) => (f.vals[slot] = value(f)),
      (g) => {
        const v = g.value(value);
        g.line(`V[${slot}] = ${v};`);
        return v;
      },
    );
  }

  private func(s: Extract<Stmt, { kind: 'func' }>, scope: Scope) {
    // Methods may share a name across receiver types; the first can also be called as a plain function.
    const overload = s.method && this.methods.has(s.name);
    if (!overload && scope.funcs.has(s.name)) {
      fail(`'${s.name}' is already defined`, s.pos);
    }
    const layout = newLayout();
    const inner = new Scope(scope, layout, true, 0, 0);
    for (const p of s.params) {
      this.declareName(inner, p.name, false, s.pos);
    }
    const defaults = s.params.map((p) => (p.fallback ? this.expr(p.fallback, scope) : null));
    const last = s.body[s.body.length - 1];
    const tuple = last?.kind === 'expr' && last.expr.kind === 'tuple' ? last.expr.items.length : 0;
    const fn: UserFunc = { params: s.params.map((p) => p.name), defaults, layout, body: () => NA, tuple };
    if (!overload) {
      scope.funcs.set(s.name, fn);
    }
    if (s.method) {
      const declared = s.params[0]?.type ?? fail('A method needs a typed first parameter', s.pos);
      const receiver = declared === 'string' ? 'str' : declared;
      this.methods.set(s.name, [...(this.methods.get(s.name) ?? []), { receiver, fn }]);
    }
    // Compiled after registering, so a function or method can call itself.
    // The caller writes the parameters into the frame.
    const body = this.seq(s.body, inner);
    fn.body = this.generate(body, layout.names.map((_, slot) => slot < s.params.length || layout.depth[slot] > 0 || layout.isVar[slot]));
  }

  private fieldAssign(s: Extract<Stmt, { kind: 'fieldassign' }>, scope: Scope): Fn {
    const object = this.expr(s.object, scope);
    const value = this.expr(s.value, scope);
    const { field, pos } = s;
    const combine = s.op === ':=' ? null : ARITH[s.op[0]];
    const fn: Fn = (f) => {
      const o = object(f);
      if (!(o instanceof PineObject)) {
        throw runtimeError(`Cannot set '${field}' of an object that is na`, pos);
      }
      const fields = o.mutate();
      const v = value(f);
      fields[field] = combine ? combine(fields[field], v) : v;
      return NA;
    };
    return this.emits(fn, (g) => {
      const o = g.value(object);
      g.line(`if (!(${o} instanceof PineObject)) { throw runtimeError(${g.ref(`Cannot set '${field}' of an object that is na`)}, ${g.ref(pos)}); }`);
      const fields = g.tmp();
      g.line(`const ${fields} = ${o}.mutate();`);
      const v = g.value(value);
      const key = literal(field) ?? g.ref(field);
      g.line(`${fields}[${key}] = ${combine ? arith(s.op[0], `${fields}[${key}]`, v) : v};`);
      return 'NaN';
    });
  }

  // `Type.new(…)` fills fields from the arguments, by position or name, and the rest from the type's defaults.
  private newObject(type: string, e: CallExpr, scope: Scope): Fn {
    const fields = this.types.get(type)!;
    const { fns } = this.bind(`${type}.new`, fields.map((fd) => fd.name), e, scope);
    const { rt } = this;
    const names = fields.map((fd) => fd.name);
    return this.applies(
      fields.map((fd, k) => fns[k] ?? fd.value ?? this.konst(NA)),
      (...given) => {
        const values: Record<string, unknown> = {};
        for (let k = 0; k < names.length; k++) {
          values[names[k]] = given[k];
        }
        return new PineObject(rt, type, values);
      },
    );
  }

  private field(object: Fn, name: string): Fn {
    return this.emits(
      (f) => {
        const o = object(f);
        return o instanceof PineObject ? (o.fields[name] ?? NA) : NA;
      },
      (g) => {
        const o = g.value(object);
        return `(${o} instanceof PineObject ? (${o}.fields[${literal(name) ?? g.ref(name)}] ?? NaN) : NaN)`;
      },
    );
  }

  private seq(stmts: Block, scope: Scope): Fn {
    const fns: Fn[] = [];
    for (const s of stmts) {
      const fn = this.stmt(s, scope);
      if (fn) {
        fns.push(fn);
      }
    }
    if (fns.length === 0) {
      return () => NA;
    }
    if (fns.length === 1) {
      return fns[0];
    }
    const { rt } = this;
    const n = fns.length;
    const fn: Fn = (f) => {
      let v: unknown = NA;
      for (let k = 0; k < n; k++) {
        v = fns[k](f);
        if (rt.ctl !== 0) {
          return v;
        }
      }
      return v;
    };
    // Only a loop body can break off part way.
    const breaks = scope.loops > 0;
    return this.emits(fn, (g) => {
      const out = g.tmp();
      const label = g.label();
      g.line(`let ${out} = NaN;`);
      g.line(`${label}: {`);
      for (const stmt of fns) {
        g.line(`${out} = ${g.value(stmt)};`);
        if (breaks) {
          g.line(`if (R.ctl !== 0) { break ${label}; }`);
        }
      }
      g.line('}');
      return out;
    });
  }

  private isIntConst(e: Expr, scope: Scope): boolean {
    switch (e.kind) {
      case 'num':
        return e.isInt;
      case 'unary':
        return e.op !== 'not' && this.isIntConst(e.expr, scope);
      case 'binary':
        return ['+', '-', '*', '/', '%'].includes(e.op) && this.isIntConst(e.left, scope) && this.isIntConst(e.right, scope);
      case 'ident': {
        const b = scope.lookup(e.name);
        return b?.kind === 'slot' && !!b.intConst;
      }
      default:
        return false;
    }
  }

  private expr(e: Expr, scope: Scope): Fn {
    switch (e.kind) {
      case 'num':
      case 'str':
      case 'bool':
      case 'color':
        return this.konst(e.value);
      case 'na':
        return this.konst(NA);
      case 'ident':
        return this.ident(e.name, e.pos, scope);
      case 'compiled':
        return e.fn as Fn;
      case 'member':
        return this.member(e, scope);
      case 'call':
        return this.call(e, scope);
      case 'index':
        return this.history(e, scope);
      case 'unary': {
        const x = this.expr(e.expr, scope);
        const fn: Fn = e.op === '-' ? (f) => -num(x(f)) : e.op === '+' ? (f) => num(x(f)) : (f) => !truthy(x(f));
        const op = e.op;
        this.emits(fn, (g) => {
          const v = g.value(x);
          return op === '-' ? `-num(${v})` : op === '+' ? `num(${v})` : `!truthy(${v})`;
        });
        return this.fold(fn, [x]);
      }
      case 'binary':
        return this.binary(e, scope);
      case 'ternary': {
        const c = this.expr(e.cond, scope);
        const t = this.expr(e.then, scope);
        const el = this.expr(e.else, scope);
        if (this.isConst(c)) {
          return truthy(this.consts.get(c)) ? t : el;
        }
        return this.emits((f) => (truthy(c(f)) ? t(f) : el(f)), (g) => this.emitBranch(g, c, t, el));
      }
      case 'tuple': {
        const items = e.items.map((i) => this.expr(i, scope));
        const n = items.length;
        const buf = new Array<unknown>(n);
        const fn: Fn = (f) => {
          for (let k = 0; k < n; k++) {
            buf[k] = items[k](f);
          }
          return buf;
        };
        return this.emits(fn, (g) => {
          const b = g.ref(buf);
          items.forEach((item, k) => g.line(`${b}[${k}] = ${g.value(item)};`));
          return b;
        });
      }
      case 'if': {
        const c = this.expr(e.cond, scope);
        const t = this.seq(e.then, scope.child());
        const el = e.else ? this.seq(e.else, scope.child()) : null;
        const fn: Fn = el ? (f) => (truthy(c(f)) ? t(f) : el(f)) : (f) => (truthy(c(f)) ? t(f) : NA);
        return this.emits(fn, (g) => this.emitBranch(g, c, t, el));
      }
      case 'for':
        return this.forLoop(e, scope);
      case 'forin':
        return this.forIn(e, scope);
      case 'while': {
        const inner = scope.child(true);
        const c = this.expr(e.cond, inner);
        const body = this.seq(e.body, inner);
        const { rt } = this;
        const pos = e.pos;
        const fn: Fn = (f) => {
          let v: unknown = NA;
          while (truthy(c(f))) {
            v = body(f);
            if (rt.ctl === 1) {
              rt.ctl = 0;
              break;
            }
            rt.ctl = 0;
            if (++rt.work > MAX_WORK) {
              throw runtimeError(TOO_MUCH_WORK, pos);
            }
          }
          return v;
        };
        return this.emits(fn, (g) => {
          const out = g.tmp();
          g.line(`let ${out} = NaN;`);
          g.line('while (true) {');
          g.line(`if (!truthy(${g.value(c)})) { break; }`);
          g.line(`${out} = ${g.value(body)};`);
          g.line(loopEnd(g.ref(pos)));
          g.line('}');
          return out;
        });
      }
      case 'switch': {
        const subject = e.subject ? this.expr(e.subject, scope) : null;
        const matches = e.cases.map((c) => this.expr(c.match, scope));
        const bodies = e.cases.map((c) => this.seq(c.body, scope.child()));
        const fallback = e.fallback ? this.seq(e.fallback, scope.child()) : null;
        const n = matches.length;
        const emit: Emitter = (g) => {
          const x = subject ? g.value(subject) : '';
          const out = g.tmp();
          const label = g.label();
          g.line(`let ${out} = NaN;`);
          g.line(`${label}: {`);
          matches.forEach((match, k) => {
            const m = g.value(match);
            const body = g.block(bodies[k]);
            g.line(`if (${subject ? `eq(${x}, ${m})` : `truthy(${m})`}) {\n${body.code}\n${out} = ${body.value};\nbreak ${label};\n}`);
          });
          if (fallback) {
            g.line(`${out} = ${g.value(fallback)};`);
          }
          g.line('}');
          return out;
        };
        if (subject) {
          return this.emits((f) => {
            const x = subject(f);
            for (let k = 0; k < n; k++) {
              if (eq(x, matches[k](f))) {
                return bodies[k](f);
              }
            }
            return fallback ? fallback(f) : NA;
          }, emit);
        }
        return this.emits((f) => {
          for (let k = 0; k < n; k++) {
            if (truthy(matches[k](f))) {
              return bodies[k](f);
            }
          }
          return fallback ? fallback(f) : NA;
        }, emit);
      }
    }
  }

  private emitBranch(g: Gen, c: Fn, then: Fn, otherwise: Fn | null) {
    const cond = g.value(c);
    const out = g.tmp();
    const t = g.block(then);
    const el = otherwise ? g.block(otherwise) : { code: '', value: 'NaN' };
    g.line(`let ${out};\nif (truthy(${cond})) {\n${t.code}\n${out} = ${t.value};\n} else {\n${el.code}\n${out} = ${el.value};\n}`);
    return out;
  }

  private forLoop(e: Extract<Expr, { kind: 'for' }>, scope: Scope): Fn {
    const from = this.expr(e.from, scope);
    const to = this.expr(e.to, scope);
    const by = e.by ? this.expr(e.by, scope) : null;
    const inner = scope.child(true);
    const slot = this.declareName(inner, e.name, false, e.pos).slot;
    const body = this.seq(e.body, inner);
    const { rt } = this;
    const pos = e.pos;
    const fn: Fn = (f) => {
      const a = num(from(f));
      const z = num(to(f));
      if (Number.isNaN(a) || Number.isNaN(z)) {
        return NA;
      }
      const size = by ? Math.abs(num(by(f))) : 1;
      if (!(size > 0)) {
        throw runtimeError('The for loop step must be a positive number', pos);
      }
      const step = a <= z ? size : -size;
      let v: unknown = NA;
      for (let i = a; step > 0 ? i <= z : i >= z; i += step) {
        f.vals[slot] = i;
        v = body(f);
        if (rt.ctl === 1) {
          rt.ctl = 0;
          break;
        }
        rt.ctl = 0;
        if (++rt.work > MAX_WORK) {
          throw runtimeError(TOO_MUCH_WORK, pos);
        }
      }
      return v;
    };
    return this.emits(fn, (g) => {
      const [a, z, size, step, i, out] = [g.tmp(), g.tmp(), g.tmp(), g.tmp(), g.tmp(), g.tmp()];
      const P = g.ref(pos);
      g.line(`const ${a} = num(${g.value(from)});`);
      g.line(`const ${z} = num(${g.value(to)});`);
      g.line(`let ${out} = NaN;`);
      g.line(`if (!Number.isNaN(${a}) && !Number.isNaN(${z})) {`);
      g.line(`const ${size} = ${by ? `Math.abs(num(${g.value(by)}))` : '1'};`);
      g.line(`if (!(${size} > 0)) { throw runtimeError(${g.ref('The for loop step must be a positive number')}, ${P}); }`);
      g.line(`const ${step} = ${a} <= ${z} ? ${size} : -${size};`);
      g.line(`for (let ${i} = ${a}; ${step} > 0 ? ${i} <= ${z} : ${i} >= ${z}; ${i} += ${step}) {`);
      g.line(`V[${slot}] = ${i};`);
      g.line(`${out} = ${g.value(body)};`);
      g.line(loopEnd(P));
      g.line('}');
      g.line('}');
      return out;
    });
  }

  private forIn(e: Extract<Expr, { kind: 'forin' }>, scope: Scope): Fn {
    const iterable = this.expr(e.iterable, scope);
    const inner = scope.child(true);
    const index = e.index === null ? -1 : this.declareName(inner, e.index, false, e.pos).slot;
    const item = this.declareName(inner, e.item, false, e.pos).slot;
    const body = this.seq(e.body, inner);
    const { rt } = this;
    const pos = e.pos;
    // `for [key, value] in m` walks a map in the order its keys went in.
    const eachEntry = (f: Frame, m: PineMap) => {
      let v: unknown = NA;
      for (const [key, value] of [...m.entries]) {
        if (index >= 0) {
          f.vals[index] = key;
        }
        f.vals[item] = value;
        v = body(f);
        if (rt.ctl === 1) {
          rt.ctl = 0;
          break;
        }
        rt.ctl = 0;
      }
      return v;
    };
    const fn: Fn = (f) => {
      const arr = iterable(f);
      if (isNa(arr)) {
        return NA;
      }
      if (arr instanceof PineMap) {
        return eachEntry(f, arr);
      }
      const items = arr instanceof PineMatrix ? matrixRows(rt, arr) : arr instanceof PineArray ? arr.items : null;
      if (!items) {
        throw runtimeError('for…in needs an array, a map or a matrix', pos);
      }
      let v: unknown = NA;
      for (let k = 0; k < items.length; k++) {
        if (index >= 0) {
          f.vals[index] = k;
        }
        f.vals[item] = items[k];
        v = body(f);
        if (rt.ctl === 1) {
          rt.ctl = 0;
          break;
        }
        rt.ctl = 0;
      }
      return v;
    };
    return this.emits(fn, (g) => {
      const [arr, items, k, out] = [g.tmp(), g.tmp(), g.tmp(), g.tmp()];
      g.line(`const ${arr} = ${g.value(iterable)};`);
      g.line(`let ${out} = NaN;`);
      g.line(`if (${arr} instanceof PineMap) {\n${out} = ${g.ref(eachEntry)}(f, ${arr});\n} else if (!isNa(${arr})) {`);
      g.line(`const ${items} = ${arr} instanceof PineMatrix ? matrixRows(R, ${arr}) : ${arr} instanceof PineArray ? ${arr}.items : null;`);
      g.line(`if (!${items}) { throw runtimeError(${g.ref('for…in needs an array, a map or a matrix')}, ${g.ref(pos)}); }`);
      g.line(`for (let ${k} = 0; ${k} < ${items}.length; ${k}++) {`);
      if (index >= 0) {
        g.line(`V[${index}] = ${k};`);
      }
      g.line(`V[${item}] = ${items}[${k}];`);
      g.line(`${out} = ${g.value(body)};`);
      g.line('if (R.ctl === 1) { R.ctl = 0; break; }\nR.ctl = 0;');
      g.line('}');
      g.line('}');
      return out;
    });
  }

  private binary(e: Extract<Expr, { kind: 'binary' }>, scope: Scope): Fn {
    const l = this.expr(e.left, scope);
    const r = this.expr(e.right, scope);
    let fn: Fn;
    switch (e.op) {
      case '+':
        fn = (f) => add(l(f), r(f));
        break;
      case '-':
        fn = (f) => num(l(f)) - num(r(f));
        break;
      case '*':
        fn = (f) => num(l(f)) * num(r(f));
        break;
      case '%':
        fn = (f) => num(l(f)) % num(r(f));
        break;
      case '/':
        // Up to v5, dividing two constant ints truncates; v6 always divides exactly.
        fn =
          this.version < 6 && this.isIntConst(e.left, scope) && this.isIntConst(e.right, scope)
            ? (f) => Math.trunc(num(l(f)) / num(r(f)))
            : (f) => num(l(f)) / num(r(f));
        break;
      case '==':
        fn = (f) => eq(l(f), r(f));
        break;
      case '!=':
        // A comparison is a bool, and Pine bools are never na: with an na side it is false, not "unequal".
        fn = (f) => {
          const a = l(f);
          const b = r(f);
          return !isNa(a) && !isNa(b) && !eq(a, b);
        };
        break;
      case '<':
        fn = (f) => num(l(f)) < num(r(f));
        break;
      case '>':
        fn = (f) => num(l(f)) > num(r(f));
        break;
      case '<=':
        fn = (f) => num(l(f)) <= num(r(f));
        break;
      case '>=':
        fn = (f) => num(l(f)) >= num(r(f));
        break;
      // v6 made `and`/`or` lazy; before that both sides always run, which matters for stateful calls like ta.*.
      case 'and':
        fn =
          this.version >= 6
            ? (f) => truthy(l(f)) && truthy(r(f))
            : (f) => {
                const a = truthy(l(f));
                return truthy(r(f)) && a;
              };
        break;
      case 'or':
        fn =
          this.version >= 6
            ? (f) => truthy(l(f)) || truthy(r(f))
            : (f) => {
                const a = truthy(l(f));
                return truthy(r(f)) || a;
              };
        break;
    }
    const { op } = e;
    const truncates = op === '/' && this.version < 6 && this.isIntConst(e.left, scope) && this.isIntConst(e.right, scope);
    const lazy = this.version >= 6;
    this.emits(fn, (g) => {
      const a = g.value(l);
      if ((op === 'and' || op === 'or') && lazy) {
        const out = g.tmp();
        const right = g.block(r);
        g.line(`let ${out} = truthy(${a});\nif (${op === 'and' ? '' : '!'}${out}) {\n${right.code}\n${out} = truthy(${right.value});\n}`);
        return out;
      }
      const b = g.value(r);
      switch (op) {
        case '+':
          return `add(${a}, ${b})`;
        case '/':
          return truncates ? `Math.trunc(num(${a}) / num(${b}))` : `num(${a}) / num(${b})`;
        case '==':
          return `eq(${a}, ${b})`;
        case '!=':
          return `(!isNa(${a}) && !isNa(${b}) && !eq(${a}, ${b}))`;
        case 'and':
          return `(truthy(${b}) && truthy(${a}))`;
        case 'or':
          return `(truthy(${b}) || truthy(${a}))`;
        default:
          return `num(${a}) ${op} num(${b})`;
      }
    });
    return this.fold(fn, [l, r]);
  }

  private ident(name: string, pos: Pos, scope: Scope): Fn {
    const b = scope.lookup(name);
    if (b) {
      if (b.kind === 'slot') {
        if (b.value) {
          return this.konst(b.value.v);
        }
        const slot = b.slot;
        const read = `${this.viaRoot(b, scope) ? 'RV' : 'V'}[${slot}]`;
        return this.emits(this.viaRoot(b, scope) ? (f) => f.root.vals[slot] : (f) => f.vals[slot], () => read);
      }
      const fn = () => NA;
      this.handles.set(fn, b.handle);
      return fn;
    }
    const v = this.builtinValue(name, scope);
    if (v) {
      return v;
    }
    const old = this.version < 4 ? V3_NAMES[name] : undefined;
    if (old) {
      const [ns, field] = old.split('.');
      return this.expr({ kind: 'member', pos, object: { kind: 'ident', pos, name: ns }, name: field }, scope);
    }
    return fail(`Undeclared identifier '${name}'`, pos);
  }

  private valueOf(name: string): BuiltinValue | undefined {
    return VALUES[name] ?? (name.includes('.') ? undefined : VALUES[`ta.${name}`]);
  }

  private builtinValue(name: string, scope: Scope): Fn | null {
    const v = this.valueOf(name);
    if (!v) {
      return null;
    }
    if ('value' in v) {
      return this.konst(v.value);
    }
    if (v.source) {
      return this.sourceReader(v.source);
    }
    const { rt } = this;
    if (v.get) {
      const get = v.get;
      return this.emits(() => get(rt), (g) => `${g.ref(get)}(R)`);
    }
    const site = scope.layout.sites++;
    const create = v.create!;
    const call = v.call! as (rt: Runtime, s: object) => unknown;
    const fn: Fn = (f) => {
      let s = f.sites[site] as object | undefined;
      if (s === undefined) {
        f.sites[site] = s = create();
      }
      return call(rt, s);
    };
    return this.emits(fn, (g) => `${g.ref(call)}(R, ${siteState(g, site, create)})`);
  }

  private sourceReader(name: string): Fn {
    const { rt } = this;
    switch (name) {
      case 'close':
      case 'open':
      case 'high':
      case 'low':
      case 'volume':
      case 'time':
        return this.emits(() => rt.bar[name], () => `R.bar.${name}`);
      case 'bar_index':
        return this.emits(() => rt.barIndex, () => 'R.barIndex');
      default:
        return this.emits(() => rt.source(name), (g) => `R.source(${literal(name) ?? g.ref(name)})`);
    }
  }

  private member(e: Extract<Expr, { kind: 'member' }>, scope: Scope): Fn {
    const name = dotted(e);
    if (name === null) {
      return this.field(this.expr(e.object, scope), e.name);
    }
    const ns = name.slice(0, name.indexOf('.'));
    if (scope.lookup(ns)) {
      const [head, ...fields] = name.split('.');
      return fields.reduce((fn, field) => this.field(fn, field), this.ident(head, e.pos, scope));
    }
    const members = this.enums.get(ns);
    if (members) {
      const member = members.get(name.slice(ns.length + 1));
      return member === undefined ? fail(`'${name}' isn’t a member of ${ns}`, e.pos) : this.konst(member);
    }
    if (ns === 'request') {
      return fail(`${name} requests other symbols or timeframes, which isn’t supported`, e.pos);
    }
    const v = this.builtinValue(name, scope);
    if (v) {
      return v;
    }
    const { rt } = this;
    if ((ns === 'line' || ns === 'label' || ns === 'box') && name.endsWith('.all')) {
      return () => rt.drawings[ns];
    }
    if (DRAWINGS.has(ns) && name.endsWith('.all')) {
      return () => new PineArray(rt, []);
    }
    if (STYLE_NAMESPACES.has(ns) || ns === 'input' || DRAWINGS.has(ns)) {
      return this.konst(name);
    }
    if (ns === 'color') {
      return fail(`Unknown colour '${name}'`, e.pos);
    }
    return fail(`Unknown built-in '${name}'`, e.pos);
  }

  private history(e: Extract<Expr, { kind: 'index' }>, scope: Scope): Fn {
    const backFn = this.expr(e.index, scope);
    let fixed: number | null = null;
    if (this.isConst(backFn)) {
      fixed = Math.trunc(num(this.consts.get(backFn)));
      if (!(fixed >= 0)) {
        fail('The history offset in x[n] must be a non-negative integer', e.index.pos);
      }
      if (fixed > MAX_HISTORY) {
        fail(`History offsets are limited to ${MAX_HISTORY} bars`, e.index.pos);
      }
    }
    const depth = fixed ?? MAX_HISTORY;
    const back = (f: Frame) => {
      const k = Math.trunc(num(backFn(f)));
      return k >= 0 ? Math.min(k, MAX_HISTORY + 1) : -1;
    };
    const target = e.object;

    if (target.kind === 'ident') {
      const b = scope.lookup(target.name);
      if (b?.kind === 'slot') {
        b.layout.depth[b.slot] = Math.max(b.layout.depth[b.slot], depth);
        const slot = b.slot;
        const viaRoot = this.viaRoot(b, scope);
        const frame = viaRoot ? 'f.root' : 'f';
        if (fixed !== null) {
          const n = fixed;
          const fn: Fn = viaRoot ? (f) => f.root.history(slot, n) : (f) => f.history(slot, n);
          return this.emits(fn, () => `${frame}.history(${slot}, ${n})`);
        }
        const fn: Fn = (f) => {
          const k = back(f);
          return k < 0 ? NA : (viaRoot ? f.root : f).history(slot, k);
        };
        return this.emits(fn, (g) => {
          const k = emitBack(g, backFn);
          return `(${k} < 0 ? NaN : ${frame}.history(${slot}, ${k}))`;
        });
      }
    }

    // `b.h[1]` is a field of the object the variable held on that bar, whether or not this line ran then.
    let root: Expr = target;
    while (root.kind === 'member') {
      root = root.object;
    }
    if (root !== target && root.kind === 'ident' && scope.lookup(root.name)?.kind === 'slot') {
      return this.expr(withRoot(target, { ...e, object: root }), scope);
    }

    const name = namesBuiltin(target, scope) ? dotted(target) : null;
    const source = name ? this.valueOf(name)?.source : undefined;
    if (source) {
      const { history } = this.program;
      history.set(source, Math.max(history.get(source) ?? 0, depth));
      const read = this.sourceReader(source);
      const { rt } = this;
      let ring: Ring | undefined;
      const rings = { ring: () => (ring ??= rt.ring(source)) };
      if (fixed !== null) {
        const n = fixed;
        if (n === 0) {
          return read;
        }
        return this.emits(() => (ring ??= rt.ring(source)).get(n), (g) => `${g.ref(rings)}.ring().get(${n})`);
      }
      const fn: Fn = (f) => {
        const k = back(f);
        return k < 0 ? NA : k === 0 ? read(f) : (ring ??= rt.ring(source)).get(k);
      };
      return this.emits(fn, (g) => {
        const k = emitBack(g, backFn);
        const now = g.block(read);
        const out = g.tmp();
        g.line(`let ${out} = NaN;\nif (${k} === 0) {\n${now.code}\n${out} = ${now.value};\n} else if (${k} > 0) {\n${out} = ${g.ref(rings)}.ring().get(${k});\n}`);
        return out;
      });
    }

    const obj = this.expr(target, scope);
    const h = this.slot(scope.layout, '', false);
    scope.layout.depth[h] = depth;
    if (fixed !== null) {
      const n = fixed;
      const fn: Fn = (f) => {
        const v = obj(f);
        f.vals[h] = v;
        return n === 0 ? v : f.history(h, n);
      };
      return this.emits(fn, (g) => {
        const v = g.value(obj);
        g.line(`V[${h}] = ${v};`);
        return n === 0 ? v : `f.history(${h}, ${n})`;
      });
    }
    const fn: Fn = (f) => {
      const v = obj(f);
      f.vals[h] = v;
      const k = back(f);
      return k < 0 ? NA : f.history(h, k);
    };
    return this.emits(fn, (g) => {
      const v = g.value(obj);
      g.line(`V[${h}] = ${v};`);
      const k = emitBack(g, backFn);
      return `(${k} < 0 ? NaN : f.history(${h}, ${k}))`;
    });
  }

  private call(e: CallExpr, scope: Scope): Fn {
    const name = dotted(e.callee);
    if (name === null) {
      if (e.callee.kind === 'member') {
        return this.method(e.callee.object, e.callee.name, e, scope);
      }
      return fail('Only named functions can be called', e.pos);
    }
    const dot = name.indexOf('.');
    if (dot >= 0) {
      const head = name.slice(0, dot);
      const b = scope.lookup(head);
      // A built-in namespace wins over a variable of the same name: `timeframe.in_seconds()` inside a function whose
      // parameter is called timeframe still means the built-in.
      if (b && e.callee.kind === 'member' && !FUNCTIONS[name]) {
        return this.method(e.callee.object, e.callee.name, e, scope);
      }
      if (!b && this.types.has(head)) {
        const what = name.slice(dot + 1);
        if (what === 'new') {
          return this.newObject(head, e, scope);
        }
        if (what === 'copy') {
          return this.method(e.args[0] ?? fail(`${name}() needs an object`, e.pos), 'copy', { ...e, args: e.args.slice(1) }, scope);
        }
        return fail(`Unknown function '${name}'`, e.pos);
      }
    } else {
      const user = scope.lookupFunc(name);
      if (user) {
        return this.userCall(user, name, e, scope);
      }
    }
    const points = POINT_FORMS[name];
    if (points && e.args[0] && this.isPoint(e.args[0], scope)) {
      return this.builtinCall(points, FUNCTIONS[points], e, scope);
    }
    const special = this.special(name, e, scope);
    if (special) {
      return special;
    }
    const resolved = this.resolve(name);
    // `box.all.copy()`: a method on the array a built-in variable holds.
    if (!resolved && e.callee.kind === 'member' && dotted(e.callee.object)?.endsWith('.all')) {
      return this.method(e.callee.object, e.callee.name, e, scope);
    }
    if (!resolved) {
      return fail(scope.lookup(name) ? `'${name}' is not a function` : `Unknown function '${name}'`, e.pos);
    }
    return this.builtinCall(resolved, FUNCTIONS[resolved], e, scope);
  }

  // Whether an argument is visibly a chart.point: made by chart.point.*, or a variable first set from one.
  private isPoint(e: Expr, scope: Scope): boolean {
    if (e.kind === 'call') {
      return dotted(e.callee)?.startsWith('chart.point.') ?? false;
    }
    if (e.kind !== 'ident') {
      return false;
    }
    const b = scope.lookup(e.name);
    return b?.kind === 'slot' && !!b.expr && this.isPoint(b.expr, scope);
  }

  private resolve(name: string): string | null {
    if (FUNCTIONS[name]) {
      return name;
    }
    if (name.includes('.')) {
      return null;
    }
    const alias = V4_ALIASES[name] ?? (FUNCTIONS[`math.${name}`] ? `math.${name}` : FUNCTIONS[`ta.${name}`] ? `ta.${name}` : null);
    return alias;
  }

  // `x.f(…)` on a built-in type is `array.f(x, …)`, `line.f(x, …)` and so on, picked by what x holds when it runs.
  // The receiver is evaluated once and handed to the call, as in `lines.shift().delete()`.
  private method(object: Expr, method: string, e: CallExpr, scope: Scope): Fn {
    const kinds = METHOD_NAMESPACES.filter((ns) => FUNCTIONS[`${ns}.${method}`]);
    const user = this.methods.get(method) ?? [];
    if (kinds.length === 0 && user.length === 0 && method !== 'copy') {
      return fail(`Unknown method '.${method}()'`, e.pos);
    }
    const receiver = this.expr(object, scope);
    let current: unknown = NA;
    const selfFn: Fn = () => current;
    const self: Expr = { kind: 'compiled', pos: e.pos, fn: selfFn };
    const setCurrent = (v: unknown) => {
      current = v;
    };
    const args = { ...e, args: [self, ...e.args] };
    const calls = new Map<string, Fn>();
    for (const m of user) {
      calls.set(m.receiver, this.userCall(m.fn, method, args, scope));
    }
    // A namespace whose function doesn't take these arguments can't be the one meant: `t.clear(0, 0)` is a table's.
    // One whose argument count can't fit is passed over before its arguments are compiled.
    let mismatch: string | null = null;
    for (const ns of kinds) {
      if (calls.has(ns)) {
        continue;
      }
      const b = FUNCTIONS[`${ns}.${method}`];
      if (!fits(b, args)) {
        mismatch ??= ns;
        continue;
      }
      try {
        calls.set(ns, this.builtinCall(`${ns}.${method}`, b, args, scope));
      } catch (err) {
        if (!(err instanceof PineSyntaxError)) {
          throw err;
        }
        mismatch ??= ns;
      }
    }
    if (calls.size === 0 && mismatch) {
      this.builtinCall(`${mismatch}.${method}`, FUNCTIONS[`${mismatch}.${method}`], args, scope);
    }
    const fallback = calls.values().next().value;
    const { rt } = this;
    // With one candidate every receiver ends up calling it, so its kind needn't be worked out on each call.
    // The receiver is held in a variable the call's own code reads; closures that aren't generated read `current`.
    const emitCall = (g: Gen, value: string, call: Fn) => {
      g.bound.set(selfFn, value);
      const out = g.block(call);
      g.bound.delete(selfFn);
      return out;
    };
    if (calls.size === 1 && method !== 'copy') {
      const only = fallback!;
      const fn: Fn = (f) => {
        const value = receiver(f);
        if (isNa(value)) {
          return NA;
        }
        current = value;
        return only(f);
      };
      return this.emits(fn, (g) => {
        const value = g.value(receiver);
        const out = g.tmp();
        g.line(`let ${out} = NaN;\nif (!isNa(${value})) {\n${g.ref(setCurrent)}(${value});`);
        const call = emitCall(g, value, only);
        g.line(`${call.code}\n${out} = ${call.value};\n}`);
        return out;
      });
    }
    const copyObject = (value: PineObject) => new PineObject(rt, value.type, { ...value.fields });
    const rest = (f: Frame, value: unknown) => {
      const call = typeof value === 'number' ? (calls.get('int') ?? calls.get('float')) : undefined;
      if (call) {
        return call(f);
      }
      if (method === 'copy' && value instanceof PineObject) {
        return copyObject(value);
      }
      if (!fallback) {
        throw runtimeError(`No method '.${method}()' for this value`, e.pos);
      }
      return fallback(f);
    };
    const fn: Fn = (f) => {
      const value = receiver(f);
      if (isNa(value)) {
        return NA;
      }
      current = value;
      const call = calls.get(receiverKind(value));
      return call ? call(f) : rest(f, value);
    };
    return this.emits(fn, (g) => {
      const value = g.value(receiver);
      const out = g.tmp();
      g.line(`let ${out} = NaN;\nif (!isNa(${value})) {\n${g.ref(setCurrent)}(${value});`);
      const branches = [...calls].map(([k, call]) => {
        const branch = emitCall(g, value, call);
        return `if (${isKind(g, value, k)}) {\n${branch.code}\n${out} = ${branch.value};\n}`;
      });
      const number = calls.get('int') ?? calls.get('float');
      const others: string[] = [];
      if (number) {
        const branch = emitCall(g, value, number);
        others.push(`if (typeof ${value} === "number") {\n${branch.code}\n${out} = ${branch.value};\n}`);
      }
      if (method === 'copy') {
        others.push(`if (${value} instanceof PineObject) {\n${out} = ${g.ref(copyObject)}(${value});\n}`);
      }
      if (fallback) {
        const branch = emitCall(g, value, fallback);
        others.push(`{\n${branch.code}\n${out} = ${branch.value};\n}`);
      } else {
        others.push(`{\nthrow runtimeError(${g.ref(`No method '.${method}()' for this value`)}, ${g.ref(e.pos)});\n}`);
      }
      g.line(`${[...branches, ...others].join(' else ')}\n}`);
      return out;
    });
  }

  private bind(name: string, params: string[], e: CallExpr, scope: Scope, variadic = false): Args {
    if (!variadic && e.args.length > params.length) {
      fail(`${name}() takes at most ${params.length} arguments`, e.pos);
    }
    const exprs: (Expr | null)[] = e.args.slice();
    while (exprs.length < params.length) {
      exprs.push(null);
    }
    for (const n of e.named) {
      const k = params.indexOf(n.name);
      if (k < 0) {
        this.warn(`Argument '${n.name}' of ${name}() is ignored`, n.pos);
        continue;
      }
      if (exprs[k]) {
        fail(`Argument '${n.name}' of ${name}() is given twice`, n.pos);
      }
      exprs[k] = n.value;
    }
    return { exprs, fns: exprs.map((x) => (x ? this.expr(x, scope) : null)) };
  }

  private userCall(fn: UserFunc, name: string, e: CallExpr, scope: Scope): Fn {
    const { fns } = this.bind(name, fn.params, e, scope);
    const args = fns.map((a, k) => a ?? fn.defaults[k] ?? fail(`Missing argument '${fn.params[k]}' for ${name}()`, e.pos));
    const site = scope.layout.sites++;
    const n = args.length;
    const buf = new Array<unknown>(n);
    const { rt } = this;
    const { layout, body } = fn;
    const call: Fn = (f) => {
      for (let k = 0; k < n; k++) {
        buf[k] = args[k](f);
      }
      let child = f.sites[site] as Frame | undefined;
      if (child === undefined) {
        f.sites[site] = child = new Frame(layout, f.root);
      }
      child.enter(rt);
      for (let k = 0; k < n; k++) {
        child.vals[k] = buf[k];
      }
      return body(child);
    };
    return this.emits(call, (g) => {
      const values = args.map((a) => g.value(a));
      const child = g.tmp();
      g.line(`let ${child} = S[${site}];\nif (${child} === undefined) { S[${site}] = ${child} = new Frame(${g.ref(layout)}, f.root); }`);
      g.line(`${child}.enter(R);`);
      values.forEach((v, k) => g.line(`${child}.vals[${k}] = ${v};`));
      return `${g.ref(body)}(${child})`;
    });
  }

  private builtinCall(name: string, b: Builtin, e: CallExpr, scope: Scope): Fn {
    const { fns } = this.bind(name, b.params, e, scope, b.variadic);
    if (!fits(b, e)) {
      const missing = b.params[fns.findIndex((a) => a === null)] ?? b.params[0];
      fail(`Missing argument '${missing}' for ${name}()`, e.pos);
    }
    const n = fns.length;
    const defaults = b.defaults ?? [];
    const buf = new Array<unknown>(n);
    const { rt } = this;
    const pos = e.pos;
    const fill = (f: Frame) => {
      for (let k = 0; k < n; k++) {
        const a = fns[k];
        buf[k] = a === null ? defaults[k] : a(f);
      }
    };
    const emitArgs = (g: Gen) => {
      const B = g.ref(buf);
      const values = fns.map((a, k) => (a === null ? (literal(defaults[k]) ?? g.ref(defaults[k])) : g.value(a)));
      values.forEach((v, k) => g.line(`${B}[${k}] = ${v};`));
      return B;
    };
    if (b.pure) {
      const pure = b.pure;
      const fn: Fn = (f) => {
        fill(f);
        try {
          return pure(buf, rt);
        } catch (err) {
          throw locate(err, pos);
        }
      };
      const inline = INLINE_MATH[name];
      this.emits(fn, (g) => {
        if (inline && fns.length === inline.length && fns.every((a) => a !== null)) {
          return inline(...fns.map((a) => `num(${g.value(a!)})`));
        }
        const B = emitArgs(g);
        const out = g.tmp();
        g.line(`let ${out};\ntry {\n${out} = ${g.ref(pure)}(${B}, R);\n} catch (err) {\nthrow locate(err, ${g.ref(pos)});\n}`);
        return out;
      });
      // A date string is the same instant on every chart, so `timestamp("2024-01-01")` is a constant, as inputs need.
      const date = name === 'timestamp' && fns.filter((a) => a !== null).length === 1;
      if ((FOLDABLE.test(name) || date) && fns.every((a) => a === null || this.isConst(a))) {
        try {
          return this.konst(fn(null as unknown as Frame));
        } catch (err) {
          if (err instanceof PineRuntimeError) {
            fail(err.message, pos);
          }
          throw err;
        }
      }
      return fn;
    }
    const site = scope.layout.sites++;
    const create = b.create!;
    const call = b.call! as (a: unknown[], rt: Runtime, s: object) => unknown;
    const fn: Fn = (f) => {
      fill(f);
      let s = f.sites[site] as object | undefined;
      if (s === undefined) {
        f.sites[site] = s = create();
      }
      return call(buf, rt, s);
    };
    return this.emits(fn, (g) => {
      const B = emitArgs(g);
      return `${g.ref(call)}(${B}, R, ${siteState(g, site, create)})`;
    });
  }

  private constArg(fn: Fn | null): unknown {
    return fn !== null && this.consts.has(fn) ? this.consts.get(fn) : undefined;
  }

  private constString(fn: Fn | null, fallback: string): string {
    const v = this.constArg(fn);
    return typeof v === 'string' ? v : fallback;
  }

  private constNumber(fn: Fn | null): number | undefined {
    const v = this.constArg(fn);
    return typeof v === 'number' && !Number.isNaN(v) ? v : undefined;
  }

  private hidden(fn: Fn | null) {
    return HIDDEN_DISPLAYS.has(this.constArg(fn) as string);
  }

  private colorHint(e: Expr | null, scope: Scope): string | undefined {
    if (!e) {
      return undefined;
    }
    switch (e.kind) {
      case 'color':
        return e.value;
      case 'member': {
        const v = this.valueOf(dotted(e) ?? '');
        return v && typeof v.value === 'string' ? v.value : undefined;
      }
      case 'ternary':
        return this.colorHint(e.then, scope) ?? this.colorHint(e.else, scope);
      case 'call': {
        if (dotted(e.callee)?.startsWith('color.')) {
          const fn = this.expr(e, scope);
          const v = this.constArg(fn);
          if (typeof v === 'string') {
            return v;
          }
        }
        return e.args.map((a) => this.colorHint(a, scope)).find((c) => c !== undefined);
      }
      case 'ident': {
        const b = scope.lookup(e.name);
        if (b?.kind !== 'slot') {
          return undefined;
        }
        return typeof b.value?.v === 'string' ? b.value.v : this.colorHint(b.expr ?? null, scope);
      }
      default:
        return undefined;
    }
  }

  private special(name: string, e: CallExpr, scope: Scope): Fn | null {
    switch (name) {
      case 'indicator':
      case 'study':
        return this.declaration(name, e, scope);
      case 'strategy':
        return this.declaration(name, e, scope);
      case 'library':
        return this.declaration(name, e, scope);
      case 'security':
      case 'request.security':
        return this.security(e, scope);
      case 'request.security_lower_tf':
        return this.lowerSecurity(e, scope);
      case 'heikinashi':
      case 'ticker.heikinashi': {
        const { fns } = this.bind(name, ['symbol'], e, scope);
        const symbol = fns[0] ?? fail(`Missing argument 'symbol' for ${name}()`, e.pos);
        return (f) => HEIKIN_ASHI + toText(symbol(f));
      }
      case 'plot':
        return this.plot(e, scope);
      case 'plotshape':
      case 'plotchar':
        return this.plotshape(name, e, scope);
      case 'plotarrow':
        return this.plotarrow(e, scope);
      case 'hline':
        return this.hline(e, scope);
      case 'fill':
        return this.fill(e, scope);
      case 'alertcondition':
        return this.alertcondition(e, scope);
      case 'barcolor':
      case 'bgcolor':
        return this.paint(name, e, scope);
      case 'plotcandle':
      case 'plotbar':
        this.warn(`${name}() isn’t drawn yet; it is ignored`, e.pos);
        return () => NA;
      case 'alert':
        this.warn('alert() is ignored; use alertcondition() to define alerts', e.pos);
        return () => NA;
      case 'max_bars_back':
        return () => NA;
      case 'iff': {
        if (e.args.length !== 3) {
          fail('iff() takes 3 arguments', e.pos);
        }
        const [c, t, el] = e.args.map((a) => this.expr(a, scope));
        return (f) => (truthy(c(f)) ? t(f) : el(f));
      }
      case 'input':
        return this.input(name, e, scope);
      default:
    }
    if (name.startsWith('input.')) {
      return this.input(name, e, scope);
    }
    const ns = name.includes('.') ? name.slice(0, name.indexOf('.')) : '';
    if (ns === 'request' || ns === 'ticker') {
      return fail(`${name}() isn’t supported; request.security() and request.security_lower_tf() are`, e.pos);
    }
    if (ns === 'polyline' || ns === 'linefill' || (ns === 'chart' && !FUNCTIONS[name])) {
      this.warn(`${ns}.* isn’t drawn yet; those calls are ignored`, e.pos);
      return () => NA;
    }
    if (ns === 'log') {
      return () => NA;
    }
    return null;
  }

  private declaration(name: string, e: CallExpr, scope: Scope): Fn {
    this.globalOnly(name, scope, e.pos);
    if (this.declared) {
      fail('The script declares itself more than once', e.pos);
    }
    this.declared = true;
    if (name === 'library') {
      const { fns } = this.bind(name, LIBRARY_PARAMS, e, scope);
      const title = this.constArg(fns[0]);
      this.program.title = typeof title === 'string' ? title : fail('library() needs a constant title', e.pos);
      this.program.library = true;
      return () => NA;
    }
    const params = name === 'study' ? STUDY_PARAMS : name === 'strategy' ? STRATEGY_PARAMS : INDICATOR_PARAMS;
    const { fns } = this.bind(name, params, e, scope);
    const arg = (key: string) => this.constArg(fns[params.indexOf(key)] ?? null);
    const title = this.constArg(fns[0]);
    if (typeof title !== 'string') {
      fail(`${name}() needs a constant title`, e.pos);
    }
    this.program.title = title as string;
    const short = this.constArg(fns[1]);
    if (typeof short === 'string' && short) {
      this.program.shortTitle = short;
    }
    this.program.overlay = this.constArg(fns[2]) === true;
    const tf = arg(name === 'study' ? 'resolution' : 'timeframe');
    if (typeof tf === 'string' && tf !== '') {
      fail('Running on another timeframe isn’t supported', e.pos);
    }
    for (const [kind, key] of [['line', 'max_lines_count'], ['label', 'max_labels_count'], ['box', 'max_boxes_count']] as const) {
      const limit = arg(key);
      if (typeof limit === 'number') {
        this.rt.drawingLimits[kind] = Math.max(1, Math.min(500, Math.trunc(limit)));
      }
    }
    if (name === 'strategy') {
      this.program.strategy = this.strategyConfig(arg);
    }
    return () => NA;
  }

  private strategyConfig(arg: (key: string) => unknown): StrategyConfig {
    const number = (key: string, fallback: number) => {
      const v = arg(key);
      return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
    };
    const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
      const v = arg(key);
      return (allowed as readonly unknown[]).includes(v) ? (v as T) : fallback;
    };
    const d = DEFAULT_STRATEGY;
    return {
      initialCapital: number('initial_capital', d.initialCapital),
      qtyType: pick('default_qty_type', ['fixed', 'percent_of_equity', 'cash'] as const, d.qtyType),
      qtyValue: number('default_qty_value', d.qtyValue),
      pyramiding: number('pyramiding', d.pyramiding),
      commissionType: pick('commission_type', ['percent', 'cash_per_contract', 'cash_per_order'] as const, d.commissionType),
      commissionValue: number('commission_value', d.commissionValue),
      slippage: number('slippage', d.slippage),
      processOnClose: arg('process_orders_on_close') === true,
      riskFreeRate: number('risk_free_rate', d.riskFreeRate),
    };
  }

  private nextTitle(base: string) {
    const used = new Set(this.program.series.map((s) => s.label));
    if (!used.has(base)) {
      return base;
    }
    let k = 2;
    while (used.has(`${base} ${k}`)) {
      k++;
    }
    return `${base} ${k}`;
  }

  private plot(e: CallExpr, scope: Scope): Fn {
    this.globalOnly('plot', scope, e.pos);
    const { fns, exprs } = this.bind('plot', PLOT_PARAMS, e, scope);
    const series = fns[0] ?? fail('Missing argument \'series\' for plot()', e.pos);
    const index = this.program.series.length;
    const style: SeriesStyle = { label: this.nextTitle(this.constString(fns[1], '') || 'Plot'), color: DEFAULT_COLOR };
    const styleName = this.constArg(fns[4]);
    if (typeof styleName === 'string') {
      if (!PLOT_STYLES[styleName]) {
        this.warn(`${styleName} is drawn as a line`, e.pos);
      }
      Object.assign(style, PLOT_STYLES[styleName] ?? {});
    }
    const base = this.constNumber(fns[6]);
    if (base) {
      style.base = base;
    }
    const offset = this.constNumber(fns[7]);
    if (offset) {
      style.offset = Math.trunc(offset);
    } else if (fns[7] && !this.isConst(fns[7])) {
      this.program.offsets.set(index, fns[7]);
    }
    if (this.hidden(fns[11])) {
      style.hidden = true;
    }
    const width = this.constNumber(fns[3]);
    // A zero-width plot draws nothing but still anchors fills, a common way to shade against a hidden level.
    if (width === 0) {
      style.hidden = true;
    } else if (width !== undefined && width > 1) {
      style.width = width;
    }
    const transp = this.constNumber(fns[16]);
    const tint = (c: unknown) => (transp === undefined ? c : withTransparency(c, transp));
    this.program.series.push(style);
    const { rt } = this;
    let fn: Fn;
    const color = fns[2];
    if (color === null || this.isConst(color)) {
      const c = color === null ? DEFAULT_COLOR : this.consts.get(color);
      if (isNa(c)) {
        style.hidden = true;
      } else {
        style.color = tint(c) as string;
      }
      fn = this.applies([series], (v) => {
        rt.values[index] = num(v);
        return NA;
      });
    } else {
      style.color = (tint(this.colorHint(exprs[2], scope) ?? DEFAULT_COLOR) as string);
      this.program.dynamicColors = true;
      fn = this.applies([series, color], (v, c) => {
        if (typeof c === 'string') {
          rt.values[index] = num(v);
          rt.colors[index] = (transp === undefined ? c : withTransparency(c, transp)) as string;
        }
        return NA;
      });
    }
    this.handles.set(fn, exprs[0]?.kind === 'ident' ? { kind: 'plot', index, source: exprs[0].name } : { kind: 'plot', index });
    return fn;
  }

  private markerColor(fn: Fn | null, fallback: string, transp: number | undefined): Fn {
    if (fn === null) {
      return this.konst(fallback);
    }
    if (transp === undefined) {
      return fn;
    }
    return this.applies([fn], (c) => withTransparency(c, transp));
  }

  // Markers carry their own offset per bar, so unlike plot() lines (whose offset is fixed once the inputs are) they
  // can follow a series offset.
  private markerBack(offset: Fn | null): Fn {
    if (offset === null) {
      return this.konst(0);
    }
    return this.applies([offset], (o) => {
      const v = Math.trunc(num(o));
      return Number.isNaN(v) ? 0 : 0 - v;
    });
  }

  // Lists a shape plot for the settings, and says whether it is drawn.
  private shape(title: Fn | null, fallback: string) {
    const label = this.constString(title, '') || fallback;
    const key = uniqueKey(this.shapeNames, SHAPE_KEY + (inputKey(label) || 'shape').slice(0, 18));
    this.program.shapes.push({ key, label });
    return !this.given?.hidden?.has(key);
  }

  private plotshape(name: 'plotshape' | 'plotchar', e: CallExpr, scope: Scope): Fn {
    this.globalOnly(name, scope, e.pos);
    const { fns } = this.bind(name, name === 'plotshape' ? SHAPE_PARAMS : CHAR_PARAMS, e, scope);
    const series = fns[0] ?? fail(`Missing argument 'series' for ${name}()`, e.pos);
    if (this.hidden(fns[11]) || !this.shape(fns[1], name === 'plotshape' ? 'Shapes' : 'Chars')) {
      return () => NA;
    }
    const shape = name === 'plotshape' ? this.constString(fns[2], 'shape.xcross') : '';
    const location = this.constString(fns[3], 'location.abovebar');
    const color = this.markerColor(fns[4], DEFAULT_COLOR, this.constNumber(fns[15]));
    const back = this.markerBack(fns[5]);
    const text = fns[6] ?? (name === 'plotchar' ? this.konst(this.constString(fns[2], '★')) : null);
    const up = UP_SHAPES.has(shape);
    const absolute = location === 'location.absolute';
    const dot = absolute && shape === 'shape.circle';
    const below = location === 'location.belowbar' || location === 'location.bottom';
    const away = !absolute && shape === (below ? 'shape.triangledown' : 'shape.triangleup');
    const { rt } = this;
    const shown = (v: unknown) => (absolute ? !isNa(v) : truthy(v));
    const mark = (v: unknown, c: string, t: unknown, b: unknown) => {
      const marker = {
        price: absolute ? num(v) : below ? rt.bar.low : rt.bar.high,
        position: (absolute ? up : below) ? ('below' as const) : ('above' as const),
        color: c,
      };
      rt.mark(Object.assign(marker, b ? { back: b as number } : {}, dot ? { dot } : {}, away ? { away } : {}, typeof t === 'string' && t !== '' ? { text: t } : {}));
      return NA;
    };
    // The colour, text and offset are worked out only for a bar that shows a marker, and the text and offset only once
    // the colour is one.
    return this.emits(
      (f) => {
        const v = series(f);
        if (!shown(v)) {
          return NA;
        }
        const c = color(f);
        return typeof c === 'string' ? mark(v, c, text?.(f), back(f)) : NA;
      },
      (g) => {
        const v = g.value(series);
        g.line(`if (${g.ref(shown)}(${v})) {`);
        const c = g.block(color);
        g.line(`${c.code}\nif (typeof ${c.value} === "string") {`);
        const t = text ? g.block(text) : { code: '', value: 'NaN' };
        const b = g.block(back);
        g.line(`${t.code}\n${b.code}\n${g.ref(mark)}(${v}, ${c.value}, ${t.value}, ${b.value});\n}\n}`);
        return 'NaN';
      },
    );
  }

  private plotarrow(e: CallExpr, scope: Scope): Fn {
    this.globalOnly('plotarrow', scope, e.pos);
    const { fns } = this.bind('plotarrow', ARROW_PARAMS, e, scope);
    const series = fns[0] ?? fail('Missing argument \'series\' for plotarrow()', e.pos);
    if (this.hidden(fns[9]) || !this.shape(fns[1], 'Arrows')) {
      return () => NA;
    }
    const transp = this.constNumber(fns[13]);
    const up = this.markerColor(fns[2], PALETTE.green, transp);
    const down = this.markerColor(fns[3], PALETTE.red, transp);
    const back = this.markerBack(fns[4]);
    const { rt } = this;
    return (f) => {
      const v = num(series(f));
      if (!(v > 0 || v < 0)) {
        return NA;
      }
      const c = v > 0 ? up(f) : down(f);
      if (typeof c !== 'string') {
        return NA;
      }
      const marker = { price: v > 0 ? rt.bar.low : rt.bar.high, position: v > 0 ? ('below' as const) : ('above' as const), color: c };
      const b = back(f) as number;
      rt.mark(b ? { ...marker, back: b } : marker);
      return NA;
    };
  }

  private hline(e: CallExpr, scope: Scope): Fn {
    this.globalOnly('hline', scope, e.pos);
    const { fns } = this.bind('hline', HLINE_PARAMS, e, scope);
    const price = fns[0] ?? fail('Missing argument \'price\' for hline()', e.pos);
    const hidden = this.hidden(fns[6]);
    const fn = () => NA;
    if (this.isConst(price)) {
      const p = num(this.consts.get(price));
      if (!hidden && !Number.isNaN(p)) {
        this.program.levels.push(p);
      }
      this.handles.set(fn, { kind: 'hline', price: p, index: null });
      return fn;
    }
    const index = this.program.series.length;
    const c = this.constArg(fns[2]);
    this.program.series.push({
      label: this.nextTitle(this.constString(fns[1], 'Level')),
      color: typeof c === 'string' ? c : PALETTE.gray,
      hidden: hidden || undefined,
    });
    const { rt } = this;
    const dynamic = this.applies([price], (p) => {
      rt.values[index] = num(p);
      return NA;
    });
    this.handles.set(dynamic, { kind: 'hline', price: NaN, index });
    return dynamic;
  }

  private levelSeries(h: Extract<Handle, { kind: 'hline' }>) {
    if (h.index !== null) {
      return h.index;
    }
    const index = this.program.series.length;
    this.program.series.push({ label: this.nextTitle('Level'), color: PALETTE.gray, hidden: true });
    const { rt } = this;
    const price = h.price;
    this.extras.push(() => (rt.values[index] = price));
    h.index = index;
    return index;
  }

  private fill(e: CallExpr, scope: Scope): Fn {
    this.globalOnly('fill', scope, e.pos);
    const gradient = e.args.length >= 6 || e.named.some((n) => n.name === 'top_value' || n.name === 'top_color');
    const { fns, exprs } = this.bind('fill', gradient ? GRADIENT_FILL_PARAMS : FILL_PARAMS, e, scope);
    const [ha, hb] = [fns[0], fns[1]].map((fn) => (fn ? this.handles.get(fn) : undefined) ?? fail('fill() needs two plots or two hlines', e.pos));
    const [a, b] = [ha, hb].map((h) => (h.kind === 'plot' ? h.index : this.levelSeries(h)));
    if (gradient) {
      return this.gradientFill(a, b, fns);
    }
    const hidden = this.hidden(fns[6]);
    const colorFn = fns[2];
    let color: unknown;
    let colorBelow: unknown;
    let perBar: Fn | null = null;
    if (colorFn === null) {
      color = withTransparency(DEFAULT_COLOR, 80);
    } else if (this.isConst(colorFn)) {
      color = this.consts.get(colorFn);
    } else {
      const split = this.splitFill(exprs[2]!, ha, hb, scope);
      if (split) {
        [color, colorBelow] = split;
      } else {
        color = this.colorHint(exprs[2], scope) ?? DEFAULT_COLOR;
        perBar = colorFn;
      }
    }
    // v4 fills were 90% transparent unless told otherwise; v5 dropped `transp` and uses the colour as given.
    const transp = this.constNumber(fns[7]) ?? (this.version < 5 && colorFn !== null ? 90 : undefined);
    if (transp !== undefined) {
      color = withTransparency(color, transp);
      if (colorBelow !== undefined) {
        colorBelow = withTransparency(colorBelow, transp);
      }
    }
    let paint: Fn | null = null;
    if (!hidden && typeof color === 'string' && parseColor(color)) {
      const fill: Fill = { a, b, color };
      if (typeof colorBelow === 'string' && parseColor(colorBelow)) {
        fill.colorBelow = colorBelow;
      }
      if (perBar) {
        paint = this.fillColors(fill, perBar, transp);
      }
      this.program.fills.push(fill);
    }
    return this.applies(paint ? [fns[0]!, fns[1]!, paint] : [fns[0]!, fns[1]!], () => NA);
  }

  // A gradient fill shades from one price and colour to another on every bar; two hidden series carry the ends. An
  // end without a colour fades the other end out, as on TradingView.
  private gradientFill(a: number, b: number, fns: (Fn | null)[]): Fn {
    const plots = [fns[0]!, fns[1]!];
    const ends = [fns[2], fns[3], fns[4], fns[5]];
    if (this.hidden(fns[7]) || ends.some((fn) => fn === null)) {
      return this.applies(plots, () => NA);
    }
    const from = this.program.series.length;
    for (const end of ['top', 'bottom']) {
      this.program.series.push({ label: this.nextTitle(`Fill ${end}`), color: DEFAULT_COLOR, hidden: true });
    }
    this.program.dynamicColors = true;
    this.program.fills.push({ a, b, color: DEFAULT_COLOR, gradient: [from, from + 1] });
    const { rt } = this;
    const clear = (c: string) => withTransparency(c, 100) as string;
    const paint = this.applies(ends as Fn[], (top, bottom, topColor, bottomColor) => {
      const [upper, lower] = [topColor, bottomColor].map((c) => (parseColor(c) ? (c as string) : undefined));
      if (upper ?? lower) {
        rt.values[from] = num(top);
        rt.values[from + 1] = num(bottom);
        rt.colors[from] = upper ?? clear(lower!);
        rt.colors[from + 1] = lower ?? clear(upper!);
      }
      return NA;
    });
    return this.applies([...plots, paint], () => NA);
  }

  // barcolor() recolours the price bars and bgcolor() shades the pane, bar by bar, through hidden colour series.
  private paint(name: 'barcolor' | 'bgcolor', e: CallExpr, scope: Scope): Fn {
    this.globalOnly(name, scope, e.pos);
    const params = name === 'barcolor' ? BARCOLOR_PARAMS : this.version < 5 ? V4_BGCOLOR_PARAMS : BGCOLOR_PARAMS;
    const { fns } = this.bind(name, params, e, scope);
    const color = fns[0] ?? fail(`Missing argument 'color' for ${name}()`, e.pos);
    if (this.hidden(fns[params.indexOf('display')])) {
      return () => NA;
    }
    // v4 backgrounds were 90% transparent unless told otherwise.
    const at = params.indexOf('transp');
    const transp = at < 0 ? undefined : (this.constNumber(fns[at]) ?? (name === 'bgcolor' ? 90 : undefined));
    const index = this.program.series.length;
    const label = name === 'barcolor' ? 'Bar colour' : 'Background';
    this.program.series.push({ label: this.nextTitle(label), color: DEFAULT_COLOR, hidden: true });
    this.program.dynamicColors = true;
    if (name === 'barcolor') {
      this.program.barColors = index;
    } else {
      this.program.backgrounds.push(index);
    }
    const { rt } = this;
    return this.applies([color], (c) => {
      if (typeof c === 'string') {
        rt.colors[index] = (transp === undefined ? c : withTransparency(c, transp)) as string;
      }
      return NA;
    });
  }

  // A fill whose colour changes bar by bar keeps its colours in a hidden series the chart reads them from.
  private fillColors(fill: Fill, color: Fn, transp: number | undefined): Fn {
    const index = this.program.series.length;
    this.program.series.push({ label: this.nextTitle('Fill colour'), color: fill.color, hidden: true });
    this.program.dynamicColors = true;
    fill.colors = index;
    const { rt } = this;
    return this.applies([color], (c) => {
      if (typeof c === 'string') {
        rt.colors[index] = (transp === undefined ? c : withTransparency(c, transp)) as string;
      }
      return NA;
    });
  }

  // `fill(p1, p2, color = x > y ? up : down)` where x and y are what p1 and p2 plot is the one per-bar fill
  // colouring the chart can draw: one colour while the first line is on top, another while it is below.
  private splitFill(e: Expr, a: Handle, b: Handle, scope: Scope): [string, string] | null {
    if (e.kind !== 'ternary' || e.cond.kind !== 'binary' || a.kind !== 'plot' || b.kind !== 'plot') {
      return null;
    }
    const { op, left, right } = e.cond;
    if (left.kind !== 'ident' || right.kind !== 'ident' || !['<', '>', '<=', '>='].includes(op)) {
      return null;
    }
    const above = this.constArg(this.expr(e.then, scope));
    const below = this.constArg(this.expr(e.else, scope));
    if (typeof above !== 'string' || typeof below !== 'string') {
      return null;
    }
    const greater = op === '>' || op === '>=';
    if (left.name === a.source && right.name === b.source) {
      return greater ? [above, below] : [below, above];
    }
    if (left.name === b.source && right.name === a.source) {
      return greater ? [below, above] : [above, below];
    }
    return null;
  }

  // This chart's symbol on its own timeframe is read directly, with Heikin Ashi candles built bar by bar. A higher
  // timeframe or another symbol is answered by a second run of the script on those bars, which records what this call
  // returns there. A lower timeframe gives na, so the rest of the script still runs.
  private security(e: CallExpr, scope: Scope): Fn {
    const { fns, exprs } = this.bind('security', SECURITY_PARAMS, e, scope);
    const [symbol, timeframe, expression] = fns;
    if (!symbol || !timeframe || !expression) {
      return fail('security() needs a symbol, a timeframe and an expression', e.pos);
    }
    const read = exprs[2];
    const price = read?.kind === 'ident' && HEIKIN_ASHI_PRICES.has(read.name) ? read.name : null;
    const lookahead = this.constString(fns[4], '') === 'barmerge.lookahead_on';
    const gaps = this.constString(fns[3], '') === 'barmerge.gaps_on';
    const site = scope.layout.sites++;
    const call = this.program.securities++;
    const { rt } = this;
    let mine: Timeframe | null | undefined;
    const owned = new Map<string, boolean>();
    const own = (tf: unknown) => {
      if (isNa(tf) || tf === '') {
        return true;
      }
      const text = toText(tf);
      let result = owned.get(text);
      if (result === undefined) {
        mine ??= parseTimeframe(timeframePeriod(rt.ctx.intervalMs));
        const theirs = parseTimeframe(text);
        result = !!mine && !!theirs && sameTimeframe(mine, theirs);
        owned.set(text, result);
      }
      return result;
    };
    return (f) => {
      const tf = timeframe(f);
      let sym = symbol(f);
      if (rt.symbol !== '' && sym === rt.symbol) {
        sym = '';
      }
      const chartSymbol = isNa(sym) || sym === '' || sym === HEIKIN_ASHI;
      if (!chartSymbol) {
        const text = toText(sym);
        if (text.startsWith(HEIKIN_ASHI) || !rt.otherSymbol) {
          return NA;
        }
        return rt.otherSymbol(call, text, own(tf) ? '' : toText(tf), lookahead, gaps);
      }
      if (!own(tf)) {
        return rt.higherTimeframe ? rt.higherTimeframe(call, toText(tf), lookahead, gaps) : NA;
      }
      const value = this.ownTimeframe(f, sym, price, site, expression);
      rt.secured[call] = value;
      return value;
    };
  }

  // An array of the expression's value on each bar of a shorter timeframe inside the chart's bar, from a run of the
  // script on those bars. Only a timeframe fixed at compile time is known up front (def.intrabars); others are found
  // while running.
  private lowerSecurity(e: CallExpr, scope: Scope): Fn {
    const { fns, exprs } = this.bind('security_lower_tf', LOWER_SECURITY_PARAMS, e, scope);
    const [symbol, timeframe, expression] = fns;
    if (!symbol || !timeframe || !expression) {
      return fail('request.security_lower_tf() needs a symbol, a timeframe and an expression', e.pos);
    }
    const held = exprs[1]?.kind === 'ident' ? scope.lookup(exprs[1].name) : undefined;
    const fixed = this.constArg(timeframe) ?? this.inputDefaults.get(timeframe) ?? (held?.kind === 'slot' ? held.inputDefault : undefined);
    const named = this.constArg(symbol);
    if (typeof fixed === 'string' && parseTimeframe(fixed) && !(typeof named === 'string' && named !== '')) {
      this.program.intrabars.add(fixed);
    }
    const tuple = this.tupleLength(exprs[2], scope);
    const call = this.program.securities++;
    const { rt } = this;
    const empty = () => (tuple ? Array.from({ length: tuple }, () => new PineArray(rt, [])) : new PineArray(rt, []));
    const wrap = (value: unknown) =>
      tuple ? (value as unknown[]).map((v) => new PineArray(rt, [v])) : new PineArray(rt, [value]);
    return (f) => {
      let sym = symbol(f);
      if (rt.symbol !== '' && sym === rt.symbol) {
        sym = '';
      }
      const other = isNa(sym) || sym === '' ? '' : toText(sym);
      // On the shorter timeframe's own run the timeframe isn't asked again: a script that picks it from the chart's
      // would pick another there.
      const tf = rt.intrabarRun ? '' : toText(timeframe(f));
      const frame = tf === '' ? null : parseTimeframe(tf);
      if (other && (!frame || frame.ms >= rt.ctx.intervalMs)) {
        // Another symbol at the chart's timeframe or a longer one: its one value for the chart bar, as an array.
        const value = rt.otherSymbol ? rt.otherSymbol(call, other, '', false, true) : NA;
        return isNa(value) ? empty() : wrap(value);
      }
      if (!frame || frame.ms >= rt.ctx.intervalMs) {
        const value = expression(f);
        rt.secured[call] = value;
        return wrap(value);
      }
      const values = rt.lowerTimeframe ? rt.lowerTimeframe(call, tf, other) : [];
      // A tuple of values per intrabar comes back as a tuple of arrays, one per element.
      return tuple ? Array.from({ length: tuple }, (_, k) => new PineArray(rt, values.map((v) => (v as unknown[])[k]))) : new PineArray(rt, values);
    };
  }

  private tupleLength(e: Expr | null | undefined, scope: Scope) {
    if (e?.kind === 'tuple') {
      return e.items.length;
    }
    const name = e?.kind === 'call' ? dotted(e.callee) : null;
    return name === null ? 0 : (scope.lookupFunc(name)?.tuple ?? 0);
  }

  private ownTimeframe(f: Frame, sym: unknown, price: string | null, site: number, expression: Fn): unknown {
    if (isNa(sym) || sym === '') {
      return expression(f);
    }
    if (price === null) {
      return NA;
    }
    const { rt } = this;
    let ha = f.sites[site] as { open: number; close: number } | undefined;
    if (ha === undefined) {
      f.sites[site] = ha = { open: NaN, close: NaN };
    }
    const b = rt.bar;
    const close = (b.open + b.high + b.low + b.close) / 4;
    const open = Number.isNaN(ha.open) ? (b.open + b.close) / 2 : (ha.open + ha.close) / 2;
    if (rt.commit) {
      ha.open = open;
      ha.close = close;
    }
    const high = Math.max(b.high, open, close);
    const low = Math.min(b.low, open, close);
    if (price === 'open') {
      return open;
    }
    if (price === 'high') {
      return high;
    }
    if (price === 'low') {
      return low;
    }
    if (price === 'hl2') {
      return (high + low) / 2;
    }
    if (price === 'hlc3') {
      return (high + low + close) / 3;
    }
    if (price === 'ohlc4') {
      return (open + high + low + close) / 4;
    }
    return close;
  }

  private alertcondition(e: CallExpr, scope: Scope): Fn {
    this.globalOnly('alertcondition', scope, e.pos);
    const { fns } = this.bind('alertcondition', ['condition', 'title', 'message'], e, scope);
    const condition = fns[0] ?? fail('Missing argument \'condition\' for alertcondition()', e.pos);
    const index = this.program.series.length;
    const title = this.constString(fns[1], `Alert ${this.program.alerts.length + 1}`);
    this.program.series.push({ label: this.nextTitle(title), color: PALETTE.gray, hidden: true });
    this.program.alerts.push({ title, message: this.constString(fns[2], ''), seriesIndex: index });
    const { rt } = this;
    return this.applies([condition], (c) => {
      rt.values[index] = truthy(c) ? 1 : 0;
      return NA;
    });
  }

  private input(name: string, e: CallExpr, scope: Scope): Fn {
    let type = name === 'input.enum' ? 'string' : INPUT_TYPES[name];
    if (name !== 'input' && !type) {
      return fail(`Unknown function '${name}'`, e.pos);
    }
    let params: string[];
    if (name === 'input') {
      params = this.version < 5 ? V4_INPUT_PARAMS : V5_INPUT_PARAMS;
    } else if ((type === 'int' || type === 'float') && e.args[2]?.kind === 'tuple') {
      params = OPTIONS_PARAMS;
    } else {
      params = INPUT_PARAMS[type];
    }
    const { fns, exprs } = this.bind(name, params, e, scope);
    const at = (p: string) => fns[params.indexOf(p)] ?? null;
    const defExpr = exprs[0] ?? fail(`Missing argument 'defval' for ${name}()`, e.pos);
    const sourceName = (defExpr.kind === 'ident' && SOURCE_NAMES.includes(defExpr.name as never) && defExpr.name) || null;

    const declared = type ? undefined : this.constArg(at('type'));
    if (!type) {
      type = typeof declared === 'string' && V4_INPUT_TYPES[declared] ? V4_INPUT_TYPES[declared] : this.inferInput(this.declaredAs(defExpr, scope), fns[0], sourceName);
    }
    const timeframe = name === 'input.timeframe' || declared === 'input.resolution';

    let fallback: number | boolean | string;
    if (type === 'source') {
      if (!sourceName) {
        fail(`The default source must be one of ${SOURCE_NAMES.join(', ')}`, defExpr.pos);
      }
      fallback = sourceName as string;
    } else {
      const v = this.constArg(fns[0]);
      if (v === undefined || (typeof v !== 'number' && typeof v !== 'boolean' && typeof v !== 'string')) {
        return fail(`${name}() needs a constant default value`, defExpr.pos);
      }
      fallback = type === 'bool' ? v === true : v;
    }

    const optionsExpr = exprs[params.indexOf('options')] ?? null;
    let options: (string | number)[] | undefined;
    if (name === 'input.enum' && !optionsExpr) {
      const members = defExpr.kind === 'member' ? this.enums.get(dotted(defExpr.object) ?? '') : undefined;
      if (!members) {
        fail('input.enum() needs an enum member as its default', defExpr.pos);
      }
      options = [...members!.values()];
    } else if (optionsExpr) {
      if (optionsExpr.kind !== 'tuple') {
        fail('Input options must be a list like [1, 2, 3]', optionsExpr.pos);
      }
      options = (optionsExpr as Extract<Expr, { kind: 'tuple' }>).items.map((item) => {
        const v = this.constArg(this.expr(item, scope));
        if (typeof v !== 'string' && typeof v !== 'number') {
          return fail('Input options must be constants', item.pos);
        }
        return v;
      });
    } else if (timeframe && typeof fallback === 'string' && (fallback === '' || parseTimeframe(fallback))) {
      options = timeframeChoices(fallback);
    }

    const k = this.program.inputs.length;
    const variable = this.declaring?.expr === e ? this.declaring.name : '';
    const title = this.constString(at('title'), '');
    const inline = this.constString(at('inline'), '');
    const unlabelled = inline !== '' && title === '' && at('title') !== null;
    const spec: InputSpec = {
      key: uniqueKey(this.inputNames, inputKey(title) || inputKey(variable) || 'input'),
      legacyKey: `i${k}`,
      // Like TradingView, an input without a title is named after the variable it is assigned to, and one given an
      // empty title on an inline row has no label there.
      label: unlabelled ? '' : title || (variable ? variableLabel(variable) : `Input ${k + 1}`),
      type,
      default: fallback,
    };
    const group = this.constString(at('group'), '');
    const tooltip = this.constString(at('tooltip'), '');
    if (group) {
      spec.group = group;
    }
    if (inline) {
      spec.inline = inline;
    }
    if (tooltip) {
      spec.tooltip = tooltip;
    }
    const min = this.constNumber(at('minval'));
    const max = this.constNumber(at('maxval'));
    const step = this.constNumber(at('step'));
    if (min !== undefined) {
      spec.min = min;
    }
    if (max !== undefined) {
      spec.max = max;
    }
    if (step !== undefined) {
      spec.step = step;
    }
    if (options) {
      spec.options = options;
      if (timeframe) {
        spec.labels = options.map((o) => timeframeLabel(String(o)));
      }
    }
    this.program.inputs.push(spec);

    const { rt } = this;
    if (type === 'source') {
      return () => rt.source(rt.inputs[k] as string);
    }
    if (type === 'color' && !options) {
      const picked = this.given?.inputs[k];
      return this.konst(picked === undefined ? fallback : picked);
    }
    const read: Fn = () => rt.inputs[k];
    this.inputDefaults.set(read, fallback);
    return read;
  }

  // A constant like `GREEN = #089981` given as a default is read as what it was declared as.
  private declaredAs(e: Expr, scope: Scope): Expr {
    const held = e.kind === 'ident' ? scope.lookup(e.name) : undefined;
    return held?.kind === 'slot' && held.expr ? held.expr : e;
  }

  private inferInput(e: Expr, fn: Fn | null, sourceName: string | null): InputType {
    if (sourceName) {
      return 'source';
    }
    const v = this.constArg(fn);
    if (typeof v === 'boolean') {
      return 'bool';
    }
    if (typeof v === 'number') {
      return e.kind === 'num' && e.isInt ? 'int' : 'float';
    }
    if (typeof v === 'string') {
      return parseColor(v) && (e.kind === 'color' || e.kind === 'member' || e.kind === 'call') ? 'color' : 'string';
    }
    return 'float';
  }
}

// A member chain like `a.b.c` with `a` replaced.
const withRoot = (e: Expr, root: Expr): Expr => (e.kind === 'member' ? { ...e, object: withRoot(e.object, root) } : root);

function mentions(node: unknown, name: string): boolean {
  if (Array.isArray(node)) {
    return node.some((n) => mentions(n, name));
  }
  if (!node || typeof node !== 'object') {
    return false;
  }
  const n = node as Record<string, unknown>;
  if (n.kind === 'ident' && n.name === name) {
    return true;
  }
  return Object.entries(n).some(([key, value]) => key !== 'pos' && mentions(value, name));
}

const namesBuiltin = (e: Expr, scope: Scope) => {
  if (e.kind === 'ident') {
    return !scope.lookup(e.name);
  }
  if (e.kind === 'member') {
    return dotted(e) !== null;
  }
  return false;
};

export function build(script: Script, rt: Runtime, given?: Given): Program {
  return new Compiler(script, rt, given).build();
}
