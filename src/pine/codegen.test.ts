import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { defaultParams, type IndicatorDef, type ScriptDrawings } from '../indicators/registry.ts';
import { StudyRunner } from '../indicators/runner.ts';
import { BUNDLED_SCRIPTS } from './bundled.ts';
import { codegen, Gen, type Emitter, type Fn } from './codegen.ts';
import { REALISTIC } from './fixtures/scripts.ts';
import { ctx, randomCandles, script } from './testkit.ts';

const candles = randomCandles(1000, 7);

const shapes = (d: ScriptDrawings | null) => {
  const of = <T,>(list: readonly { shape: T }[]) => list.map(({ shape }) => shape);
  return d && { lines: of(d.lines), labels: of(d.labels), boxes: of(d.boxes), tables: of(d.tables) };
};

// Everything a chart takes from a run: closed bars, then a few previews of the forming bar.
function outputs(def: IndicatorDef) {
  const runner = new StudyRunner(def, defaultParams(def), ctx);
  runner.reset(candles.slice(0, -1));
  const last = candles[candles.length - 1];
  const tips = [0, 1, -1].map((k) => {
    runner.tip({ ...last, close: last.close + k });
    return runner.series.map((s) => s.values[s.values.length - 1]);
  });
  return {
    series: runner.series.map((s) => ({ values: s.values, colors: s.colors })),
    markers: runner.markers,
    rays: runner.rays,
    drawings: shapes(runner.drawings),
    strategy: runner.strategy,
    tips,
  };
}

describe('generated code', () => {
  beforeAll(() => {
    codegen.strict = true;
  });
  afterAll(() => {
    codegen.strict = false;
  });
  afterEach(() => {
    codegen.enabled = true;
  });

  const sources = [...BUNDLED_SCRIPTS.map((b) => [b.id, b.source]), ...Object.entries(REALISTIC)];

  it.each(sources)('runs %s exactly as the closures it is written from', (id, source) => {
    const generated = outputs(script(source).def(id));
    codegen.enabled = false;
    const closures = outputs(script(source).def(id));
    expect(generated).toEqual(closures);
  }, 20_000);

  it('keeps variables in locals only where nothing outside the generated code reads them', () => {
    const source = `//@version=5
indicator("Locals")
len = input.int(3)
type P
    float v = 1
g = close * 2
f(x) => x + g
s = 0.
for i = 0 to 9
    w = math.exp(-i)
    s += w * f(i)
o = request.security(syminfo.tickerid, timeframe.period, s + g)
p = P.new(s)
plot(o + p.v, offset = len)
plotshape(s > o, color = s > g ? color.red : color.green)`;
    const generated = outputs(script(source).def('locals'));
    codegen.enabled = false;
    expect(generated).toEqual(outputs(script(source).def('locals')));
    expect(generated.series[0].values.some((v) => Number.isFinite(v))).toBe(true);
  });

  it('hands a closure in a later part of the script the locals of an earlier one', () => {
    const filler = Array.from({ length: 300 }, (_, k) => `a${k} = close * ${k} + open`).join('\n');
    const source = `//@version=5
indicator("Later")
u = close * 3
${filler}
plot(request.security(syminfo.tickerid, timeframe.period, u))`;
    const generated = outputs(script(source).def('later'));
    codegen.enabled = false;
    expect(generated).toEqual(outputs(script(source).def('later')));
  });

  it('keeps what a script writes out of the generated code', () => {
    const source = `//@version=5
indicator("Escape")
type Box
    float x = 1
b = Box.new()
b.x := 2
label = '"); globalThis.escaped = 1; ("' + "\\"); globalThis.escaped = 2; //"
plot(str.length(label) + b.x)`;
    const generated = outputs(script(source).def('escape'));
    expect((globalThis as { escaped?: number }).escaped).toBeUndefined();
    codegen.enabled = false;
    expect(generated).toEqual(outputs(script(source).def('escape')));
    expect(generated.series[0].values[0]).toBe(62);
  });

  it.each([
    'globalThis.escaped = 1',
    'f.constructor',
    "V['x']",
    'V[`x`]',
    'E0\\u0028)',
    'import(E0)',
    '"a b"',
    '1.constructor',
    '1..constructor',
    'é = 1',
    'V[0] + "x" + "',
  ])('refuses to run generated code with anything an emitter does not write: %s', (code) => {
    const root: Fn = () => 1;
    const emit = (code: string) => new Gen(new Map<Fn, Emitter>([[root, () => code]]), { R: null }).build(root, () => true);
    expect(emit('V[0] + t0 + R + 1.5e-7 + "bull_2"')).toBeTypeOf('function');
    codegen.strict = false;
    expect(emit(code)).toBeNull();
    codegen.strict = true;
    expect(() => emit(code)).toThrow('Generated code has');
    expect((globalThis as { escaped?: number }).escaped).toBeUndefined();
  });
});
