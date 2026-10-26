import type { Frame } from './runtime.ts';

export type Fn = (f: Frame) => unknown;

// `enabled` is off only in tests, which check the generated code against the closures it is written from; `strict`
// makes them fail on code the vetting rejects instead of quietly running the closures.
export const codegen = { enabled: true, strict: false };

// Writes the JavaScript a closure stands for into the function being generated. It may add statements with
// `g.line()` and returns an expression for the value, valid right after them.
export type Emitter = (g: Gen) => string;

// Generates one JavaScript function from a tree of compiled closures: every closure with an emitter is written out in
// place, so V8 sees one function it can optimise instead of thousands of tiny ones it can't inline; any other is
// called as it is.
export class Gen {
  private readonly emitters: Map<Fn, Emitter>;
  private readonly helpers: Record<string, unknown>;
  private readonly env: unknown[] = [];
  private readonly envIndex = new Map<unknown, number>();
  private lines: string[] = [];
  private temps = 0;
  private labels = 0;
  // Names an emitter binds while it writes its children, such as a method's receiver.
  readonly bound = new Map<Fn, string>();

  constructor(emitters: Map<Fn, Emitter>, helpers: Record<string, unknown>) {
    this.emitters = emitters;
    this.helpers = helpers;
  }

  line(code: string) {
    this.lines.push(code);
  }

  tmp() {
    return `t${this.temps++}`;
  }

  label() {
    return `L${this.labels++}`;
  }

  ref(value: unknown) {
    let i = this.envIndex.get(value);
    if (i === undefined) {
      i = this.env.length;
      this.env.push(value);
      this.envIndex.set(value, i);
    }
    return `E${i}`;
  }

  // The closure's value, held where nothing written after it can change it.
  value(fn: Fn): string {
    const bound = this.bound.get(fn);
    if (bound) {
      return bound;
    }
    const emit = this.emitters.get(fn);
    // A closure that takes no frame can't reach a slot, so it isn't handed one, and the code around it keeps its locals.
    const expr = emit ? emit(this) : `${this.ref(fn)}(${fn.length ? 'f' : ''})`;
    if (isLiteral(expr)) {
      return expr;
    }
    const t = this.tmp();
    this.line(`const ${t} = ${expr};`);
    return t;
  }

  // Statements and a value written apart, for code that runs only on some path: a branch, a loop body.
  block(fn: Fn): { code: string; value: string } {
    const outer = this.lines;
    this.lines = [];
    const value = this.value(fn);
    const code = this.lines.join('\n');
    this.lines = outer;
    return { code, value };
  }

  // `kept` marks the slots something besides this code reads or writes, which must stay in the frame; the rest become
  // locals, which V8 keeps in registers instead of boxing every number stored in the frame's mixed array.
  build(root: Fn, kept: boolean[]): Fn | null {
    const { code, value } = this.block(root);
    return this.assemble([`${code}\nreturn ${value};`], kept, false);
  }

  // Steps whose values aren't needed, such as a script's statements, written as a run of functions each small enough
  // for V8 to optimise fully, rather than one it would only partly optimise.
  buildSteps(steps: Fn[], kept: boolean[]): Fn | null {
    const chunks: string[] = [];
    let chunk: string[] = [];
    let size = 0;
    const flush = () => {
      if (chunk.length) {
        chunks.push(chunk.join('\n'));
        chunk = [];
        size = 0;
      }
    };
    for (const step of steps) {
      const { code } = this.block(step);
      if (size + code.length > CHUNK_SIZE) {
        flush();
      }
      chunk.push(code);
      size += code.length;
    }
    flush();
    return this.assemble(chunks, kept, true);
  }

  // The same script builds the same code each time a chart sets it up, so what it compiles to is kept and only handed
  // this build's values.
  private assemble(units: string[], kept: boolean[], steps: boolean): Fn | null {
    const helpers = Object.keys(this.helpers);
    const key = [steps, helpers, this.env.length, kept.map(Number).join(''), ...units].join('\0');
    let built = BUILT.get(key);
    if (built) {
      BUILT.delete(key);
    } else {
      built = this.compile(units, kept, steps, helpers);
      if (BUILT.size >= BUILT_MAX) {
        BUILT.delete(BUILT.keys().next().value!);
      }
    }
    BUILT.set(key, built);
    if (typeof built === 'string') {
      if (codegen.strict) {
        throw new Error(`Generated code has ${JSON.stringify(built)}`);
      }
      return null;
    }
    return built(this.helpers, this.env);
  }

  // The function that makes `run` from the helpers and values, or the first word the vetting refused.
  private compile(units: string[], kept: boolean[], steps: boolean, helpers: string[]): Factory | string {
    const local = localize(units, (slot) => kept[slot] !== false, steps);
    const chunks = steps ? local : [];
    const main = steps ? `${local.map((_, i) => `c${i}(f, V, RV, W, S);`).join('\n')}\nreturn NaN;` : local[0];
    const body = [
      `const { ${helpers.join(', ')} } = H;`,
      ...this.env.map((_, i) => `const E${i} = E[${i}];`),
      ...chunks.map((code, i) => `function c${i}(f, V, RV, W, S) {\n${code}\n}`),
      'return function run(f) {',
      'const V = f.vals;',
      'const RV = f.root.vals;',
      'const W = f.work;',
      'const S = f.sites;',
      main,
      '};',
    ].join('\n');
    return foreign(body, helpers) ?? (new Function('H', 'E', body) as Factory);
  }
}

type Factory = (helpers: Record<string, unknown>, env: unknown[]) => Fn;

const BUILT = new Map<string, Factory | string>();
const BUILT_MAX = 64;

const SLOT = /\bV\[(\d+)\]/g;
// A line handing the frame to a closure, which may read or write any slot in it.
const OPAQUE = /\(f[,)]/;

// Each slot that only one of these functions names, and that isn't kept, becomes a local of that function. A slot is
// written before it is read on every run, as declarations come before use, so a local starting at NaN on each run
// behaves as the frame's slot reset for each bar. Around a closure handed the frame the locals are written to it and
// read back, and when there is any such closure each function also writes its locals back as it ends, so one in a
// later function sees them.
function localize(units: string[], kept: (slot: number) => boolean, atEnd: boolean): string[] {
  const owner = new Map<number, number>();
  units.forEach((code, i) => {
    for (const [, d] of code.matchAll(SLOT)) {
      const slot = Number(d);
      owner.set(slot, owner.has(slot) && owner.get(slot) !== i ? -1 : i);
    }
  });
  const opaque = units.some((code) => OPAQUE.test(code));
  return units.map((code, i) => {
    const local = [...owner].filter(([slot, unit]) => unit === i && !kept(slot)).map(([slot]) => slot);
    if (!local.length) {
      return code;
    }
    const set = new Set(local);
    const store = local.map((slot) => `V[${slot}] = v${slot};`).join(' ');
    const load = local.map((slot) => `v${slot} = V[${slot}];`).join(' ');
    const body = code
      .replace(SLOT, (m, d) => (set.has(Number(d)) ? `v${d}` : m))
      .split('\n')
      .map((line) => (OPAQUE.test(line) ? `${store}\n${line}\n${load}` : line))
      .join('\n');
    return `let ${local.map((slot) => `v${slot} = NaN`).join(', ')};\n${body}${opaque && atEnd ? `\n${store}` : ''}`;
  });
}

// Characters of generated code per function of a script's top level.
const CHUNK_SIZE = 8_000;

const LITERAL = /^(-?\d+(\.\d+)?(e[+-]?\d+)?|NaN|true|false|"\w*")$/;

// Literals, constants and the temporaries generated code holds values in never change once written.
const isLiteral = (expr: string) => LITERAL.test(expr) || /^(E|t)\d+$/.test(expr);

export function literal(v: unknown): string | null {
  if (typeof v === 'number') {
    return Object.is(v, -0) ? null : Number.isNaN(v) ? 'NaN' : Number.isFinite(v) ? String(v) : null;
  }
  if (typeof v === 'boolean') {
    return String(v);
  }
  if (typeof v === 'string' && /^\w*$/.test(v)) {
    return `"${v}"`;
  }
  return null;
}

// Nothing a script says is written into generated code as code: its values are passed in through E, and only a string
// that is a bare word, which can't end its quotes, is written as one. So that no bug in an emitter can break that, the
// code is checked before it runs: every word outside quotes must be one the emitters write, and every string a bare
// word. Anything else, and the closures run instead.
const WORDS = new Set(
  (
    'const let if else for while break continue return throw try catch function new typeof instanceof undefined NaN ' +
    'true false null H E f V RV W S run err Array isArray Math abs min trunc Number isNaN vals root work sites enter ' +
    'acos asin atan ceil floor cos sin tan exp log log10 sqrt sign max ' +
    'ctl history ring get source bar barIndex open high low close volume time fields mutate type kind items length'
  ).split(' '),
);

// A name the generator makes up: t, v, E, L or c and a number.
function generated(code: string, from: number, to: number) {
  const c = code.charCodeAt(from);
  if ((c !== 116 && c !== 118 && c !== 69 && c !== 76 && c !== 99) || to - from < 2) {
    return false;
  }
  for (let k = from + 1; k < to; k++) {
    const d = code.charCodeAt(k);
    if (d < 48 || d > 57) {
      return false;
    }
  }
  return true;
}

const isWordChar = (c: number) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95;

// The first word or string the emitters don't write, if any. A run of word characters starting with a digit is a
// number, or a syntax error.
function foreign(code: string, helpers: string[]): string | null {
  const n = code.length;
  for (let i = 0; i < n; ) {
    const c = code.charCodeAt(i);
    if (isWordChar(c) || c === 36) {
      let j = i + 1;
      while (j < n && (isWordChar(code.charCodeAt(j)) || code.charCodeAt(j) === 36)) {
        j++;
      }
      if ((c < 48 || c > 57) && !generated(code, i, j)) {
        const word = code.slice(i, j);
        if (!WORDS.has(word) && !helpers.includes(word)) {
          return word;
        }
      }
      i = j;
    } else if (c === 34) {
      let j = i + 1;
      while (j < n && isWordChar(code.charCodeAt(j))) {
        j++;
      }
      if (code.charCodeAt(j) !== 34) {
        return code.slice(i, j + 1);
      }
      i = j + 1;
    } else if (c === 39 || c === 96 || c === 92 || c > 126) {
      return code[i];
    } else {
      i++;
    }
  }
  return null;
}
