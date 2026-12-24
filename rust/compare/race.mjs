// One run of race.sh. Everything is timed from the outside: when a process was started, when a key was sent, when the chart was
// there. Each has a desktop nobody sees and the same made-up markets.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const work = process.env.LOOK_WORK, which = process.argv[2], port = 8902, root = join(import.meta.dirname, '../..');
const { open, tape, print } = await import(`${work}/mock.mjs`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => performance.now();
const tell = (what, v) => console.log(JSON.stringify([which, what, Math.round(v * 100) / 100]));
const ahead = Math.round((Date.parse('2026-12-22T16:07:20Z') - Date.now()) / 1000) * 1000;
await open(8903, ahead);
tape.greet = (s, m) => {
  if (m.action === 'auth') s.send([{ T: 'success', msg: 'authenticated' }]);
  if (m.trades) { m.trades.forEach((t) => s.trades.add(t)); s.send([{ T: 'subscription', trades: m.trades }]); }
};
const base = mkdtempSync(join(tmpdir(), 'tickr-race-')), run = `/run/user/${process.env.DESK_UID}`;
mkdirSync(join(base, 'data'), { recursive: true });
const env = { PATH: process.env.PATH, HOME: base, PORT: String(port), TICKR_HOME: base, TICKR_DATA_DIR: join(base, 'data'), TICKR_UPSTREAM: 'http://127.0.0.1:8903', TICKR_AHEAD: String(ahead), ALPACA_KEY_ID: 'KEYKEYKEY', ALPACA_SECRET_KEY: 'SECRET' };
writeFileSync(join(base, 'sway.conf'), 'output HEADLESS-1 resolution 1360x820 position 0 0 scale 1\ndefault_border none\n');
const screens = () => readdirSync(run).filter((f) => /^wayland-\d+$/.test(f)), old = screens();
const seat = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_RUNTIME_DIR: run, WLR_BACKENDS: 'headless', WLR_LIBINPUT_NO_DEVICES: '1' };
const sway = spawn('sway', ['-c', join(base, 'sway.conf')], { env: seat, stdio: 'ignore' });
let screen;
for (let i = 0; i < 60 && !screen; i++) { await sleep(50); screen = screens().find((f) => !old.includes(f)); }
await sleep(500);
const desk = { ...seat, WAYLAND_DISPLAY: screen }, quiet = { stdio: 'ignore' };
const stat = (p) => { const s = readFileSync(`/proc/${p}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2).split(' '); };
const all = () => readdirSync('/proc').filter((x) => /^\d+$/.test(x)).map(Number).sort((a, b) => a - b);
process.on('exit', () => sway.kill());
const family = (pid) => [pid, ...all().filter((p) => { try { return Number(stat(p)[1]) === pid; } catch { return false; } }).flatMap(family)];
const total = (pids, of) => pids.reduce((sum, p) => { try { return sum + of(p); } catch { return sum; } }, 0);
const memory = (pids) => total(pids, (p) => Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${p}/smaps_rollup`, 'utf8'))[1]) / 1024);
const cpu = (pids) => total(pids, (p) => Number(stat(p)[11]) + Number(stat(p)[12]));
const named = (words) => all().find((p) => { try { return words(readFileSync(`/proc/${p}/cmdline`, 'utf8')); } catch { return false; } });
const up = async () => { for (;;) { try { await fetch(`http://127.0.0.1:${port}/api/health`); return; } catch { await sleep(1); } } };
const type = (...a) => new Promise((ok) => spawn('wtype', a, { env: desk, stdio: 'ignore' }).on('exit', ok));
const began = now();
let server;
if (which !== 'rust') {
  server = which === 'today' ? spawn(process.execPath, ['--import', join(root, 'rust/compare/mock/detour.mjs'), join(root, 'server/index.ts')], { env, cwd: base, ...quiet }) : spawn(join(process.env.BLOOD, 'blood/bin/tickr-server'), [], { env, cwd: base, ...quiet });
  await up();
}
const chromium = which === 'today' && createRequire(join(process.env.PW, 'package.json'))('playwright').chromium;
// Opens the window and waits for its chart. Gives what switches to another symbol and tells how long that took from the key on.
async function start(name) {
  if (which === 'today') {
    const context = await chromium.launchPersistentContext(join(base, 'profile'), { headless: false, executablePath: '/usr/bin/chromium', env: desk, viewport: null, args: ['--no-sandbox', '--ozone-platform=wayland', `--app=http://127.0.0.1:${port}/`, '--window-size=1360,820', '--disable-background-networking', '--proxy-server=127.0.0.1:1', '--proxy-bypass-list=127.0.0.1'] });
    let page;
    for (; !page; await sleep(1)) page = context.pages().find((p) => p.url().includes(String(port)));
    if (process.env.LOOK) { await sleep(5000); console.log(await page.evaluate(() => document.querySelector('.legend')?.textContent + location.href)); await new Promise((ok) => spawn('grim', ['/tmp/look/race.png'], { env: desk }).on('exit', ok)); }
    await page.waitForFunction((n) => { const t = document.querySelector('.legend')?.textContent ?? ''; return t.includes(n) && /C\s*[\d,.]+/.test(t); }, name, { polling: 'raf' });
    const pick = async (text, name) => {
      await page.keyboard.type(text); await sleep(900);
      await page.evaluate((n) => { window.took = 0; addEventListener('keydown', () => { const t = performance.now(), look = () => { const x = document.querySelector('.legend')?.textContent ?? ''; if (x.includes(n) && /C\s*[\d,.]+/.test(x)) window.took = performance.now() - t; else requestAnimationFrame(look); }; look(); }, { once: true, capture: true }); }, name);
      await page.keyboard.press('Enter');
      return (await page.waitForFunction(() => window.took)).jsonValue();
    };
    return { pid: named((c) => c.includes('--app=http') && !c.includes('--type=')), pick, close: () => context.close() };
  }
  const rust = which === 'rust';
  const app = spawn(rust ? join(root, 'rust/target/release/tickr') : join(process.env.BLOOD, 'blood/bin/tickr'), [], { env: { ...(rust ? env : {}), ...desk, HOME: base, TICKR_TRACE: '1', TICKR_PORT: String(port), TICKR_AHEAD: String(ahead), TICKR_ASSETS: join(process.env.BLOOD ?? '', 'blood/app') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let waiting = [], took = 0;
  const hear = (stream) => { let said = ''; stream.on('data', (d) => { said += d; const lines = said.split('\n'); said = lines.pop(); for (const l of lines) if (l.startsWith(rust ? 'chart' : 'shown')) { took = rust ? Number(l.split(' ')[2]) : Number(l.split(' ')[1]) / 1000; waiting.splice(0).forEach((f) => f()); } }); };
  hear(app.stdout); hear(app.stderr);
  const shown = () => new Promise((ok) => waiting.push(ok));
  await shown();
  const pick = async (text) => { await type('-s', '80', text); await sleep(900); const there = shown(); await type('-s', '80', '-k', 'Return'); await there; return took; };
  return { pid: app.pid, pick, close: () => app.kill('SIGTERM') };
}
let t = now(), app = await start('AAPL');
tell('from nothing to a chart, ms', now() - began);
await sleep(1500);
tell('switch to another symbol, ms', await app.pick('msft', 'MSFT')); await sleep(800);
tell('and to one more, ms', await app.pick('nvda', 'NVDA')); await sleep(800);
tell('and back, ms', await app.pick('msft', 'MSFT')); await sleep(4000);
const window_ = family(app.pid), serves = server?.pid ?? all().findLast((p) => { try { return readFileSync(`/proc/${p}/cmdline`, 'utf8').endsWith('release/tickr\0serve\0'); } catch { return false; } });
const own = window_.filter((p) => p !== serves), a = cpu(own), b = cpu([serves]), from = now();
await sleep(10000);
const s = (now() - from) / 1000;
tell('idle window, % of a core', (cpu(own) - a) / s);
tell('idle server, % of a core', (cpu([serves]) - b) / s);
tell('memory of the window, MB', memory(own));
tell('memory of the server, MB', memory(family(serves)));
await app.close(); await sleep(1500);
if (which === 'today') for (const l of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) rmSync(join(base, 'profile', l), { force: true });
t = now(); app = await start('MSFT');
tell('window opened again, ms', now() - t);
await sleep(500); await app.close(); process.kill(serves); sway.kill(); await sleep(500);
rmSync(base, { recursive: true, force: true });
process.exit(0);
