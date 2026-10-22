import { describe, expect, it } from 'vitest';
import { bundleLibraries, compile } from './index.ts';
import { closes, errorsOf, series } from './testkit.ts';

const LIB = `//@version=5
library("MyLib")
const float SCALE = 10.0
helper(x) => x * SCALE
export double(float x) => helper(x)
export shadowed(float SCALE) => SCALE + 1
export type Point
    float price = 0
export method bump(Point p) =>
    p.price += 1
    p
export enum Dir
    up = "Up"
    down = "Down"
`;

const MAIN = `//@version=5
indicator("t")
import someone/MyLib/1 as m
m.Point p = m.Point.new(close)
p.bump()
d = m.Dir.up
plot(m.double(close) + p.price + (d == m.Dir.up ? 1000 : 0) + m.shadowed(5))
`;

describe('libraries', () => {
  it('compile on their own as libraries', () => {
    const r = compile(LIB);
    expect(r.ok && [r.script.library, r.script.title]).toEqual([true, 'MyLib']);
  });

  it('lend their functions, constants, types, methods and enums to scripts that import them', () => {
    const bundle = bundleLibraries(MAIN, [LIB, '//@version=5\nlibrary("Other")\nexport f() => 1']);
    expect(bundle).not.toContain('Other');
    expect(series(bundle, closes([1, 2]))[0]).toEqual([1018, 1029]);
  });

  it('go by their name when imported without an alias, and through other libraries', () => {
    const outer = '//@version=5\nlibrary("Outer")\nimport a/MyLib/1\nexport twice(float x) => MyLib.double(x) * 2';
    const main = '//@version=5\nindicator("t")\nimport b/Outer/2 as o\nplot(o.twice(close))';
    expect(series(bundleLibraries(main, [outer, LIB]), closes([3]))[0]).toEqual([60]);
  });

  it('say when an imported library isn’t saved', () => {
    expect(errorsOf(MAIN)[0]).toMatchObject({ line: 3, message: expect.stringContaining("Library 'MyLib' isn’t saved in tickr") });
  });
});
