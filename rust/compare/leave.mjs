// Checks that a load of many pages stops once everyone who asked for it has left, and goes on while one still waits; the same
// for a request an AI client calls off. Run through serve.sh, which cuts everything off from the internet.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const base = mkdtempSync(join(tmpdir(), 'tickr-leave-')); mkdirSync(join(base, 'data')); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pages = {}, day = 86400000, start = Date.parse('2020-01-01T05:00:00Z');
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), s = u.searchParams.get('symbols');
  if (!u.pathname.endsWith('/v2/stocks/bars')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(u.pathname.includes('calendar') || u.pathname.includes('assets') ? '[]' : '{}'); }
  const page = Number(u.searchParams.get('page_token') ?? 0), slow = u.searchParams.get('sort') === 'desc' && u.searchParams.get('feed') === 'sip';
  if (slow) { pages[s] = (pages[s] ?? 0) + 1; await sleep(500); }
  res.end(JSON.stringify({ bars: { [s]: [{ t: new Date(start - page * day).toISOString(), o: 1, h: 1, l: 1, c: 1, v: 1 }] }, next_page_token: slow && page < 30 ? String(page + 1) : null }));
}).listen(8907);
const server = spawn(join(process.env.TICKR_ROOT, 'rust/target/release/tickr-server'), [], { env: { PATH: process.env.PATH, HOME: base, PORT: '8908', TICKR_HOME: base, TICKR_DATA_DIR: join(base, 'data'), TICKR_UPSTREAM: 'http://127.0.0.1:8907', ALPACA_KEY_ID: 'KEYKEYKEY', ALPACA_SECRET_KEY: 'SECRET' }, stdio: 'ignore' });
for (let i = 0; i < 100; i++) { try { await fetch('http://127.0.0.1:8908/api/health'); break; } catch { await sleep(50); } }
let bad = 0; const check = (what, good) => { console.log(`${good ? 'ok ' : 'BAD'} ${what}`); if (!good) bad++; };
const ask = (s) => { let done; const answered = new Promise((r) => (done = r)); const req = http.get({ port: 8908, host: '127.0.0.1', agent: false, path: `/api/us/bars?symbol=${s}&interval=1d&limit=1000` }, (res) => { let t = ''; res.on('data', (d) => (t += d)); res.on('end', () => done([res.statusCode, t])); }); req.on('error', () => done(null)); return { req, answered }; };
const all = ask('AAA'); check('a load someone waits for has every page', (await all.answered)[0] === 200 && pages.AAA === 4);
const one = ask('BBB'); await sleep(600); one.req.destroy(); await sleep(2500); check(`one nobody waits for stops (${pages.BBB} of 4 pages)`, pages.BBB < 4);
const again = ask('BBB'); check('and starts anew for the next who asks', (await again.answered)[0] === 200);
const first = ask('CCC'); await sleep(400); const second = ask('CCC'); await sleep(200); first.req.destroy(); { const [status] = await second.answered; check(`one of two leaving changes nothing (${status}, ${pages.CCC} of 4 pages)`, status === 200 && pages.CCC === 4); };
const ai = net.connect(join(base, 'data/mcp.sock')); let heard = ''; ai.on('data', (d) => (heard += d)); const say = (m) => ai.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
say({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }); await sleep(200);
say({ id: 2, method: 'tools/call', params: { name: 'get_bars', arguments: { symbol: 'NASDAQ:DDD', interval: '1d', bars: 500 } } }); await sleep(600);
say({ method: 'notifications/cancelled', params: { requestId: 2 } }); say({ id: 3, method: 'ping' }); await sleep(2500);
check(`a request called off stops (${pages.DDD} pages) and isn't answered`, pages.DDD < 4 && !heard.includes('"id":2')); check('and the next one is', heard.includes('"id":3'));
server.kill('SIGTERM'); await sleep(300); rmSync(base, { recursive: true, force: true }); console.log(bad ? `${bad} wrong` : 'leave: all right'); process.exit(bad ? 1 : 0);
