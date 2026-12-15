import { afterEach, describe, expect, it } from 'vitest';
import { defaultParams, registerIndicator, unregisterIndicator } from '../indicators/registry';
import { barsFor, describeRule, readRule, ruleScripts, shownLabel, signalRule, signalsOf, type ScreenRule } from '../indicators/rules';
import { compile } from './index';
import { answerRules } from './ruleHost';

const CROSS = `//@version=5
indicator("Cross", overlay = true)
length = input.int(3, "Length")
tint = input.color(color.red, "Tint")
avg = ta.sma(close, length)
plot(avg, "Average", tint)
alertcondition(ta.crossover(close, avg), "Crossed up", "up")
alertcondition(ta.crossunder(close, avg), "Crossed down", "down")`;
const ID = 'script:cross';

function add(source = CROSS) {
  const result = compile(source);
  if (!result.ok) {
    throw new Error(result.errors[0].message);
  }
  const def = result.script.def(ID);
  def.source = source;
  registerIndicator(def);
  return def;
}
const bars = (closes: number[]) => new Float64Array(closes.flatMap((c, i) => [i * 86_400_000, c, c, c, c, 1]));
const ask = (rules: ScreenRule[], closes: number[], source = CROSS) =>
  answerRules({ key: 1, rules, sources: { [ID]: source }, bars: bars(closes), intervalMs: 86_400_000, newYork: false });

afterEach(() => unregisterIndicator(ID));

describe('rules that use a script', () => {
  it('hold on the bar its alert condition fires, and not on the next', () => {
    const def = add();
    const [up, down] = signalsOf(def);
    const rules = [signalRule(ID, defaultParams(def), up.index), signalRule(ID, defaultParams(def), down.index)];
    expect(ask(rules, [10, 10, 10, 9, 12]).results.map((r) => r?.pass)).toEqual([true, false]);
    expect(ask(rules, [10, 10, 10, 9, 12, 13]).results.map((r) => r?.pass)).toEqual([false, false]);
    expect(describeRule(rules[0])).toBe('Cross: Crossed up');
    expect(shownLabel(rules[0])).toBe('Crossed up');
  });

  it('compare its plots, with its own settings', () => {
    const def = add();
    const rule: ScreenRule = { id: ID, params: { ...defaultParams(def), [def.inputs[0].key]: 2 }, left: { kind: 'plot', plot: 0 }, op: 'above', right: { kind: 'value', value: 11 } };
    expect(ask([rule], [10, 10, 14]).results).toEqual([{ pass: true, value: 12 }]);
  });

  it('read more bars than the built-in ones, whatever number a colour is kept as', () => {
    const def = add();
    expect(barsFor([signalRule(ID, defaultParams(def), 1)])).toBe(500);
  });

  it('are read back only once the script is there, and never by the server’s alerts', () => {
    const def = add();
    const rule = signalRule(ID, defaultParams(def), signalsOf(def)[0].index);
    expect(readRule(JSON.parse(JSON.stringify(rule)), ruleScripts())).toEqual(rule);
    expect(readRule(rule)).toBeNull();
    unregisterIndicator(ID);
    expect(readRule(rule, ruleScripts())).toBeNull();
  });

  it('leave out strategies and scripts that need other bars', () => {
    add('//@version=5\nstrategy("S")\nplot(close)');
    expect(ruleScripts()).toEqual([]);
    add('//@version=5\nindicator("I")\nplot(close)\nx = request.security_lower_tf(syminfo.tickerid, "1", close)');
    expect(ruleScripts()).toEqual([]);
  });

  it('answer with the script’s error instead of a verdict', () => {
    const source = '//@version=5\nindicator("Broken")\nif bar_index > 1\n    runtime.error("no good")\nplot(close, "C")';
    const def = add(source);
    const rule: ScreenRule = { id: ID, params: defaultParams(def), left: { kind: 'plot', plot: 0 }, op: 'above', right: { kind: 'value', value: 0 } };
    const answer = ask([rule], [1, 2, 3, 4], source);
    expect(answer.results).toEqual([null]);
    expect(answer.error).toContain('no good');
  });
});
