// Writes study/tests/catalog.json: for every indicator, and every setting changed in turn, its names, lines and guides, and
// what it shows over 700 made-up bars. A preview at another price comes before each close.
import { writeFileSync } from 'node:fs';
import { INDICATORS, defaultParams, fillsOf, fullName, loadDrawn, seriesOf } from '../../src/indicators/registry.ts';
import { shiftHue } from '../../src/indicators/hue.ts';
import { UTC_CALENDAR } from '../../src/data/intervals.ts';
await loadDrawn();
const HOUR = 3_600_000, BARS = 700;
export const rgba = (c) => {
  if (c === undefined || c === null) return null;
  const m = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(c);
  const full = c.length === 4 ? `#${[...c.slice(1)].map((d) => d + d).join('')}` : c;
  const [r, g, b, a] = m ? [+m[1], +m[2], +m[3], Math.round(+m[4] * 255)] : [...[1, 3, 5].map((i) => parseInt(full.slice(i, i + 2), 16)), 255];
  return ((r * 256 + g) * 256 + b) * 256 + a;
};
let seed = 11;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const cents = (v) => Math.round(v * 100) / 100;
const bars = [];
for (let i = 0, close = 100; i < BARS; i++) {
  const open = close;
  close = cents(open + (random() - 0.49) * 3);
  const volume = Math.floor(random() * 1000);
  bars.push({ time: 1_760_000_400_000 + i * HOUR, open, high: cents(Math.max(open, close) + random()), low: cents(Math.min(open, close) - random()), close, volume, ...(i % 90 !== 40 && { buyVolume: Math.floor(volume * random()) }) });
}
const live = (c) => ({ ...c, close: c.low, high: c.high + 1 });
const points = Array.from({ length: 80 }, (_, i) => ({ time: bars[0].time + i * 8 * HOUR + 60_000, value: Math.round((random() - 0.4) * 1000) / 1000 }));
const facts = Array.from({ length: 6 }, (_, i) => ({ time: bars[100].time + i * 100 * HOUR, revenue: i === 2 ? null : 1e9 * (i + 1), netIncome: 2e8 * (i - 1), eps: i - 1, shares: i === 4 ? null : 1e8 + i, equity: 5e8 }));
const other = bars.filter((_, i) => i > 30 && i % 3).map((c, i) => ({ ...c, close: cents(50 + 10 * Math.sin(i / 9) + random()) }));
const ctx = { intervalMs: HOUR, calendar: UTC_CALENDAR, sessionOf: (t) => Math.floor(t / 86_400_000), derivatives: () => points, fundamentals: () => facts, intrabars: () => other };
const weight = (i) => (i % 7) + 1;
const round = (v) => (Number.isFinite(v) ? v : null);
const shape = (s) => [s.label, rgba(s.color), s.style ?? 'line', s.stepped ?? 'no', s.offset ?? 0, !!s.hidden, s.width ?? 0];
function shown(d, p) {
  const study = d.create(p, ctx, {});
  const n = seriesOf(d, p).length;
  const sums = Array.from({ length: n }, () => [0, 0, 0, 0]);
  const marks = [];
  bars.forEach((c, i) => {
    for (const commit of [false, true]) {
      const bar = study.step(commit ? c : live(c), commit);
      sums.forEach((s, k) => {
        const v = bar.values[k] ?? NaN;
        if (Number.isNaN(v)) s[2]++;
        else if (Number.isFinite(v)) s[commit ? 0 : 1] += v * weight(i);
        s[3] += (rgba(bar.colors?.[k]) ?? 0) * weight(i);
      });
      for (const m of bar.markers ?? []) marks.push([i, commit, m.back ?? 0, m.price, m.position, rgba(m.color), m.text ?? null, !!m.away]);
    }
  });
  const g = study.drawings?.();
  const drawn = g && {
    lines: g.lines.map(({ shape: s }) => [s.x1, s.y1, s.x2, s.y2, s.extend, rgba(s.color), s.style, s.width]),
    labels: g.labels.map(({ shape: s }) => [s.x, s.y, s.yloc, s.text, rgba(s.color), s.style, rgba(s.textColor), s.size, s.align]),
    boxes: g.boxes.map(({ shape: s }) => [s.left, s.top, s.right, s.bottom, s.extend, rgba(s.bgColor)]),
  };
  return { sums: sums.map((s) => s.map(round)), marks: marks.length, some: marks.filter((_, k) => k % 9 === 0).slice(0, 12), rays: (study.rays?.() ?? []).map((r) => [r.index, r.price, rgba(r.color)]), drawn: drawn ?? null };
}
const rows = [];
for (const d of INDICATORS) {
  const changes = [{}];
  for (const i of d.inputs) {
    if (i.toggle) changes.push({ [i.key]: 1 - i.value });
    else if (i.options) i.options.forEach((_, k) => k !== i.value && changes.push({ [i.key]: k }));
    else if (i.text === undefined) changes.push({ [i.key]: i.value + 3 });
  }
  for (const change of changes) {
    const p = { ...defaultParams(d), ...change };
    rows.push({ id: d.id, change, label: d.label(p, {}), full: fullName(d, p, {}), group: d.group, overlay: d.overlay, about: d.about ?? null,
      inputs: Object.keys(change).length ? null : d.inputs.map((i) => [i.key, i.label, i.value, i.min ?? null, i.max ?? null, i.step ?? null, i.options ?? null]),
      lines: seriesOf(d, p).map(shape), fills: fillsOf(d, p).map((f) => [f.a, f.b, rgba(f.color), rgba(f.colorBelow)]),
      guides: [d.range ?? null, d.levels ?? [], d.midline ?? null, d.zone ? [rgba(d.zone.band), !!d.zone.gradient] : null, d.autoscale ?? true], ...shown(d, p) });
  }
}
const hues = ['#2962ff', '#f23645', '#888888', '#089981', 'rgba(33, 150, 243, 0.5)'].flatMap((c) => [137.5, 275, 52.5, 0, -30].map((h) => [rgba(c), h, rgba(shiftHue(c, h))]));
const flat = (c) => [c.time, c.open, c.high, c.low, c.close, c.volume, c.buyVolume ?? null];
writeFileSync('rust/study/tests/catalog.json', `{"bars":${JSON.stringify(bars.map(flat))},\n"other":${JSON.stringify(other.map(flat))},\n"points":${JSON.stringify(points.map((p) => [p.time, p.value]))},\n"facts":${JSON.stringify(facts.map((f) => [f.time, f.revenue, f.netIncome, f.eps, f.shares, f.equity]))},\n"hues":${JSON.stringify(hues)},\n"rows":[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]}\n`);
console.log(rows.length, 'catalog answers');
