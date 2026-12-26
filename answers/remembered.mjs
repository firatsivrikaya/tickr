// Writes app/tests/remembered.json: what today's app makes of stored settings, layouts, groups, drawings and changes on two devices.
import { writeFileSync } from 'node:fs';
const held = new Map();
globalThis.localStorage = { getItem: (k) => held.get(k) ?? null, setItem: (k, v) => held.set(k, String(v)), removeItem: (k) => held.delete(k), key: (i) => [...held.keys()][i] ?? null, get length() { return held.size; } };
globalThis.document = { hidden: false, addEventListener() {}, documentElement: { dataset: {} }, querySelector: () => null };
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.innerWidth = 1400;
const L = await import('../ts/src/layouts.ts');
const Plans = await import('../ts/src/layoutPlans.ts');
const { merge3 } = await import('../ts/src/jsonMerge.ts');
const S = await import('../ts/src/settingsSync.ts');
const G = await import('../ts/src/drawingGroups.ts');
const A = await import('../ts/src/drawingAlerts.ts');
const T = await import('../ts/src/store.ts');
const { Outbox } = await import('../ts/src/outbox.ts');
const { keepKnown } = await import('../ts/shared/trades.ts');
const rows = [], add = (...r) => rows.push(JSON.parse(JSON.stringify(r)));
let seed = 7;
const r = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = (a) => a[Math.floor(r() * a.length)];

for (const [name, l] of Object.entries(L.LAYOUTS)) {
  add('layout', name, l.label ?? l.name, l.cells.map((c) => [c.x, c.y, c.w, c.h]));
  for (let i = 0; i < l.cells.length; i++) {
    for (const z of ['center', 'left', 'right', 'top', 'bottom']) add('drop', name, i, z, Plans.planDrop(name, i, z));
    add('close', name, i, Plans.planClose(name, i));
  }
}
for (let i = 0; i < 60; i++) { const x = r(), y = r(); add('zone', x, y, L.zoneAt(x, y)); }

const value = (d) => (d > 2 || r() < 0.35 ? pick([1, 2, 'a', 'b', true, null, 3.5]) : r() < 0.5 ? Object.fromEntries(['a', 'b', 'c', 'd'].filter(() => r() < 0.6).map((k) => [k, value(d + 1)])) : r() < 0.6 ? ['x', 'y', 'z', 'w'].filter(() => r() < 0.6).map((id) => ({ id, v: value(d + 1) })) : Array.from({ length: 2 }, () => value(d + 1)));
const edit = (v) => {
  if (Array.isArray(v)) { const out = v.map((x) => (r() < 0.3 ? edit(x) : x)).filter(() => r() < 0.85); if (r() < 0.3) out.reverse(); if (r() < 0.3) out.push(v.every((x) => x?.id) ? { id: pick(['x', 'n', 'm']) + (r() < 0.5 ? '1' : '2'), v: 1 } : 9); return out.filter((x, i) => !x?.id || out.findIndex((y) => y?.id === x.id) === i); }
  if (v && typeof v === 'object') { const out = Object.fromEntries(Object.entries(v).filter(([k]) => k === 'id' || r() < 0.85).map(([k, x]) => [k, k !== 'id' && r() < 0.5 ? edit(x) : x])); if (r() < 0.3 && !v.id) out[pick(['a', 'e', 'f'])] = value(2); return out; }
  return r() < 0.7 ? value(3) : v;
};
for (let i = 0; i < 600; i++) { const b = value(0), l = edit(b), s = edit(b); add('merge', b, l, s, merge3(b, l, s)); }

for (const s of ['', 'a', '{"x":1}', 'ığü 😀', 'x'.repeat(5000)]) add('fingerprint', s, S.fingerprint(s));
for (let i = 0; i < 300; i++) {
  const keys = ['tickr:a', 'tickr:b', 'tickr:c', 'tickr:d'], text = () => JSON.stringify(pick([{ a: 1, b: 2 }, { a: 2, b: 2 }, { a: 1, b: 3 }, { a: 4 }, 'x'])), some = () => Object.fromEntries(keys.filter(() => r() < 0.7).map((k) => [k, text()]));
  const local = some(), base = some(), state = r() < 0.2 ? null : { version: 3, hashes: Object.fromEntries(Object.entries({ ...base, ...(r() < 0.5 ? local : {}) }).map(([k, v]) => [k, S.fingerprint(v)])) }, entries = r() < 0.2 ? undefined : some();
  const p = S.plan(new Map(Object.entries(local)), state, entries, base);
  add('plan', local, state, entries ?? null, base, { ...p, remove: p.remove.sort() });
}

const ids = ['g1', 'g2', 'g3', 'g4', 'g5'], drawn = Array.from({ length: 8 }, (_, i) => ({ id: `d${i}` }));
for (let i = 0; i < 200; i++) {
  const raw = { groups: ids.filter(() => r() < 0.8).map((id) => ({ id, name: `Group ${1 + Math.floor(r() * 6)}`, ...(r() < 0.6 ? { parent: pick([...ids, 'gone', '']) } : {}) })), members: Object.fromEntries(drawn.filter(() => r() < 0.7).map((d) => [d.id, pick([...ids, 'gone'])])) };
  const g = G.parseGroups(raw), folded = ids.filter(() => r() < 0.3), chosen = drawn.map((d) => d.id).filter(() => r() < 0.6), picked = G.pickedItems(g, drawn, new Set(chosen)), to = pick([undefined, ...g.groups.map((x) => x.id)]), un = pick(ids);
  add('groups', raw, folded, chosen, to ?? null, un, g, G.treeRows(g, drawn, new Set(folded)).map((x) => (x.kind === 'group' ? [x.depth, x.group.id, x.drawings.map((d) => d.id), x.folded] : [x.depth, x.drawing.id])), picked, G.moveItems(g, picked, to), G.ungroup(g, un), G.newName(g));
}

const kinds = { hline: ['price'], hray: ['time', 'price'], vline: ['time'], crossline: 1, infoline: 2, trendangle: 2, fibcircles: 2, brush: 3, long: ['start', 'end', 'entry', 'target', 'stop'], short: ['start', 'end', 'entry', 'target', 'stop'] };
for (const k of ['trend', 'ray', 'extended', 'arrow', 'rect', 'ellipse', 'fib', 'measure', 'pricerange', 'daterange', 'channel']) kinds[k] = ['t1', 'p1', 't2', 'p2'];
for (const k of ['triangle', 'fibext', 'pitchfork']) kinds[k] = ['t1', 'p1', 't2', 'p2', 't3', 'p3'];
const at = () => 1700000000000 + Math.floor(r() * 90) * 3600000, price = () => Math.round((80 + r() * 40) * 100) / 100;
const styles = [undefined, { ends: ['extend', 'plain'] }, { ends: ['extend', 'extend'] }, { ends: ['plain', 'arrow'] }, { fib: { reverse: true, log: true } }, { fib: { levels: [{ value: 0.5, color: '#ff0000', on: true }, { value: 0.5001, color: '#ff0000', on: true }, { value: 1, color: '#ff0000', on: false }] } }];
for (const [kind, f] of Object.entries(kinds)) for (const style of styles) {
  const make = () => ({ id: 'd', kind, ...(Array.isArray(f) ? Object.fromEntries(f.map((k) => [k, /^(t\d|time|start|end)$/.test(k) ? at() : price()])) : { points: Array.from({ length: f * 2 }, (_, i) => (i % 2 ? price() : at())) }), ...(style ? { style } : {}), ...(kind === 'channel' ? { offset: 4 } : {}) });
  const d = make(), moved = make(), targets = A.alertTargets(d);
  add('targets', d, targets);
  const alerts = targets.slice(0, 3).map((t, i) => ({ id: `a${i}`, symbol: 'NASDAQ:AAPL', condition: 'cross', price: 1, repeat: false, active: true, created: 1, line: { ...t.shape, drawingId: 'd', ...(t.part ? { part: t.part } : {}), label: t.label } }));
  add('follow', alerts, moved, A.followDrawings(alerts, 'NASDAQ:AAPL', [moved]));
}

const ema = [{ uid: 'u1', id: 'ema', params: { length: 21 } }];
const stored = [
  {}, { layout: '4', activePane: 7, sidebar: false, theme: 'light', favoriteIntervals: ['1h', '1h', '7x', '3m'], timeZone: 'utc', cryptoSource: 'okx', panes: [{ symbol: 'NASDAQ:MSFT', interval: '15m', chartType: 'line', indicators: ema, scaleMode: 'log' }] },
  { symbol: 'BTCUSDT', interval: '4h', chartType: 'heikin', indicators: ema, scaleMode: 'percent', comparisons: [{ id: 'NYSE:KO', hidden: true }] },
  { layout: '2v', syncSymbol: true, syncCrosshair: false, watchlistFundamentals: true, lineTool: 'ray', groupTools: { fib: 'fibext', shape: 'nothing' }, panes: [{ symbol: 'NYSE:KO', indicators: [], showExtendedHours: true, adjustDividends: true, legendCollapsed: true, renkoBox: 2.5 }, { symbol: 'SPREAD:NASDAQ:AAPL/NASDAQ:MSFT', interval: '1M', indicators: [], comparisons: [] }] },
  { watchlists: [{ id: 'w', name: 'Mine', symbols: ['ETHUSDT', 'NYSE:KO'], collapsed: true }, { id: 'x' }], activeWatchlist: 'x', drawingStyles: { trend: { color: '#ff8800', width: 3 } }, watchlistColumns: ['volume'], magnet: true, sidebarWidth: 410, orderBook: true, typeface: 'system', fromLater: { a: 1 } },
];
for (const s of stored) {
  held.clear();
  localStorage.setItem('tickr:settings:v2', JSON.stringify(s));
  const loaded = T.loadSettings();
  T.saveSettings(loaded);
  const read = (k) => JSON.parse(localStorage.getItem(k));
  add('settings', s, read('tickr:settings:v2'), read('tickr-chart'));
}

const trade = (id, qty = 1, portfolio) => ({ id, symbol: 'NYSE:KO', side: 'buy', qty, price: 5, time: 7, ...(portfolio ? { portfolio } : {}) });
const some = () => ['a', 'b', 'c', 'd'].filter(() => r() < 0.7).map((id) => trade(id, 1 + Math.floor(r() * 2), pick([undefined, 'p', 'q'])));
for (let i = 0; i < 150; i++) {
  held.clear();
  const box = new Outbox('o', keepKnown), a = some(), b = some(), c = some(), theirs = some();
  box.record(b, a);
  const first = { ...box.items }, sent = box.sending();
  box.record(c, b);
  const second = { ...box.items };
  box.settle(sent.sent);
  add('outbox', a, b, c, theirs, first, second, box.items, box.over(theirs));
}
writeFileSync('app/tests/remembered.json', `[\n${rows.map((x) => JSON.stringify(x)).join(',\n')}\n]\n`);
console.log(`${rows.length} answers`);
