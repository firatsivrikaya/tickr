import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { utcDay } from '../data/sessions';
import { StudyRunner } from '../indicators/runner';
import { run, script } from './testkit.ts';

const HOUR = 3_600_000;
const QUARTER = HOUR / 4;
const V6 = '//@version=6\nindicator("t")\n';

// Four 15-minute bars to each hour, with volumes 1, 2, 3… in order.
const quarters: Candle[] = Array.from({ length: 24 }, (_, i) => ({ time: i * QUARTER, open: i, high: i + 1, low: i - 1, close: i + 0.5, volume: i + 1 }));
const hours: Candle[] = Array.from({ length: 6 }, (_, h) => {
  const q = quarters.slice(h * 4, h * 4 + 4);
  return { time: h * HOUR, open: q[0].open, high: Math.max(...q.map((c) => c.high)), low: Math.min(...q.map((c) => c.low)), close: q[3].close, volume: q.reduce((s, c) => s + c.volume, 0) };
});
const ctx = (list: Candle[]) => ({ intervalMs: HOUR, sessionOf: utcDay, intrabars: (tf: string) => (tf === '15' ? list : null) });

describe('request.security_lower_tf', () => {
  const src = `${V6}v = request.security_lower_tf(syminfo.tickerid, "15", volume)
c = request.security_lower_tf(syminfo.tickerid, "15", ta.cum(volume))
plot(v.size())
plot(v.sum())
plot(c.size() > 0 ? c.last() : na)`;

  it("gives each chart bar the values of its own intrabars, with the script's state carried through them", () => {
    const def = script(src).def('lt');
    expect(def.intrabars).toEqual(['15']);
    const [size, sum, cum] = run(def, hours, {}, ctx(quarters)).series.map((s) => s.values);
    expect(size).toEqual([4, 4, 4, 4, 4, 4]);
    expect(sum).toEqual(hours.map((h) => h.volume));
    expect(cum[1]).toBe(36);
  });

  it('gives empty arrays where intrabars are missing, and previews the forming one like the chart tip', () => {
    const def = script(src).def('lt');
    const [size] = run(def, hours, {}, ctx(quarters.slice(8))).series.map((s) => s.values);
    expect(size).toEqual([0, 0, 4, 4, 4, 4]);
    const empty = run(def, hours, {}, { intervalMs: HOUR, sessionOf: utcDay }).series[0].values;
    expect(empty).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('ends a live session with the same values as a full run, as intrabars arrive one by one', () => {
    const def = script(src).def('lt');
    const full = run(def, hours, {}, ctx(quarters));
    const arrived: Candle[] = quarters.slice(0, 12);
    const live = new StudyRunner(def, {}, ctx(arrived));
    live.reset(hours.slice(0, 3));
    for (let h = 3; h < hours.length; h++) {
      live.commit(hours[h - 1]);
      for (let q = 0; q < 4; q++) {
        const quarter = quarters[h * 4 + q];
        arrived.push({ ...quarter, close: quarter.open, volume: 0 });
        live.tip({ ...hours[h], close: quarter.open });
        arrived[arrived.length - 1] = quarter;
        live.tip(hours[h]);
      }
    }
    full.series.forEach((s, k) => expect(live.series[k].values, s.label).toEqual(s.values));
  });

  it('reads a timeframe chosen by an input, returns a tuple as arrays, and reports what it asked for', () => {
    const tuple = `${V6}tf = input.timeframe("15", "Lower timeframe")
[o, v] = request.security_lower_tf(syminfo.tickerid, tf, [open, volume])
plot(o.size() > 0 ? o.first() : na)
plot(v.sum())`;
    const def = script(tuple).def('tp');
    expect(def.intrabars).toEqual(['15']);
    const runner = run(def, hours, {}, ctx(quarters));
    const [first, sum] = runner.series.map((s) => s.values);
    expect(first).toEqual(hours.map((h) => h.open));
    expect(sum).toEqual(hours.map((h) => h.volume));
    expect(runner.intrabars).toEqual(['15']);
  });

  it('returns a tuple as arrays when a user function gives the tuple', () => {
    const fromFunction = `${V6}get_data() => [high, volume]
[h, v] = request.security_lower_tf(syminfo.tickerid, "15", get_data())
plot(h.max())
plot(v.sum())`;
    const [high, sum] = run(script(fromFunction).def('tf'), hours, {}, ctx(quarters)).series.map((s) => s.values);
    expect(high).toEqual(hours.map((h) => h.high));
    expect(sum).toEqual(hours.map((h) => h.volume));
  });

  it("evaluates the expression on the intrabars even when the script picks its timeframe from the chart's", () => {
    const src = `${V6}tf = timeframe.multiplier == 15 ? "5" : "15"
v = request.security_lower_tf(syminfo.tickerid, tf, volume)
plot(v.sum())`;
    const sum = run(script(src).def('pick'), hours, {}, ctx(quarters)).series[0].values;
    expect(sum).toEqual(hours.map((h) => h.volume));
  });
});
