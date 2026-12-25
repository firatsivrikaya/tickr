// Uses tickr as a person would on a real Windows or Mac that nobody needs afterwards: it writes to their own folders and opens
// their browser. `node real.mjs <mock.mjs> <the program> <folder for pictures>`, where the program can also make releases.
import { spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const [mock, program, out] = process.argv.slice(2).map((p) => resolve(p)), isMac = process.platform === 'darwin', url = 'http://127.0.0.1:8787';
const { open, tape } = await import(pathToFileURL(mock));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (is, ms = 60000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(200)) if (await is()) return true; return false; };
let bad = 0;
const check = (what, is) => { console.log(is ? 'ok ' : 'NOT', what); bad += !is; };
const ahead = Math.round((Date.parse('2026-12-22T16:07:20Z') - Date.now()) / 1000) * 1000;
await open(8903, ahead);
tape.greet = (s, m) => { if (m.action === 'auth') s.send([{ T: 'success', msg: 'authenticated' }]); if (m.trades) { m.trades.forEach((t) => s.trades.add(t)); s.send([{ T: 'subscription', trades: m.trades }]); } };
setInterval(() => { for (const s of tape.sockets) if (s.path.includes('alpaca') && s.trades.has('MSFT')) s.send([{ T: 't', S: 'MSFT', p: 243, s: 5, t: new Date(Date.now() + ahead).toISOString() }]); }, 1000);
mkdirSync(out, { recursive: true });
const SHOOT = 'Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $s=[Windows.Forms.SystemInformation]::VirtualScreen; $b=New-Object Drawing.Bitmap $s.Width,$s.Height; [Drawing.Graphics]::FromImage($b).CopyFromScreen($s.Location,[Drawing.Point]::Empty,$s.Size); $b.Save($env:SHOT)';
const shoot = (name) => { const to = join(out, `${name}.png`), r = isMac ? spawnSync('screencapture', ['-x', to]) : spawnSync('powershell', ['-NoProfile', '-Command', SHOOT], { env: { ...process.env, SHOT: to } }); if (r.status) console.log('no picture:', String(r.stderr).slice(0, 300)); };

const home = isMac ? join(homedir(), 'Library/Application Support/tickr') : join(process.env.LOCALAPPDATA, 'tickr');
if (existsSync(home)) throw new Error(`${home} is somebody's`);
const base = mkdtempSync(join(tmpdir(), 'tickr-real-')), name = isMac ? 'tickr' : 'tickr.exe', newer = join(home, 'desktop/versions/0.3.0', isMac ? 'tickr.app/Contents/MacOS/tickr' : name);
const key = join(base, 'key.pem');
writeFileSync(key, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));
for (const [version, folder] of [['0.2.0', 'old'], ['0.3.0', 'new']]) { const r = spawnSync(program, ['release', version, 'http://127.0.0.1:9100/releases', key, join(base, folder)], { encoding: 'utf8' }); console.log(r.stdout, r.stderr); }
let installed = join(base, 'old/tickr', name);
if (isMac) {
  // As it is installed: in an app, with what it says of itself among the app's resources.
  cpSync(join(program, '../../..'), '/Applications/tickr.app', { recursive: true });
  cpSync(join(base, 'old/tickr/release.json'), '/Applications/tickr.app/Contents/Resources/release.json');
  spawnSync('codesign', ['--force', '--deep', '--sign', '-', '/Applications/tickr.app']);
  installed = '/Applications/tickr.app/Contents/MacOS/tickr';
}
createServer((q, r) => { const f = q.url.split('/').pop(); try { r.end(readFileSync(join(base, 'new', f))); } catch { r.statusCode = 404; r.end(); } }).listen(9100, '127.0.0.1');

// What an earlier tickr leaves: its folder with keys, and charts in the browser under its address.
mkdirSync(join(home, 'data'), { recursive: true });
writeFileSync(join(home, '.env.local'), 'ALPACA_KEY_ID=KEYKEYKEY\nALPACA_SECRET_KEY=SECRET\n');
const pane = { symbol: 'NASDAQ:MSFT', interval: '4h', chartType: 'candles', indicators: [{ uid: 'a', id: 'rsi', params: { length: 9 } }], scaleMode: 'linear' };
const left = { 'tickr-chart': JSON.stringify({ layout: '1', activePane: 0, panes: [pane] }), 'tickr:drawings:v1:NASDAQ:MSFT': JSON.stringify([{ id: 'line', kind: 'hline', price: 240, label: 'Mine' }]) };
let isLeft = false;
const earlier = createServer((q, r) => { if (q.url === '/done') { isLeft = true; return r.end(); } if (q.url !== '/') { r.statusCode = 404; return r.end(); } r.setHeader('content-type', 'text/html'); r.end(`<script>for (const [k, v] of Object.entries(${JSON.stringify(left)})) localStorage[k] = v; fetch('/done')</script>earlier tickr`); });
await new Promise((ok) => earlier.listen(8787, '127.0.0.1', ok));
const chrome = isMac ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
spawn(chrome, ['--no-first-run', '--no-default-browser-check', `--app=${url}/`], { stdio: 'ignore', detached: true }).unref();
check('an earlier tickr was used in Chrome', await until(() => isLeft, 90000));
// Browsers write what a page keeps some seconds later.
await sleep(8000);
earlier.closeAllConnections(); earlier.close();
// Its window is in the way of the pictures.
if (isMac) spawnSync('osascript', ['-e', 'tell application "System Events" to set visible of process "Google Chrome" to false']); else spawnSync('taskkill', ['/IM', 'chrome.exe']);
await sleep(3000);

const env = { ...process.env, TICKR_UPSTREAM: 'http://127.0.0.1:8903', TICKR_AHEAD: String(ahead), TICKR_TRACE: '1' };
const start = () => { const kid = spawn(installed, [], { env }); kid.said = ''; for (const o of [kid.stdout, kid.stderr]) o.on('data', (d) => (kid.said += d)); kid.on('error', (e) => (kid.said += e)); return kid; };
const get = (path, how) => fetch(`${url}${path}`, how).then((r) => r.json(), () => null);
const kept = () => { try { return JSON.parse(readFileSync(join(home, 'desktop/settings.json'), 'utf8')); } catch { return {}; } };
const running = () => (isMac ? spawnSync('pgrep', ['-f', 'MacOS/tickr|versions/.*/tickr'], { encoding: 'utf8' }).stdout.trim() : /tickr\.exe/.test(spawnSync('tasklist', ['/FI', 'IMAGENAME eq tickr.exe'], { encoding: 'utf8' }).stdout));
const stop = async () => { await get('/api/stop', { method: 'POST' }); await sleep(1500); if (isMac) spawnSync('pkill', ['-f', 'MacOS/tickr|versions/.*/tickr']); else spawnSync('taskkill', ['/F', '/IM', 'tickr.exe']); await until(() => !running(), 10000); };
let app = start();
check('the server starts and answers', await until(async () => (await get('/api/about'))?.program === 'tickr-rust'));
await sleep(1500);
shoot('1-first-start');
check('the charts come over from the browser', await until(() => 'tickr-chart' in kept() && !('tickr-moving' in kept())));
await sleep(6000);
shoot('2-with-the-charts');
const now = JSON.parse(kept()['tickr-chart'] ?? '{}').panes?.[0];
check(`they are the ones left there: ${now?.symbol} ${now?.interval} ${now?.indicators?.[0]?.id}`, now?.symbol === 'NASDAQ:MSFT' && now.interval === '4h' && now.indicators[0]?.params.length === 9);
check('so is the drawing', kept()['tickr:drawings:v1:NASDAQ:MSFT']?.includes('240') === true);
check('the keys left are used', (await get('/api/us/status'))?.configured === true);

const line = spawn(installed, ['mcp'], { env });
let told = '';
line.stdout.on('data', (d) => (told += d));
line.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x', version: '1' } } })}\n`);
check('an AI client gets in', await until(() => told.includes('"serverInfo"'), 15000));
line.stdin.end();

const alert = { id: 'a1', symbol: 'NASDAQ:MSFT', condition: 'above', price: 1, repeat: false, active: true, created: Date.now() + ahead, message: 'It works & "quotes" $(whoami) stay words' };
await get('/api/alerts', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ set: [alert], remove: [] }) });
check('an alert fires', await until(async () => (await get('/api/alerts/log'))?.length > 0));
await sleep(2500);
shoot('3-alert');

check('a newer version is fetched', await until(() => existsSync(newer)));
shoot('4-newer-version');
await stop();
check('it all ends', !running());
app = start();
check('and the newer one starts next time', await until(async () => (await get('/api/about'))?.version === '0.3.0'));
await sleep(6000);
shoot('5-newer-started');
check('its window opened', existsSync(newer) && !existsSync(join(home, 'desktop/versions/0.3.0/starting')));
if (bad) { console.log(app.said.slice(-2000)); for (const f of [join(home, 'server.log')]) if (existsSync(f)) console.log(readFileSync(f, 'utf8').slice(-2000)); console.log(existsSync(home) && readdirSync(home, { recursive: true }).slice(0, 60).join('\n')); }
await stop();
console.log(bad ? `${bad} wrong` : 'all right');
process.exit(bad ? 1 : 0);
