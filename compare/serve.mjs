// Asks today's server and the Rust one the same things and compares every answer. Run through serve.sh, which cuts both
// off from the internet.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashScript } from '../ts/shared/scripts.ts';

const root = process.env.TICKR_ROOT, base = mkdtempSync(join(tmpdir(), 'tickr-serve-'));
const servers = { today: { port: 8901 }, rust: { port: 8902 } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = (name, port) => ({ PATH: process.env.PATH, HOME: base, PORT: String(port), TICKR_HOME: join(base, name), TICKR_DATA_DIR: join(base, name, 'data') });
function ask(port, method, path, body, headers = {}) {
  return new Promise((ok, no) => {
    const text = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path, agent: false, headers: { ...(text !== undefined && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }), ...headers } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => { const t = Buffer.concat(chunks).toString(); let json; try { json = JSON.parse(t); } catch { json = t; } ok({ status: res.statusCode, body: json, type: res.headers['content-type'], cache: res.headers['cache-control'] }); });
    });
    req.on('error', no); req.end(text);
  });
}
function start(name) {
  const s = servers[name]; mkdirSync(join(base, name, 'data'), { recursive: true });
  s.child = name === 'today' ? spawn(process.execPath, [join(root, 'ts/server/index.ts')], { env: env(name, s.port), cwd: base }) : spawn(join(root, 'target/release/tickr-server'), [], { env: env(name, s.port), cwd: base });
  s.log = ''; for (const o of [s.child.stdout, s.child.stderr]) o.on('data', (d) => (s.log += d));
}
const up = async (port) => { for (let i = 0; i < 100; i++) { try { await ask(port, 'GET', '/api/health'); return; } catch { await sleep(100); } } throw new Error(`nothing on ${port}`); };
const stop = (s) => new Promise((r) => { s.child.on('exit', (code) => r(code)); s.child.kill('SIGTERM'); });
// Ids and times differ from server to server; each new one is named by the order it is met in.
function plain(v, names) {
  if (Array.isArray(v)) return v.map((x) => plain(x, names));
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).filter((k) => k !== 'removed' || v[k].length).sort().map((k) => [k, ['created', 'now', 'started', 'time', 'at', 'fired'].includes(k) && v[k] > 1.7e12 ? 'time' : plain(v[k], names)]));
  if (typeof v === 'string') return v.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => { if (!names.has(id)) names.set(id, `id${names.size}`); return names.get(id); });
  return v;
}
const names = { today: new Map(), rust: new Map() };
let same = 0, bad = 0;
const check = (what, a, b) => { const [x, y] = [JSON.stringify(plain(a, names.today)), JSON.stringify(plain(b, names.rust))]; if (x === y) same++; else { bad++; let i = 0; while (x[i] === y[i]) i++; const near = (t) => t.slice(Math.max(0, i - 200), i + 400); console.log(`✗ ${what}, apart at ${i} of ${x.length} and ${y.length}\n  today ${near(x)}\n  rust ${near(y)}`); } };
async function both(method, path, body, headers) {
  const real = (name) => path.replace(/\{(\w+)\}/, (_, k) => servers[name][k]);
  const [a, b] = await Promise.all(['today', 'rust'].map((n) => ask(servers[n].port, method, real(n), body, headers)));
  check(`${method} ${path} ${JSON.stringify(body ?? '').slice(0, 120)}`, a, b); return { today: a.body, rust: b.body };
}
const streams = {};
function listen(name, path) { const s = { text: '' }; s.req = http.get({ host: '127.0.0.1', port: servers[name].port, path, agent: false }, (res) => res.on('data', (d) => (s.text += d))); s.req.on('error', () => {}); return s; }
const heard = (s) => s.text.split('\n\n').filter((x) => x && !x.startsWith(':')).map((x) => { const [e, d] = x.split('\n'); return [e.slice(7), JSON.parse(d.slice(6))]; });

for (const n of ['today', 'rust']) start(n);
await Promise.all([up(8901), up(8902)]);
for (const n of ['today', 'rust']) streams[n] = listen(n, '/api/stream?alerts=1&paper=1&trades=1&settings=1');
await sleep(200);

for (const h of [{ host: 'evil.com' }, { host: 'localhost:1', origin: 'http://evil.com' }, { origin: 'null' }, { host: 'box.ts.net', origin: 'https://box.ts.net' }, { host: '192.168.1.4:8787' }]) await both('GET', '/api/settings', undefined, h);
await both('GET', '/api/settings'); await both('GET', '/api/settings?since=0'); await both('GET', '/api/settings?since=x');
await both('PUT', '/api/settings', { base: 0, set: { 'tickr:a': '1', 'tickr:b': 'ü "x" \n 😀' }, remove: [] });
await both('PUT', '/api/settings', { base: 0, set: {}, remove: ['tickr:a'] }); await both('PUT', '/api/settings', { base: 1, set: {}, remove: ['tickr:a'] });
await both('GET', '/api/settings?since=2'); await both('PUT', '/api/settings', { base: 2, set: { bad: '1' }, remove: [] }); await both('PUT', '/api/settings', '{oops'); await both('DELETE', '/api/settings');
const trade = (i, o) => ({ id: `t${i}`, symbol: 'NASDAQ:AAPL', side: 'buy', qty: 2, price: 10.5, time: 1.7e12 + i, ...o });
await both('GET', '/api/trades'); await both('POST', '/api/trades', { set: [trade(1), trade(2, { fee: 1 })], remove: [] }); await both('POST', '/api/trades', { set: [trade(1, { qty: 3 })], remove: ['t2'], portfolios: { set: [{ id: 'p', name: 'Uzun' }], remove: [] } });
await both('POST', '/api/trades', { set: [trade(1, { note: 'Gap up', tags: ['Gap'] })], remove: [] }); await both('POST', '/api/trades', { set: [trade(1, { qty: 4 })], remove: [] }); await both('POST', '/api/trades', { set: [trade(1, { note: '', tags: [] }), trade(2, { note: 5, tags: ['x'.repeat(31)] })], remove: [] }); await both('POST', '/api/trades', { set: [{ id: 1 }], remove: [] }); await both('PATCH', '/api/trades', {}); await both('POST', '/api/trades', { set: [], remove: [], replace: { id: 'b', trades: [trade(2)] } });
await both('GET', '/api/paper'); const A = 'NASDAQ:AAPL', o = (x) => ({ order: { symbol: A, side: 'buy', type: 'limit', qty: 5, price: 90, ...x }, quote: 100 });
await both('POST', '/api/paper/orders', o()); const placed = await both('POST', '/api/paper/orders', o({ price: 80, takeProfit: 120, stopLoss: 70 }));
for (const n of ['today', 'rust']) servers[n].order = placed[n].id;
await both('PATCH', '/api/paper/orders/{order}', { price: 85 }); await both('PATCH', '/api/paper/orders/{order}', { price: 60 }); await both('PATCH', '/api/paper/orders/{order}', {}); await both('PUT', '/api/paper/orders/{order}', {});
for (const x of [{ type: 'market' }, { type: 'trailing', trail: 3 }, { qty: 1e9 }, { symbol: 'x' }, { symbol: 'BINANCE:ETHBTC' }, { reduceOnly: true }, { takeProfit: 1 }]) await both('POST', '/api/paper/orders', o(x));
await both('POST', '/api/paper/orders', { order: { symbol: A, side: 'buy', type: 'market', qty: 1 } }); await both('POST', '/api/paper/orders', {}); await both('POST', '/api/paper/close', { symbol: A }); await both('POST', '/api/paper/close', {});
await both('DELETE', '/api/paper/orders/{order}'); await both('DELETE', '/api/paper/orders/{order}'); await both('GET', '/api/paper/nope'); await both('POST', '/api/paper/nope', {}); await both('POST', '/api/paper', {}); await both('GET', '/api/paper');
const kept = await both('GET', '/api/paper'); await both('POST', '/api/paper/reset', { cash: 5000 }); await both('POST', '/api/paper/reset', { cash: 0 }); for (const n of ['today', 'rust']) servers[n].back = await ask(servers[n].port, 'POST', '/api/paper/restore', kept[n]); check('restore', servers.today.back, servers.rust.back); await both('POST', '/api/paper/restore', { a: 1 });
const alert = (id, x) => ({ id, symbol: A, condition: 'cross', price: 100, repeat: false, active: true, created: 5, ...x });
await both('GET', '/api/alerts'); await both('PATCH', '/api/alerts', { set: [alert('a'), alert('b', { message: 'selam', symbol: 'SPREAD:NASDAQ:AAPL/NASDAQ:MSFT' })], remove: [] }); await both('PATCH', '/api/alerts', { set: [alert('a', { price: 5 }), alert('c', { expires: 6 })], remove: ['b'] }); await sleep(300);
await both('PATCH', '/api/alerts', { set: [alert('z'), alert('z')], remove: [] }); await both('PATCH', '/api/alerts', { set: [alert('z', { price: -1 })], remove: [] }); await both('PATCH', '/api/alerts', { set: [] }); await both('POST', '/api/alerts', {}); await both('GET', '/api/alerts/log'); await both('DELETE', '/api/alerts/log'); await both('PUT', '/api/alerts/log', {}); await both('GET', '/api/alerts/nope');
const source = '//@version=6\nindicator("x")\nplot(close)\n', bad1 = '//@version=6\nindicator("x")\nplot(nope)\n', hash = hashScript(source);
const st = (script) => ({ study: { id: 'script:ab', script, params: {}, label: 'x', series: ['a'], subject: 0, target: -1, value: 1, interval: '1h', onClose: true } });
await both('PATCH', '/api/alerts', { set: [alert('s', st(hash)), alert('s2', st('0123456789abcdef'))], remove: [] }); await both('PUT', `/api/scripts/${hash}`, { source }); await both('PUT', `/api/scripts/${hash}`, { source: 'x' }); await both('PUT', `/api/scripts/${hashScript(bad1)}`, { source: bad1 }); await both('GET', `/api/scripts/${hash}`); await both('PUT', '/api/scripts/zz', {});
await both('PATCH', '/api/alerts', { set: [], remove: ['s2'] }); await sleep(400);
for (const n of ['today', 'rust']) servers[n].health = (await ask(servers[n].port, 'GET', '/api/health')).body;
check('health', { ...servers.today.health, rates: 0 }, { ...servers.rust.health, rates: 0 });
await both('POST', '/api/health', {});
await both('GET', '/api/alerts'); check('everything streamed', ...['today', 'rust'].map((n) => heard(streams[n]).filter(([e]) => e !== 'values')));
for (const n of ['today', 'rust']) servers[n].code = await stop(servers[n]);
check('how they stopped', servers.today.code, servers.rust.code);
for (const f of ['alerts.json', 'alert-log.json', 'settings.json', 'trades.json', 'paper.json', 'scripts.json', 'alert-prices.json']) { const read = (n) => { const p = join(base, n, 'data', f); return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : 'missing'; }; check(`${f} on disk`, read('today'), read('rust')); }

// Each opens what the other wrote, and a broken file is set aside.
cpSync(join(base, 'today', 'data'), join(base, 'swap'), { recursive: true }); cpSync(join(base, 'rust', 'data'), join(base, 'today', 'data'), { recursive: true }); cpSync(join(base, 'swap'), join(base, 'rust', 'data'), { recursive: true });
for (const n of ['today', 'rust']) { writeFileSync(join(base, n, 'data', 'trades.json'), '{"half'); writeFileSync(join(base, n, 'data', 'alerts.json'), JSON.stringify([alert('ok'), { id: 'broken' }])); start(n); }
await Promise.all([up(8901), up(8902)]); names.today.clear(); names.rust.clear();
for (const p of ['/api/settings', '/api/trades', '/api/paper', '/api/alerts']) await both('GET', p);
for (const n of ['today', 'rust']) await stop(servers[n]);
check('files set aside', ...['today', 'rust'].map((n) => readdirSync(join(base, n, 'data')).filter((f) => /corrupt|invalid/.test(f)).map((f) => f.replace(/\d+$/, '')).sort()));
console.log(`${same} answers the same, ${bad} different`);
if (bad) for (const n of ['today', 'rust']) console.log(`${n}: ${servers[n].log.slice(-600)}`);
process.exit(bad ? 1 : 0);
