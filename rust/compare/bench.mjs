// Times today's server and the Rust one, and Blood's with BLOOD=<its checkout>, taking turns, with the same data and made-up
// sources. Run through serve.sh bench.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, tape } from './mock/upstream.mjs';
const root = process.env.TICKR_ROOT, runs = Number(process.argv[2] ?? 5), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), start = Date.parse('2026-12-22T16:07:20Z'), ahead = Math.round((start - Date.now()) / 1000) * 1000;
await open(8903, ahead); tape.greet = (s, m) => { if (m.action === 'auth') s.send([{ T: 'success', msg: 'authenticated' }]); if (m.trades) s.send([{ T: 'subscription', trades: m.trades }]); };
const study = (i, iv) => ({ id: 'rsi', params: { length: 5 + i }, label: 'RSI', series: ['RSI'], subject: 0, target: -1, value: 101, interval: iv, onClose: false });
const alerts = Array.from({ length: 24 }, (_, i) => ({ id: `a${i}`, symbol: ['NASDAQ:AAPL', 'BINANCE:BTCUSDT', 'INDEX:GOLD'][i % 3], condition: 'above', price: 1, repeat: false, active: true, created: 1, study: study(i % 6, ['5m', '15m', '1h', '1d'][i % 4]) }));
const settings = { version: 1, entries: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`tickr:drawings:${i}`, JSON.stringify(Array.from({ length: 8 }, (_, k) => ({ id: `${i}-${k}`, tool: 'trend', points: [{ t: 1.7e12 + k, p: 100.25 + i }, { t: 1.71e12, p: 99 }] })))])) };
const TICKS = 100, stat = (pid) => { const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '); return (Number(f[11]) + Number(f[12])) * (1000 / TICKS); }, rss = (pid) => Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024;
const mid = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)], all = process.env.BLOOD ? ['today', 'blood', 'rust'] : ['today', 'rust'], out = Object.fromEntries(all.map((n) => [n, {}])); let wrong = 0; const put = (n, k, v) => (out[n][k] ??= []).push(v);
async function run(n) {
  const base = mkdtempSync(join(tmpdir(), 'tickr-bench-')), dir = join(base, 'data'), port = n === 'today' ? 8901 : 8902; mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'alerts.json'), JSON.stringify(alerts)); writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings));
  const env = { PATH: process.env.PATH, HOME: base, NODE_ENV: 'production', PORT: String(port), TICKR_HOME: base, TICKR_DATA_DIR: dir, TICKR_UPSTREAM: 'http://127.0.0.1:8903', TICKR_AHEAD: String(ahead), ALPACA_KEY_ID: 'KEYKEYKEY', ALPACA_SECRET_KEY: 'SECRET' }, agent = new http.Agent({ keepAlive: true, maxSockets: 8 });
  const get = (path) => new Promise((ok, no) => http.get({ host: '127.0.0.1', port, path, agent, headers: { 'accept-encoding': 'gzip' } }, (r) => { let size = 0; r.on('data', (d) => (size += d.length)); r.on('end', () => { if (r.statusCode !== 200 || size < 20) wrong++; ok(size); }); }).on('error', no));
  const t0 = performance.now(), kid = n === 'today' ? spawn(process.execPath, ['--import', join(root, 'rust/compare/mock/detour.mjs'), join(root, 'server/index.ts')], { env, cwd: base, stdio: 'ignore' }) : spawn(n === 'blood' ? join(process.env.BLOOD, 'blood/bin/tickr-server') : join(root, 'rust/target/release/tickr-server'), [], { env, cwd: base, stdio: 'ignore' });
  for (;;) { try { await get('/api/us/status'); break; } catch { await sleep(3); } } put(n, 'start to first answer, ms', performance.now() - t0);
  for (let i = 0; i < 200; i++) { const h = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { connection: 'close' } }).then((r) => r.json()); if (h.alerts.every((a) => a.checked)) break; await sleep(25); } put(n, 'start-up processor time, ms', stat(kid.pid)); await sleep(1500);
  put(n, 'memory once running, MB', rss(kid.pid)); const c0 = stat(kid.pid); await sleep(15000); put(n, 'processor use while watching, % of a core', (stat(kid.pid) - c0) / 150);
  for (const [what, path, count] of [['health', '/api/health', 6000], ['settings, 100 KB', '/api/settings', 1500], ['1,000 bars from memory', '/api/us/bars?symbol=AAPL&interval=1d&limit=1000', 1500]]) {
    for (let i = 0; i < 200; i++) await get(path); const before = stat(kid.pid), lat = []; let left = count; await Promise.all(Array.from({ length: 4 }, async () => { while (left-- > 0) { const s = performance.now(); await get(path); lat.push(performance.now() - s); } })); put(n, `${what}: processor time a request, ms`, (stat(kid.pid) - before) / count); put(n, `${what}: middle wait, ms`, mid(lat)); }
  put(n, 'memory after the load, MB', rss(kid.pid)); kid.kill('SIGTERM'); await new Promise((r) => kid.on('exit', r)); agent.destroy();
}
for (let i = 0; i < runs; i++) for (let k = 0; k < all.length; k++) await run(all[(i + k) % all.length]);
const f = (v) => `${mid(v).toFixed(2)} (${Math.min(...v).toFixed(2)} to ${Math.max(...v).toFixed(2)})`;
console.log(`${runs} runs each, alternating; middle and range. ${wrong} wrong answers.`); for (const k of Object.keys(out.today)) console.log(k.padEnd(44), ...all.map((n) => `${n} ${f(out[n][k])}`.padEnd(34))); process.exit();
