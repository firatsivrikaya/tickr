// Draws the same scenes with today's chart and the Rust one and compares every mark, legend and drawing.
// Run by draws.sh: `node draws.mjs <the built scenes example> [part of a name]`.
import './fake.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Chart } from '../ts/src/chart/Chart.ts';
import { FakeElement } from '../ts/src/chart/fakeBrowser.ts';
import { addLiquidation } from '../ts/src/chart/liquidations.ts';
import { addBookSample, newBookHeat } from '../ts/src/chart/bookHeat.ts';
import { defaultLook } from '../ts/src/chart/look.ts';
import { OptionsLayer, overlayOf } from '../ts/src/chart/optionsLayer.ts';
import { UTC_ZONE } from '../ts/src/chart/timeZone.ts';
import { loadDrawn, INDICATORS } from '../ts/src/indicators/registry.ts';
import { addScript } from './scripts.mjs';
import { recorder } from './recorder.mjs';
import { scenes } from './scenes.mjs';

const NOW = Date.UTC(2026, 1, 20, 12, 0, 0);
Date.now = () => NOW;
await loadDrawn();
const [tool, only = ''] = process.argv.slice(2);

const settle = async (chart) => {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 1));
    while (chart.computeStudies(Infinity)) {}
  }
};

const STEP = {
  move: (c, x, y) => c.onPointerMove(event(c, x, y)),
  down: (c, x, y, shift) => c.onPointerDown(event(c, x, y, shift)),
  up: (c, x, y) => c.onPointerUp(event(c, x, y)),
  leave: (c) => c.onPointerLeave({ pointerType: 'mouse' }),
  double: (c, x, y) => c.onDoubleClick(event(c, x, y)),
  wheel: (c, x, dx, dy) => c.onWheel({ clientX: x + c.leftW, clientY: 100, deltaX: dx, deltaY: dy, deltaMode: 0, preventDefault() {} }),
  key: (c, key, shift) => {
    document.activeElement = c.canvas;
    const code = { Undo: 'KeyZ', Redo: 'KeyY', Copy: 'KeyC', Paste: 'KeyV' }[key];
    c.onKeyDown({ key: code ? key : { Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp', Down: 'ArrowDown' }[key] ?? key, code, ctrlKey: !!code, shiftKey: !!shift, preventDefault() {} });
  },
  tool: (c, t) => c.setTool(t),
  bar: (c, b) => c.update(b),
  older: (c, list) => c.prependData(list),
  style: (c, s) => c.setChartType(s),
  mode: (c, m) => c.setScaleMode(m),
  magnet: (c) => c.setMagnet(true),
  range: (c, a, b) => c.showTimeRange(a, b),
  moment: (c, t) => c.showTime(t),
  synced: (c, t) => c.setSyncedTime(t),
};
const event = (c, x, y, shift) => ({ button: 0, pointerId: 1, pointerType: 'mouse', clientX: x + c.leftW, clientY: y, shiftKey: !!shift });

async function today(s) {
  const box = new FakeElement();
  box.style = { setProperty() {}, removeProperty() {} };
  box.getBoundingClientRect = () => ({ left: 0, top: 0, width: s.w, height: s.h });
  window.devicePixelRatio = s.dpr;
  const chart = new Chart(box, {});
  chart.canvas.getBoundingClientRect = box.getBoundingClientRect;
  chart.setTimeZone(UTC_ZONE);
  chart.setLook(s.dark ? 'dark' : 'light', { ...defaultLook(), ...s.look });
  chart.setInterval(s.interval);
  chart.chartType = s.style;
  if (s.style === 'footprint') { chart.widenFor('footprint'); }
  if (s.box) chart.renkoBox = s.box;
  chart.setVolumeVisible(s.volume);
  chart.setTitle('Made up');
  chart.setSymbolLabel('MADE');
  chart.main.mode = s.mode;
  chart.main.flipped = !!s.flipped;
  chart.setData(s.bars, { intervalMs: s.ms, sessionOf: (t) => Math.floor(t / 86_400_000), zone: 'utc' });
  chart.setIndicators(s.indicators);
  chart.setDrawings(s.drawings);
  chart.setComparisons(s.comparisons.map((c) => ({ hidden: false, ...c, candles: c.bars })));
  chart.setAlertLines(s.alerts);
  chart.setTradeLines(s.trades);
  chart.setTradeMarks(s.marks);
  chart.setEvents(s.events);
  chart.setSessions(s.sessions);
  chart.setExtendedPrice(s.extended);
  chart.setAlertBells(new Map(s.bells.map((b) => [b.drawing, b])));
  chart.setSourceChange(s.change);
  if (s.countdown) chart.setBarClose((t) => t + s.ms);
  clearInterval(chart.countdownTimer);
  if (s.liquidations.length) { const m = new Map(); s.liquidations.forEach((l) => addLiquidation(m, l, s.interval)); chart.setLiquidations(m); }
  if (s.books.length) { const h = newBookHeat(); s.books.forEach((b) => addBookSample(h, { ...b, bids: new Map(b.bids), asks: new Map(b.asks) }, s.interval)); chart.setBookHeat(h); }
  if (s.funding) chart.setFunding(s.funding);
  if (s.footprint) chart.setFootprint({ ...s.footprint, start: s.footprint.start ?? -Infinity, bars: new Map(s.footprint.bars.map(([t, l]) => [t, new Map(l.map(([p, b, a]) => [p, [b, a]]))])) });
  if (s.options) {
    const o = overlayOf(s.overlay);
    const under = { price: () => chart.lastCandle()?.close, lastTime: () => chart.lastCandle()?.time, intervalMs: s.ms, now: () => NOW };
    const layer = new OptionsLayer(s.options, under, o.move ? o.deviations : null, o.profile ? o.metric : null);
    chart.setLayer(layer, layer.ahead, true);
  }
  await settle(chart);
  chart.render();
  await settle(chart);
  for (const [name, ...args] of s.steps) {
    STEP[name](chart, ...args);
    chart.render();
    await settle(chart);
  }
  recorder.height = s.h * s.dpr;
  const base = recorder(s.dpr), top = recorder(s.dpr);
  chart.baseCtx = chart.ctx = base.ctx;
  chart.overlayCtx = top.ctx;
  chart.render();
  const out = [...base.lines, 'top', ...top.lines];
  if (s.bars.length) {
    const { header, rows } = chart.legendData();
    for (const w of header) out.push(`header ${base.color(w.color)} ${JSON.stringify(w.text)}`);
    for (const r of rows) out.push(`row ${r.top ?? 'none'} ${r.hidden} ${JSON.stringify(r.label)} ${r.values.map((v) => `${base.color(v.color)} ${JSON.stringify(v.text)}`).join(' ')}`.trimEnd());
    const told = chart.dataWindow();
    const figure = (f) => out.push(`figure ${JSON.stringify(f.label)} ${base.color(f.color)} ${JSON.stringify(f.text)}`);
    told.bar.forEach(figure);
    for (const g of told.sections) {
      out.push(`group ${g.hidden} ${JSON.stringify(g.label)}`);
      g.rows.forEach(figure);
    }
  }
  for (const d of chart.listDrawings()) {
    const at = d.points ?? { hline: [0, d.price], hray: [d.time, d.price], vline: [d.time, 0], avwap: [d.time, 0], long: [d.start, d.entry, d.end, d.target, d.stop], short: [d.start, d.entry, d.end, d.target, d.stop], callout: [d.t, d.p, d.bt, d.bp] }[d.kind] ?? (d.t3 !== undefined ? [d.t1, d.p1, d.t2, d.p2, d.t3, d.p3] : d.t1 !== undefined ? [d.t1, d.p1, d.t2, d.p2] : [d.t, d.p]);
    out.push(`drawing ${d.kind} ${at.join(' ')} ${d.offset ?? 0}`);
  }
  chart.destroy();
  return out;
}

const NUMBER = /^-?(\d+\.?\d*(e[+-]?\d+)?|Infinity|NaN)$/;
const split = (line) => line.match(/"(?:[^"\\]|\\.)*"|\S+/g) ?? [];
// The rectangles of one filled path may come in any order.
const settled = (line) => {
  const [head, ...boxes] = line.split(/ B /);
  return boxes.length > 1 && line.startsWith('fill') ? [head, ...boxes.sort((a, b) => parseFloat(a) - parseFloat(b) || a.split(' ')[1] - b.split(' ')[1])].join(' B ') : line;
};
function same(a, b) {
  const [x, y] = [split(settled(a)), split(settled(b))];
  return x.length === y.length && x.every((t, i) => t === y[i] || (NUMBER.test(t) && NUMBER.test(y[i]) && Math.abs(t - y[i]) <= Math.max(0.03, Math.abs(t) * 1e-6)));
}

const all = scenes(INDICATORS, addScript).filter((s) => s.name.includes(only));
const dir = mkdtempSync(`${tmpdir()}/draws-`);
writeFileSync(`${dir}/scenes.json`, JSON.stringify({ now: NOW, scenes: all }));
const run = spawnSync(tool, [`${dir}/scenes.json`], { maxBuffer: 1 << 30, encoding: 'utf8' });
if (run.status !== 0) console.log('tool failed', run.status, run.signal, run.stderr.slice(-600));
const parts = run.stdout.split('==== ').slice(1);
let good = 0, marks = 0;
for (const [i, s] of all.entries()) {
  const mine = (parts[i] ?? '').split('\n').slice(1).filter(Boolean);
  let theirs;
  try { theirs = await today(s); } catch (e) { console.log(`TODAY FAILED ${s.name}: ${e.stack.split('\n').slice(0, 3).join(' ')}`); continue; }
  marks += theirs.length;
  const at = theirs.findIndex((l, k) => !same(l, mine[k] ?? ''));
  if (at < 0 && mine.length === theirs.length) { good++; continue; }
  console.log(`DIFFERENT ${s.name}: ${theirs.length} marks today, ${mine.length} in Rust, first at ${at}`);
  const cut = (l) => (l ?? '(nothing)').slice(0, +process.env.WIDE || 230);
  if (at >= 0) console.log(`  today ${cut(theirs[at])}\n  rust  ${cut(mine[at])}`);
}
console.log(`${good} of ${all.length} scenes the same, ${marks} marks`);
process.exit(good === all.length ? 0 : 1);
