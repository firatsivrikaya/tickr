// Compares US stock answers from today's server and the Rust one, with a made-up Alpaca behind both. Run through serve.sh.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { calls, names, open, price, tape } from './mock/upstream.mjs';
const root = process.env.TICKR_ROOT, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let same = 0, bad = 0;
// Greeks are worked out from the time left to the millisecond, which differs between the two.
const GREEKS = ['iv', 'delta', 'gamma', 'theta', 'vega'];
const alike = (a, b, key) => { if (typeof a === 'number' && typeof b === 'number') return a === b || Math.abs(a - b) <= 1e-13 * Math.abs(b) || (GREEKS.includes(key) && Math.abs(a - b) <= 2e-3 * Math.abs(b)); if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return a === b; const keys = Object.keys(a); return Array.isArray(a) === Array.isArray(b) && keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && alike(a[k], b[k], k)); };
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
const hours = { regular: '2026-12-22T16:00:00Z', pre: '2026-12-23T10:30:00Z', post: '2026-12-22T22:30:00Z', night: '2026-12-23T03:10:00Z', weekend: '2026-12-26T18:00:00Z', 'early close': '2026-12-24T20:00:00Z' };
for (const [hour, at] of Object.entries(hours)) {
  if (process.argv[2] && !hour.startsWith(process.argv[2])) continue;
  const ahead = Math.round((Date.parse(at) - Date.now()) / 1000) * 1000, base = mkdtempSync(join(tmpdir(), 'tickr-stocks-')), up = await open(8903, ahead), logs = {};
  const servers = { today: 8901, rust: 8902 }, kids = {};
  const env = (n) => ({ PATH: process.env.PATH, HOME: base, PORT: String(servers[n]), TICKR_HOME: join(base, n), TICKR_DATA_DIR: join(base, n, 'data'), TICKR_UPSTREAM: 'http://127.0.0.1:8903', TICKR_AHEAD: String(ahead), ALPACA_KEY_ID: 'KEYKEYKEY', ALPACA_SECRET_KEY: 'SECRET', TICKR_PUSH_CONTACT: 'mailto:me@x.test' });
  for (const n of ['today', 'rust']) { mkdirSync(join(base, n), { recursive: true }); kids[n] = n === 'today' ? spawn(process.execPath, ['--import', join(root, 'compare/mock/detour.mjs'), join(root, 'ts/server/index.ts')], { env: env(n), cwd: base }) : spawn(join(root, 'target/release/tickr-server'), [], { env: env(n), cwd: base }); logs[n] = ''; for (const o of [kids[n].stdout, kids[n].stderr]) o.on('data', (d) => (logs[n] += d)); }
  for (const p of Object.values(servers)) for (let i = 0; ; i++) { try { await fetch(`http://127.0.0.1:${p}/api/us/status`, { headers: { connection: 'close' } }); break; } catch { if (i > 80) throw new Error(`no server on ${p}: ${JSON.stringify(logs)}`); await sleep(100); } }
  const spent = { today: 0, rust: 0 };
  const get = async (n, path) => { const t = performance.now(), r = await fetch(`http://127.0.0.1:${servers[n]}${path}`, { headers: { connection: 'close' } }); const text = await r.text(); spent[n] += performance.now() - t; return { status: r.status, body: text && JSON.parse(text) }; };
  const check = (what, a, b) => { const [x, y] = [a, b].map((v) => JSON.stringify(sorted(v))); if (alike(a, b)) return same++;  bad++; let i = 0; while (x[i] === y[i]) i++; console.log(`✗ ${hour}: ${what} (${x.length} and ${y.length} long)\n  today …${x.slice(Math.max(0, i - 120), i + 200)}\n  rust …${y.slice(Math.max(0, i - 120), i + 200)}`); };
  const both = async (path) => { calls.length = 0; const [a, b] = await Promise.all([get('today', path), get('rust', path)]); check(path, a, b);
    const asked = (who) => path.includes('ZPX30') ? [] : askedBy(who), askedBy = (who) => calls.filter((c) => c.who === who).map((c) => { const { start, end, startTime, endTime, ...q } = c.query; if (endTime) q.span = Math.round((endTime - startTime) / 1e4); return `${c.agent ?? ''}${c.path} ${JSON.stringify(q)} ${start?.slice(0, 13) ?? ''} ${end?.slice(0, 13) ?? ''}`; }).sort(); check(`calls for ${path}`, asked('today'), asked('rust')); };
  await sleep(300);
  for (const p of ['status', 'nope', 'calendar?year=2026', 'calendar?year=1', 'search?q=aa', 'search?q=Q', 'search?q=amazon', 'search?q=', 'assets?symbols=AAPL,ko,ZZ,1', 'news?symbol=AAPL', 'news?symbol=', 'dividends?symbols=AAPL,KO', 'splits?symbols=AAPL,NEWCO', 'actions?symbol=KO', 'actions?symbol=NEWCO', 'screener']) await both(`/api/us/${p}`);
  for (const i of ['1m', '5m', '15m', '30m', '1h', '1d', '1w', '1M', '2h']) for (const more of ['', '&hours=regular', '&adjust=dividends']) await both(`/api/us/bars?symbol=AAPL&interval=${i}&limit=1000${more}`);
  const older = Date.parse(at) - 40 * 86400000;
  for (const p of ['symbol=NEWCO&interval=1h&limit=5000', 'symbol=NEWCO&interval=1d', 'symbol=BRK.B&interval=1d&limit=10000', `symbol=AAPL&interval=1h&end=${older}&limit=300`, `symbol=AAPL&interval=5m&end=${older}&limit=3000`, 'symbol=AAPL&interval=1h&limit=200', 'symbol=AAPL&interval=1h&limit=3000', 'symbol=AAPL&interval=1d&limit=0', 'symbol=AAPL&end=x', 'symbol=', 'symbol=OTCX&interval=15m', 'symbol=MSFT&interval=1d&background=1']) await both(`/api/us/bars?${p}`);
  for (const p of ['symbols=AAPL,MSFT,KO,F,AA,SPY&interval=5m&limit=80', 'symbols=AAPL,NEWCO,OTCX&interval=1d&limit=400', 'symbols=AAPL,KO&interval=1h', 'symbols=AAPL,KO&interval=1w&adjust=dividends', 'symbols=AAPL&interval=1m', 'symbols=', 'symbols=QQQ&interval=1d&background=1']) await both(`/api/us/bars/many?${p}`);
  if (hour === 'regular' || process.argv[2]) for (const p of ['fundamentals/history?symbol=NASDAQ:AAPL', 'fundamentals/history?symbol=NYSE:KO', 'fundamentals/history?symbol=NYSE:F', 'fundamentals/history?symbol=NYSE:AA', 'fundamentals/history?symbol=X:Y', 'fundamentals?symbol=NASDAQ:AAPL', 'fundamentals?symbol=NASDAQ:MSFT', 'fundamentals?symbol=NYSE:KO', 'fundamentals?symbol=NYSE:F', 'fundamentals?symbol=NYSE:AA', 'fundamentals?symbol=NYSE:BRK.B', 'fundamentals?symbol=NASDAQ:NVDA', 'fundamentals?symbol=NASDAQ:AAL', 'fundamentals?symbol=NASDAQ:NONE', 'fundamentals?symbol=BINANCE:BTCUSDT', 'fundamentals', 'fundamentals/summary?symbols=NASDAQ:AAPL,NYSE:KO,NASDAQ:AAL,NASDAQ:NONE,NASDAQ:AAPL', 'fundamentals/earnings?symbols=NASDAQ:AAPL,NYSE:KO,NASDAQ:AAL', 'fundamentals/summary', 'funds?symbol=ARCA:SPY', 'funds?symbol=NASDAQ:QQQ', 'funds?symbol=ARCA:GLD', 'funds?symbol=NASDAQ:AAPL', 'funds']) await both(`/api/${p}`);
  if (hour === 'regular' || process.argv[2]) {
    for (const x of ['DGS10', 'NASDAQ100', 'SP500', 'CPIAUCSL', 'cboe:VIX', 'ecb:DXY', 'ecb:USDKRW', 'bist:XU100', 'bist:XU100USD', 'bistfund:ZPX30', 'ounce:GOLD', 'ounce:SILVER', 'cot:COT_067651_F_OI', 'cot:COT_067651_FO_NCP_SPREAD', 'cot:COT3_13874A_F_LMP_L', 'cot:COT2_067651_F_SP_S', 'cot:COT_067651_F_CON_NET_LT_4_L_OLD', 'cot:COT_067651_F_TT', 'cot:COT_067651_F_CP_L', 'cot:COT_123456_F_OI', 'cot:COT3_13874A_F_OI_OLD', 'cot:COT_067651_F_NOPE_L', 'cot:COT_067651_F_OI_L', 'nope', '']) await both(`/api/index/rates?series=${x}&limit=20000`);
    for (const x of ['rates?series=DGS10', `rates?series=DGS10&end=${Date.UTC(2025, 5, 1)}&limit=5`, 'rates?series=DGS10&end=x', 'status', 'nope', 'bars?symbol=NDX&interval=1h', 'bars?symbol=NDX&interval=1d&limit=5000', 'bars?symbol=GOLD&interval=5m&limit=300', `bars?symbol=GOLD&interval=1h&limit=300&end=${Date.UTC(2026, 9, 1)}`, 'bars?symbol=NDX&interval=2d', 'bars?symbol=RUT&interval=1d', 'bars?symbol=GOLD&interval=5m&limit=100', 'bars?symbol=EURUSD&interval=1d&end=x']) await both(`/api/index/${x}`);
    for (const x of ['2026-12-20', '2026-12-20,2019-06-02,2026-01-01', '1989-01-01', '', '2026-13-01', 'x', '2030-01-01']) await both(`/api/yields?on=${x}`);
    await both('/api/crypto/stock-tokens');
  }
  const p0 = price('AAPL', Date.parse(at)); const [chain] = await Promise.all(['today', 'rust'].map((n) => get(n, '/api/us/options/chain?symbol=AAPL')));
  for (const p of ['chain?symbol=AAPL', `chain?symbol=AAPL&expiry=${chain.body.expiries?.[3]}`, `chain?symbol=AAPL&expiry=${chain.body.expiries?.[0]}`, 'chain?symbol=BRK.B', 'chain?symbol=AAPL&expiry=2020-01-01', 'chain?symbol=OTCX', 'chain?symbol=', `outlook?symbol=AAPL&horizon=30&price=${p0}`, `outlook?symbol=AAPL&horizon=0&price=${p0}`, `outlook?symbol=AAPL&horizon=10000&price=1`, `outlook?symbol=AAPL&horizon=8&price=${p0}`, 'outlook?symbol=AAPL&horizon=7', 'outlook?symbol=OTCX&horizon=7&price=4']) await both(`/api/us/options/${p}`);
  // Live: the same trades are sent to both, and what each open tab hears is compared.
  tape.said.length = 0; tape.greet = (s, m) => { if (m.action === 'auth') s.send([{ T: 'success', msg: 'authenticated' }]); if (m.action === 'subscribe') m.trades.forEach((t) => s.trades.add(t)); if (m.action === 'unsubscribe') m.trades.forEach((t) => s.trades.delete(t)); if (m.trades) s.send([{ T: 'subscription', trades: [...s.trades], quotes: [], bars: [] }]); };
  const tab = (n, path) => { const x = { text: '' }; x.req = http.get({ host: '127.0.0.1', port: servers[n], path, agent: false }, (r) => r.on('data', (d) => (x.text += d))); x.req.on('error', () => {}); return x; };
  const heard = (x) => { const trades = [], quotes = {}; const perps = {}; for (const e of x.text.split('\n\n')) { const [a, b] = e.split('\n'); if (a === 'event: trades') trades.push(...JSON.parse(b.slice(6))); if (a === 'event: quotes') for (const q of JSON.parse(b.slice(6))) quotes[q.s] = q; if (a?.startsWith('event: index-')) for (const q of JSON.parse(b.slice(6))) perps[`${a} ${q.s}@${q.i}`] = q; } return { trades, perps, quotes: Object.fromEntries(Object.entries(quotes).sort()) }; };
  calls.length = 0;
  const tabs = {}; for (const n of ['today', 'rust']) tabs[n] = [tab(n, `/api/stream?chart=AAPL&watch=${names.join(',')},ZZZ&index=NDX,GOLD@1m,EURUSD,NOPE,NDX@2d`), tab(n, '/api/us/stream?chart=MSFT,KO&watch=')];
  await sleep(2600);
  const first = Date.parse(at) + 3000;
  const perps = [...tape.sockets].filter((s) => s.path.includes('hyperliquid'));
  check('indices followed', ...[0, 1].map((i) => tape.said.filter(([s]) => s === perps[i]).map(([, m]) => JSON.stringify(m)).sort()));
  for (let i = 0; i < 20; i++) { for (const s of perps) { for (const [, m] of tape.said.filter((x) => x[0] === s && x[1].method === 'subscribe')) { const { type, coin, interval } = m.subscription; s.send(type === 'candle' ? { channel: 'candle', data: { t: first - (first % 6e4), T: 0, s: coin, i: interval, o: '10', h: String(11 + i), l: '9', c: String(10 + i / 7), v: String(i), n: 1 } } : { channel: 'activeAssetCtx', data: { coin, ctx: { midPx: i % 5 === 4 ? null : String(100 + i), markPx: '99.5', prevDayPx: '98' } } }); } } await sleep(10); }
  for (let i = 0; i < 40; i++) { const list = names.slice(0, 6).map((S, k) => ({ T: 't', S, p: price(S, first + i * 1e6) + k / 100, s: 10 + i, t: new Date(first + i * 50).toISOString().replace('Z', '456Z'), c: ['@'] })); for (const s of tape.sockets) if (s.path.includes('alpaca')) s.send(list.filter((t) => s.trades.has(t.S))); await sleep(15); }
  await sleep(3500);
  check('live trades and quotes', ...['today', 'rust'].map((n) => tabs[n].map(heard).map((x) => ({ trades: x.trades, perps: x.perps, quotes: Object.fromEntries(Object.entries(x.quotes).map(([k, q]) => [k, q])) }))));
  const followed = [...tape.sockets].filter((s) => s.path.includes('alpaca')).map((s) => [...s.trades].sort().join()); check('stocks followed on the stream', [2, followed[0]], [followed.length, followed[1]]);
  for (const s of tape.sockets) if (s.path.includes('alpaca')) s.send([{ T: 'error', code: 402, msg: 'auth failed' }]); await sleep(200); await both('/api/us/status');
  const kinds = (who) => [...new Set(calls.filter((c) => c.who === who).map((c) => `${c.path} ${c.query.feed} ${c.query.symbols?.length}`))].sort(); check('kinds of calls for live prices', kinds('today'), kinds('rust'));
  for (const n of ['today', 'rust']) tabs[n].forEach((x) => x.req.destroy());
  console.log(`${hour}: answers took ${Math.round(spent.today)} ms today, ${Math.round(spent.rust)} ms in Rust`);
  for (const k of Object.values(kids)) k.kill('SIGTERM');
  await sleep(400); tape.sockets.forEach((s) => s.end()); up.closeAllConnections(); await new Promise((r) => up.close(r));
  if (/panic|trap|rust failure/i.test(logs.rust)) { bad++; console.log(logs.rust.slice(-800)); }
}
console.log(`${same} the same, ${bad} different`);
process.exit(bad ? 1 : 0);
