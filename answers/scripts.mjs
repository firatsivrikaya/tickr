// Writes pine/tests/scripts.json: what today's Pine engine makes of small scripts, every bundled one, and ones that use every
// input, plot style and drawing. Every fifth bar is tried at another price before it closes. Totals cover every bar; with
// FULL=<part of a name> everything a script gives is printed.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { bundleLibraries, compile } from '../ts/src/pine/index.ts';
import { parseTimeframe } from '../ts/src/pine/timeframes.ts';
import { formatNumber } from '../ts/src/pine/values.ts';
import { defaultParams, fillsOf, seriesOf } from '../ts/src/indicators/registry.ts';
import { bodies, later } from './small_scripts.js';
import { SHOWN } from './shown_scripts.js';
const HOUR = 3_600_000;
let s = 1, price = 100;
const rand = () => (s = (s * 16807) % 2147483647) / 2147483647;
const bars = Array.from({ length: 900 }, (_, i) => {
  const open = price, r = [rand(), rand(), rand(), rand()];
  price = Math.max(1, price + (r[0] - 0.5) * 4);
  return { time: i * HOUR, open, high: Math.max(open, price) + r[1] * 2, low: Math.min(open, price) - r[2] * 2, close: price, volume: 100 + r[3] * 900 };
});
const head = (v) => `//@version=${v}\n${v < 5 ? 'study' : 'indicator'}("t")\n`;
const all = [];
bodies.forEach((b, i) => [4, 5, 6].forEach((v) => all.push([`small ${i} v${v}`, head(v) + b])));
later.forEach((b, i) => [5, 6].forEach((v) => all.push([`later ${i} v${v}`, head(v) + b])));
all.push(['v3', '//@version=3\nstudy("t")\nplot(close == 0 ? 1 : 0)\nplot(isintraday ? 1 : 0)\nplot(interval)\nplot(red == color(red) ? 1 : 0)']);
all.push(['v2', '//@version=2\nstudy("t")\ni = 0.1 * close + 0.9 * nz(i[1])\nplot(i)'], ['bare', 'plot(close)']);
all.push(['named dates', '//@version=5\nindicator("t")\nplot(timestamp(year = 2020, month = 1, day = 2, hour = 3))\nplot(ta.sma(source = close, length = 5))'], ['type without', '//@version=5\nindicator("t")\ntype A\n    float x\nplot(A.foo())']);
const small = all.length;
const library = readFileSync('ts/src/pine/bundled/library-cot.pine', 'utf8');
for (const f of readdirSync('ts/src/pine/bundled').filter((f) => f.endsWith('.pine')).sort()) all.push([f, bundleLibraries(readFileSync(`ts/src/pine/bundled/${f}`, 'utf8'), [library])]);
all.push(...Object.entries(SHOWN));
const nan = (v) => (v === undefined || v === null || Number.isNaN(v) ? null : v === Infinity ? 'inf' : v === -Infinity ? '-inf' : v);
const rgba = (c) => (typeof c === 'string' && c[0] === '#' ? parseInt(c.slice(1).padEnd(8, 'f'), 16) : null);
const said = (v) => (typeof v === 'number' ? formatNumber(v) : typeof v === 'string' && /^#[0-9a-f]{8}$/.test(v) && v.endsWith('ff') ? v.slice(0, 7) : String(v));
export const feedFor = (key, end) => {
  const tf = key === 'magnifier' ? '15' : key.includes('|') ? key.slice(key.lastIndexOf('|') + 1) || '60' : key;
  const step = parseTimeframe(tf)?.ms ?? HOUR;
  let r = [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 2147483647, 7) || 1;
  const next = () => (r = (r * 16807) % 2147483647) / 2147483647;
  const list = [];
  for (let t = 0, p = 100, i = 0; t < end; t += step, i++) {
    const open = p;
    p = Math.max(1, p + (next() - 0.5) * 3);
    const bar = { time: t, open, high: Math.max(open, p) + next(), low: Math.min(open, p) - next(), close: p, volume: 10 + next() * 90 };
    if (i % 41 !== 17) list.push(bar);
  }
  return list;
};
function meta(script, def) {
  const p = defaultParams(def);
  return {
    title: [script.title, script.shortTitle ?? null, script.library, script.overlay, def.priceScale ?? null, script.licence, script.version],
    warnings: script.warnings.map((e) => [e.line, e.column, e.message]),
    label: [def.label(p), def.label(p, undefined, true)],
    settings: script.inputs.map((i) => [i.key, i.legacyKey, i.label, i.type, said(i.default), nan(i.min), nan(i.max), nan(i.step), (i.options ?? []).map(said), i.group ?? null, i.inline ?? null, i.tooltip ?? null]),
    inputs: def.inputs.map((i) => [i.key, i.label, i.value, nan(i.min), nan(i.max), nan(i.step), i.options ?? null, !!i.style, !!i.source]),
    series: seriesOf(def, p).map((l) => [l.label, rgba(l.color), l.style ?? 'line', l.stepped ?? 'no', l.base ?? 0, l.offset ?? 0, !!l.hidden, l.width ?? 0]),
    fills: fillsOf(def, p).map((f) => [f.a, f.b, rgba(f.color), rgba(f.colorBelow), f.colors ?? null, f.gradient ?? null]),
    rest: [def.levels ?? [], def.barColors ?? null, def.backgrounds ?? [], (def.alerts ?? []).map((a) => [a.title, a.message, a.seriesIndex])],
  };
}
const bare = (t) => t.replaceAll('_', '');
function drawn(d) {
  return {
    lines: d.lines.map(({ shape: s }) => [nan(s.x1), nan(s.y1), nan(s.x2), nan(s.y2), s.xloc, s.extend, rgba(s.color), bare(s.style), nan(s.width)]),
    labels: d.labels.map(({ shape: s }) => [nan(s.x), nan(s.y), s.xloc, s.yloc, s.text, rgba(s.color), bare(s.style), rgba(s.textColor), s.size, s.align]),
    boxes: d.boxes.map(({ shape: s }) => [nan(s.left), nan(s.top), nan(s.right), nan(s.bottom), s.xloc, s.extend, rgba(s.borderColor), nan(s.borderWidth), bare(s.borderStyle), rgba(s.bgColor), s.text, s.textSize, rgba(s.textColor), s.halign, s.valign]),
    tables: d.tables.map(({ shape: s }) => [s.position, s.columns, s.rows, rgba(s.bgColor), rgba(s.frameColor), nan(s.frameWidth), rgba(s.borderColor), nan(s.borderWidth), s.cells.map((c) => c && [c.text, rgba(c.textColor), rgba(c.bgColor), c.size, c.halign, c.valign]), s.merges.map((g) => [g.c0, g.r0, g.c1, g.r1])]),
  };
}
const live = (c) => ({ ...c, close: c.low, high: c.high + 1 });
const trade = (t) => [t.entryId, t.entryComment, t.direction, t.qty, t.entryBar, t.entryTime, t.entryPrice, t.commission, ...(t.exitId === undefined ? [] : [t.exitId, t.exitComment, t.exitBar, t.exitTime, t.exitPrice, t.profit])];
// JavaScript's logarithm is off in its last digit for about one price in fifty. Cipher B colours a bar by which of two numbers
// equal but for that is larger, so it is compared without its logarithm.
const without = (name, text) => (name === 'cipher-b.pine' ? text.replace('_log ? log(_src)', '_log ? (_src)') : text);
const feeds = {};
function run([name, source], i) {
  const text = without(name, source), out = { name, ...(i < small || name in SHOWN ? { text } : {}) };
  const r = compile(text);
  if (!r.ok) return { ...out, refused: r.errors.map((e) => [e.line, e.column, e.message]) };
  const def = r.script.def('x'), list = i < small ? bars.slice(0, 300) : bars;
  Object.assign(out, { bars: list.length, meta: meta(r.script, def) });
  const study = def.create(defaultParams(def), { intervalMs: HOUR, sessionOf: (t) => Math.floor(t / 86_400_000), lastBar: { index: list.length - 1, time: list.at(-1).time }, intrabars: (key) => (feeds[`${key} ${list.length}`] ??= feedFor(key, list.length * HOUR)) });
  const n = seriesOf(def, defaultParams(def)).length;
  const sums = Array.from({ length: n }, () => [0, 0, 0, 0]), some = [], marks = [0, 0], full = process.env.FULL && name.includes(process.env.FULL);
  for (const [k, c] of list.entries()) {
    for (const commit of k % 5 === 4 ? [false, true] : [true]) {
      const last = k === list.length - 1;
      const b = study.step(commit ? c : live(c), commit && !last);
      if (study.error) return { ...out, stopped: [k, study.error.line, study.error.column, study.error.message] };
      const w = (k % 7) + 1;
      sums.forEach((t, j) => {
        const v = b.values[j] ?? NaN;
        if (Number.isNaN(v)) t[2] += w; else if (Number.isFinite(v)) t[commit ? 0 : 1] += v * w; else t[2] += w * 1000;
        t[3] += (rgba(b.colors?.[j]) ?? 0) * w;
      });
      for (const m of b.markers ?? []) { marks[0]++; marks[1] += m.price * w + (m.back ?? 0) * 3 + (rgba(m.color) % 1e6) + (m.position === 'above' ? 5 : 0) + (m.text?.length ?? 0) * 7 + (m.dot ? 11 : 0) + (m.away ? 13 : 0); }
      if (commit && k % 60 === 59) some.push(b.values.slice(0, n).map(nan));
      if (full) console.log(JSON.stringify([k, commit, b.values.map(nan), (b.colors ?? []).map(rgba), b.markers ?? []]));
    }
  }
  const report = study.strategy?.();
  return { ...out, sums: sums.map((t) => t.map(nan)), some, marks, drawn: drawn(study.drawings()), wanted: [...study.intrabars()].sort(),
    report: report ? { trades: report.trades.length, last: report.trades.slice(-3).map(trade), open: report.open.map(trade), equity: report.equity.reduce((a, e, k) => a + e.equity * ((k % 7) + 1), 0), metrics: Object.values(report.metrics).map(nan), magnified: report.magnifiedFrom ?? null } : null };
}
const rows = all.map(run);
if (!process.env.FULL) writeFileSync('pine/tests/scripts.json', `{"bars":${JSON.stringify(bars.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume]))},\n"rows":[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]}\n`);
console.log(rows.length, 'scripts,', rows.filter((r) => r.refused).length, 'refused,', rows.filter((r) => r.stopped).length, 'stopped');
