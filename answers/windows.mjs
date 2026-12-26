// Writes app/tests/windows.json: what today's settings windows of every indicator, bundled script and drawing tool say, and what
// each of their fields does to it when it alone is changed.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(`${process.cwd()}/ts/package.json`)('jsdom');
const { window } = new JSDOM('<body></body>');
for (const k of ['document', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLDialogElement', 'Element', 'Option', 'Event']) globalThis[k] = window[k];
globalThis.window = window;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
const D = window.HTMLDialogElement.prototype;
D.showModal = function () { this.open = true; };
D.close = function (value) { this.open = false; if (value !== undefined) this.returnValue = value; this.dispatchEvent(new window.Event('close')); };
if (!('returnValue' in D)) D.returnValue = '';

const { INDICATORS, defaultParams, indicatorById, loadDrawn, registerIndicator } = await import('../ts/src/indicators/registry.ts');
const { IndicatorSettings } = await import('../ts/src/ui/indicatorSettings.ts');
const { timeframesFor } = await import('../ts/src/indicators/timeframe.ts');
const { editDrawing } = await import('../ts/src/ui/drawingSettings.ts');
const { darkTheme } = await import('../ts/src/chart/theme.ts');
const { compile, bundleLibraries } = await import('../ts/src/pine/index.ts');
await loadDrawn();
const html = readFileSync('ts/index.html', 'utf8');
const dialogOf = (id) => {
  document.body.innerHTML = new RegExp(`<dialog id="${id}"[\\s\\S]*?</dialog>`).exec(html)[0];
  return document.body.firstElementChild;
};

/** What is shown, in order, and the elements that can be changed. */
function read(root) {
  const said = [], fields = [];
  const say = (what, el) => { said.push(what); if (el) fields.push([said.length - 1, el]); };
  const walk = (n) => {
    if (n.nodeType === 3) { if (n.data.trim()) say(['words', n.data.trim()]); return; }
    if (n.nodeType !== 1 || n.hidden) return;
    if (n.tagName === 'INPUT') {
      if (n.type === 'range') return;
      say(n.type === 'checkbox' ? ['tick', n.checked] : n.type === 'color' ? ['color', n.value] : ['field', n.value], n);
      if (n.title) say(['hint', n.title]);
    } else if (n.tagName === 'SELECT') say(['choice', n.selectedIndex, [...n.options].map((o) => o.text)], n);
    else { n.childNodes.forEach(walk); if (n.dataset.tip) say(['hint', n.dataset.tip]); }
  };
  walk(root);
  return { said, fields };
}
function change(el) {
  if (el.type === 'checkbox') el.checked = !el.checked;
  else if (el.type === 'color') el.value = '#123456';
  else if (el.tagName === 'SELECT') el.selectedIndex = (el.selectedIndex + 1) % el.options.length;
  else el.value = el.value.trim() !== '' && Number.isFinite(Number(el.value)) ? String(Number(el.value) + 1) : `${el.value}x`;
  for (const name of ['input', 'change']) el.dispatchEvent(new window.Event(name, { bubbles: true }));
}
/** What differs in one from another, with null for what is gone. */
function differing(was, now) {
  const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!isObject(was) || !isObject(now)) return now ?? null;
  const keys = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((k) => JSON.stringify(was[k]) !== JSON.stringify(now[k]));
  return Object.fromEntries(keys.map((k) => [k, differing(was[k], now[k])]));
}
const clean = (v) => JSON.parse(JSON.stringify(v));
const rows = [];

const others = [{ uid: 'e', id: 'ema', params: { length: 21, source: 3 } }, { uid: 'm', id: 'macd', params: defaultParams(indicatorById('macd')) }];
function study(own, more = {}) {
  let list;
  const show = (tab) => {
    list = [others[0], own, others[1]];
    const dialog = dialogOf('ind-settings');
    new IndicatorSettings(dialog, (i) => { list = list.map((o) => (o.uid === i.uid ? i : o)); }, () => timeframesFor(3_600_000), () => list).open(clean(own), tab);
    return dialog;
  };
  const row = { study: own, ...more, tabs: [] };
  for (const tab of ['inputs', 'style']) {
    const dialog = show(tab);
    if (dialog.querySelector('.is-tabs .active').dataset.tab !== tab) continue;
    const { said, fields } = read(dialog);
    const changes = fields.map(([k], n) => {
      change(read(show(tab)).fields[n][1]);
      return [k, clean(list.find((i) => i.uid === own.uid))];
    });
    row.tabs.push({ tab, said, changes: changes.map(([k, made]) => [k, differing(own, made)]) });
  }
  rows.push(row);
}
for (const def of INDICATORS) study({ uid: 'u', id: def.id, params: defaultParams(def) });
const rsi = indicatorById('rsi'), ema = indicatorById('ema');
study({ uid: 'u', id: 'rsi', params: { ...defaultParams(rsi), length: 9 }, hue: 90, styles: [{ color: '#ff0000', width: 2.5 }, { hidden: true }], levels: [{ value: 80, color: '#00ff00' }, { hidden: true }], fills: { band: { color: '#0000ff', hidden: true }, gradientHidden: true } });
study({ uid: 'u', id: 'ema', params: defaultParams(ema), timeframe: '4h', sources: { source: { uid: 'm', line: 1 } } });
const OWN = readFileSync('ts/src/pine/own.ts', 'utf8'), LIST = readFileSync('ts/src/pine/bundled.ts', 'utf8') + OWN;
const files = Object.fromEntries([...LIST.matchAll(/^import (\w+) from '.\/bundled\/(.+?)\?raw';/gm)].map((m) => [m[1], readFileSync(`ts/src/pine/bundled/${m[2]}`, 'utf8')]));
const body = /export const BUNDLED_SCRIPTS: BundledScript\[\] = (\[[\s\S]*?\n\]);/.exec(LIST)[1];
const own = /export const OWN_SCRIPTS: BundledScript\[\] = (\[[\s\S]*?\n\]);/.exec(OWN)[1];
const BUNDLED = new Function(...Object.keys(files), 'withCot', `const own = (id, name, legend, group, about, source) => ({ id, name, legend: legend || undefined, author: 'tickr', about, group, source }), OWN_SCRIPTS = ${own}; return ${body}`)(...Object.values(files), (s) => bundleLibraries(s, [files.libraryCot]));
for (const b of BUNDLED) {
  const made = compile(b.source);
  if (!made.ok) throw new Error(b.id);
  const def = made.script.def(`script:${b.id}`), label = def.label, short = made.script.shortTitle ?? made.script.title;
  registerIndicator(Object.assign(def, { name: b.name, author: b.author, about: b.about, group: b.group, source: b.source, label: (p, texts, full) => (b.legend ?? b.name) + label(p, texts, full).slice(short.length) }));
  study({ uid: 'u', id: `script:${b.id}`, params: defaultParams(indicatorById(`script:${b.id}`)) });
}

const MINE = `//@version=5
indicator("Mine")
a = input.int(1, "loose")
b = input.int(2, "a", group = "One", inline = "x", tooltip = "first")
c = input.int(3, "b", group = "Two", inline = "x")
d = input.bool(true, "c", group = "One", inline = "x", tooltip = "second")
e = input.color(color.new(color.red, 40), "d", group = "One")
f = input.string("Some words", "e")
g = input.int(4, "f", inline = "y")
h = input.source(close, "g", group = "One")
i = input.float(0.5, "h", minval = 0.1, maxval = 1, inline = "y")
plot(h + a + b + c + g + i, "Line")
hline(50, "Middle")`;
registerIndicator(Object.assign(compile(MINE).script.def('script:mine'), { name: 'Mine' }));
study({ uid: 'u', id: 'script:mine', params: defaultParams(indicatorById('script:mine')) }, { source: MINE });

const HOUR = 3_600_000, at = (i) => 1_760_000_400_000 + i * HOUR;
const spots = [[210, 99], [225, 104], [240, 97], [255, 103], [270, 98], [280, 102], [290, 100]];
const flat = (n) => spots.slice(0, n).flatMap(([i, p]) => [at(i), p]);
const SHAPES = /export const SHAPES = (\{.*?\});/.exec(readFileSync('compare/scenes.mjs', 'utf8'))[1];
const drawn = [{ kind: 'hline', price: 101 }, { kind: 'hray', time: at(230), price: 99 }, { kind: 'vline', time: at(260) }, { kind: 'avwap', time: at(200) }];
for (const kind of ['trend', 'ray', 'extended', 'arrow', 'rect', 'ellipse', 'fib', 'measure', 'pricerange', 'daterange', 'vprofile', 'channel']) drawn.push({ kind, t1: at(230), p1: 98, t2: at(275), p2: 0.01234, ...(kind === 'channel' ? { offset: 2 } : {}) });
for (const kind of ['triangle', 'fibext', 'pitchfork']) drawn.push({ kind, t1: at(220), p1: 97, t2: at(250), p2: 104, t3: at(270), p3: 99 });
for (const kind of ['brush', 'highlighter']) drawn.push({ kind, points: flat(7) });
for (const [kind, n] of Object.entries(new Function(`return ${SHAPES}`)())) drawn.push({ kind, points: flat(n), ...(kind === 'barspattern' ? { bars: [0, 1, -1, 0.5] } : {}) });
for (const kind of ['text', 'pin', 'signpost', 'comment', 'table', 'icon']) drawn.push({ kind, t: at(250), p: 100, text: 'Some words' });
drawn.push({ kind: 'callout', t: at(240), p: 99, bt: at(265), bp: 103, text: 'Look here' });
for (const [kind, s] of [['long', 1], ['short', -1]]) drawn.push({ kind, start: at(240), end: at(290), entry: 100, target: 100 + 3 * s, stop: 100 - 1.5 * s });
const style = { color: '#ff9900', width: 3, dash: 'dashed' };
const ends = { ends: ['extend', 'arrow'], stats: ['percent', 'angle'] };
const fibs = [{ left: true, reverse: true, text: 'percent', align: 'center', rise: 'top', size: 14, fill: 0.3, oneColor: '#445566' }, { oneColor: 'theme', prices: false, text: 'none', fill: 0, trend: false, log: true, levels: [{ value: 0.5, color: '#ff0000', on: true }] }];
const { fibTool } = await import('../ts/src/chart/drawings.ts');

async function drawing(d) {
  const settle = () => new Promise((r) => setTimeout(r));
  const show = () => {
    let own = clean(d), remembered = null;
    const chart = { colors: darkTheme, scaleMode: 'linear', getDrawing: () => own, updateDrawing: (_, f) => { own = f(own); } };
    const dialog = dialogOf('prompt');
    const done = editDrawing({ chart, dialog, remember: (_, s) => { remembered = s; } }, 'd');
    return { dialog: () => [...document.querySelectorAll('dialog')].find((x) => x.open), done, own: () => clean(own), remembered: () => remembered };
  };
  const first = show(), shown = first.dialog();
  if (!shown) { rows.push({ drawing: d, said: null }); return; }
  const { said, fields } = read(shown);
  const save = async (n) => {
    const own = show(), dialog = own.dialog();
    if (n !== null) change(read(dialog).fields[n][1]);
    dialog.close('ok');
    await own.done;
    await settle();
    return differing(d, own.own());
  };
  const changes = [[null, await save(null)]];
  for (const [n, [k, el]] of fields.entries()) if (!el.disabled) changes.push([k, await save(n)]);
  rows.push({ drawing: d, said, changes });
}
for (const own of drawn) {
  const d = { id: 'd', ...own };
  await drawing(d);
  if (fibTool(d.kind)) for (const fib of fibs) await drawing({ ...d, style: { ...style, fib } });
  else await drawing({ ...d, label: 'Named', labelH: 'left', labelV: 'bottom', style: { ...style, ...ends } });
}
writeFileSync('app/tests/windows.json', `[\n${rows.map((x) => JSON.stringify(x)).join(',\n')}\n]\n`);
console.log(`${rows.length} windows`);
