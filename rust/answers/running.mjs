// Writes study/tests/running.json: indicators run over a chart live, on longer bars and fed by one another, volume profiles,
// screener rules, and the intervals things show on.
import { writeFileSync } from 'node:fs';
import { defaultParams, guidesOf, indicatorById, loadDrawn, withInstance } from '../../src/indicators/registry.ts';
import { StudyRunner, Upstream } from '../../src/indicators/runner.ts';
import { onTimeframe, supportsTimeframe, timeframesFor } from '../../src/indicators/timeframe.ts';
import { volumeProfile } from '../../src/indicators/profile.ts';
import * as R from '../../src/indicators/rules.ts';
import { INDICATORS } from '../../src/indicators/registry.ts';
import { instanceLabel, keepSourced, lineLabel, linesOf, sourceOrder } from '../../src/indicators/sources.ts';
import { framesLabel, shownOn } from '../../src/frames.ts';
import { NEW_YORK_CALENDAR, UTC_CALENDAR } from '../../src/data/intervals.ts';
import { newYorkDay } from '../../src/data/sessions.ts';
await loadDrawn();
const MIN = 60_000, rows = [], add = (...r) => rows.push(r);
let seed = 23;
const r = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const cents = (v) => Math.round(v * 100) / 100;
const bars = [];
for (let i = 0, close = 100; i < 900; i++) { const open = close; close = cents(open + (r() - 0.49) * 2); const volume = Math.floor(r() * 500); if (i % 97 !== 60) bars.push({ time: 1_772_900_000_000 - (1_772_900_000_000 % (15 * MIN)) + i * 15 * MIN, open, high: cents(Math.max(open, close) + r()), low: cents(Math.min(open, close) - r()), close, volume, buyVolume: Math.floor(volume * r()) }); }
const nan = (v) => (v === undefined || Number.isNaN(v) ? null : v);
const live = (c) => ({ ...c, close: c.low, high: c.high + 1 });
const digest = (values) => [values.length, values.reduce((n, v) => n + (Number.isNaN(v) ? 1 : 0), 0), values.reduce((a, v, i) => a + (Number.isNaN(v) ? 0 : v * ((i % 7) + 1)), 0), nan(values.at(-1))];
const warm = Array.from({ length: 80 }, (_, i) => ({ time: bars[0].time - (80 - i) * 60 * MIN, open: 90 + (i % 7), high: 99, low: 89, close: 91 + (i % 5), volume: 10 }));
for (const [id, tf, zone, w] of [['ema', '1h', 'utc', false], ['ema', '1h', 'utc', true], ['macd', '4h', 'new-york', false], ['supertrend', '1h', 'utc', true], ['rsi', '1d', 'new-york', false], ['cvd', '1h', 'utc', false], ['floor', '1h', 'utc', false], ['ema', '5m', 'utc', false], ['bb', '1w', 'new-york', false]]) {
  const def = onTimeframe(indicatorById(id), tf), p = defaultParams(def), study = def.create(p, { intervalMs: 15 * MIN, calendar: zone === 'utc' ? UTC_CALENDAR : NEW_YORK_CALENDAR, sessionOf: zone === 'utc' ? (t) => Math.floor(t / 86400000) : newYorkDay, history: () => (w ? warm : null) });
  const out = [[], []];
  bars.forEach((c) => { out[0].push(study.step(live(c), false).values[0] ?? NaN); out[1].push(study.step(c, true).values[0] ?? NaN); });
  add('longer', id, tf, zone, w, [def.label(p), out.map(digest)]);
}
add('supported', INDICATORS.filter(supportsTimeframe).map((d) => d.id));
for (const ms of [MIN, 15 * MIN, 86400000]) add('choices', ms, timeframesFor(ms));
const ctx = { intervalMs: 15 * MIN, calendar: UTC_CALENDAR, sessionOf: (t) => Math.floor(t / 86400000) };
const seen = (x) => [x.series.map((s) => digest(s.values)), x.markers.map((m) => [m.index, m.price]).slice(-5), x.markers.length, x.tipMarkers.map((m) => [m.index, m.price]), x.rays.map((y) => [y.index, y.price])];
for (const id of ['ema', 'supertrend', 'swings', 'fractals', 'patterns', 'macd']) {
  const def = indicatorById(id), p = { ...defaultParams(def), ...(id === 'supertrend' && { labels: 1 }) }, x = new StudyRunner(def, p, ctx), told = [], list = bars.slice(200, 600);
  x.reset(list); told.push(seen(x));
  for (const c of bars.slice(600, 640)) { x.tip(live(c)); x.commit(list.at(-1)); list.push(c); x.tip(live(c)); x.tip(c); }
  told.push(seen(x));
  const more = bars.slice(0, 200).concat(list);
  x.begin(more, 200); told.push([x.pending, x.drawingShift, seen(x)]);
  x.advance(Infinity); told.push([x.pending, x.drawingShift, seen(x)]);
  add('runner', id, told);
}
{
  const a = new StudyRunner(indicatorById('rsi'), defaultParams(indicatorById('rsi')), ctx), def = indicatorById('ema'), b = new StudyRunner(def, defaultParams(def), ctx, undefined, new Upstream([{ from: a, line: 0 }]));
  const list = bars.slice(0, 300);
  a.reset(list); b.reset(list);
  const told = [seen(b)];
  for (const c of bars.slice(300, 330)) { a.commit(list.at(-1)); list.push(c); a.tip(c); b.follow(list); }
  told.push(seen(b));
  add('fed', told);
}
for (const [from, to, n, area] of [[0, 200, 24, 70], [50, 51, 5, 70], [10, 10, 24, 68], [0, 880, 100, 90], [3, 40, 1, 70], [3, 40, 24, 0]]) { const v = volumeProfile(bars, from, to, n, area); add('profile', from, to, n, area, v && [v.low, v.step, v.up, v.down, v.poc, v.valueLow, v.valueHigh]); }
const out = (x) => x && [x.pass, x.value];
const old = [{ kind: 'rsi', op: 'above', value: 60 }, { kind: 'ema', op: 'below', value: 33 }, { kind: 'macd', op: 'above', value: 0 }, { kind: 'x', op: 'above', value: 0 }, { kind: 'rsi', op: 'crosses-above', value: 1 }];
const bad = [null, 3, {}, { id: 'nope', params: {}, left: { kind: 'price' }, op: 'above', right: { kind: 'plot', plot: 0 } }, { id: 'rsi', params: {}, left: { kind: 'value', value: 3 }, op: 'above', right: { kind: 'plot', plot: 0 } }, { id: 'rsi', params: {}, left: { kind: 'plot', plot: 9 }, op: 'above', right: { kind: 'price' } }, { id: 'rsi', params: { length: 9000, maMult: 'x' }, left: { kind: 'plot', plot: 0 }, op: 'crosses-below', right: { kind: 'value', value: 3.5 } }, { id: 'rsi', params: {}, left: { kind: 'plot', plot: 0 }, op: 'equals', right: { kind: 'price' } }];
for (const x of [...R.RULE_PRESETS, ...old, ...bad].map((v) => JSON.parse(JSON.stringify(v)))) {
  const rule = R.readRule(x);
  const ctxOf = R.ruleContext(15 * MIN);
  add('rule', x, rule && [rule, R.describeRule(rule), R.shownLabel(rule), R.barsFor([rule]), [880, 700, 641, 333, 251, 2, 1].map((n) => out(R.evaluateRule(rule, bars.slice(0, n), R.lastOutputs([rule], bars.slice(0, n), ctxOf))))]);
}
add('for rules', R.ruleIndicators().map((d) => d.id));
for (const [from, to] of [['5m', '1h'], ['1h', '1h'], ['1d', null], [null, '15m'], ['10T', '1m'], [null, null]]) { const x = { ...(from && { from }), ...(to && { to }) }; add('frames', from, to, [framesLabel(x), ['1T', '10T', '1s', '1m', '15m', '1h', '1d', '1M'].map((i) => shownOn(x, i))]); }
let list = [];
for (const [uid, id] of [['a', 'ema'], ['b', 'ema'], ['c', 'rsi'], ['d', 'ema'], ['e', 'bb']]) list = withInstance(list, { uid, id, params: {} });
list[0].sources = { source: { uid: 'c', line: 0 } }; list[4].sources = { source: { uid: 'a', line: 0 } }; list[1].timeframe = '1h';
list[4].params = { length: 30 }; list[3].sources = { source: { uid: 'e', line: 2 } };
add('instances', [list.map((i) => i.hue ?? 0), sourceOrder(list).map((i) => i.uid), list.map((i) => instanceLabel(list, i)), lineLabel(list, list[4], 1), linesOf(list[4]), keepSourced(list.filter((i) => i.uid !== 'a')).map((i) => i.uid)]);
const rsi = indicatorById('fisher');
add('guides', guidesOf(rsi, { levels: [{ value: 3 }, { hidden: true }] }).map((g) => [g.value, g.hidden, g.mid, g.color !== null]).concat(guidesOf(indicatorById('rsi')).map((g) => [g.value, g.hidden, g.mid, g.color !== null])));
writeFileSync('rust/study/tests/running.json', `{"bars":${JSON.stringify(bars.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume, c.buyVolume]))},\n"warm":${JSON.stringify(warm.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume, null]))},\n"rows":[\n${rows.map((x) => JSON.stringify(x)).join(',\n')}\n]}\n`);
console.log(rows.length, 'running answers');
