// Does what a file says to today's app or the Rust one, and takes pictures. See look.sh.
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const [which, steps] = process.argv.slice(2), work = process.env.LOOK_WORK, out = process.env.LOOK_OUT;
const { open, tape, print } = await import(`${work}/mock.mjs`);
const root = join(import.meta.dirname, '../..'), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ahead = Math.round((Date.parse('2026-12-22T16:07:20Z') - Date.now()) / 1000) * 1000;
await open(8903, ahead); tape.greet = (s, m) => { if (m.action === 'auth') s.send([{ T: 'success', msg: 'authenticated' }]); if (m.trades) { m.trades.forEach((t) => s.trades.add(t)); s.send([{ T: 'subscription', trades: m.trades }]); } };
const base = mkdtempSync(join(tmpdir(), 'look-')); mkdirSync(join(base, 'data'), { recursive: true }); if (which === 'today') cpSync(`${work}/dist`, join(base, 'dist'), { recursive: true });
if (process.env.SETTINGS) writeFileSync(join(base, 'data/settings.json'), readFileSync(process.env.SETTINGS));
const pass = () => Object.fromEntries(['SIZE', 'DPR', 'TZ', 'LANG', 'XDG_DOWNLOAD_DIR'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
const env = { PATH: process.env.PATH, HOME: base, PORT: '8902', TICKR_HOME: base, TICKR_DATA_DIR: join(base, 'data'), TICKR_UPSTREAM: 'http://127.0.0.1:8903', TICKR_AHEAD: String(ahead), ALPACA_KEY_ID: 'KEYKEYKEY', ALPACA_SECRET_KEY: 'SECRET' };
const server = spawn(join(root, 'rust/target/release/tickr-server'), [], { env, cwd: base, stdio: ['ignore', 'inherit', 'inherit'] });
for (let i = 0; i < 100; i++) { try { await fetch('http://127.0.0.1:8902/api/health'); break; } catch { await sleep(50); } }
const roll = setInterval(() => { const at = Date.now() + ahead, n = Math.floor(at / 200); for (const s of tape.sockets) { const list = new URL(s.path, 'http://x').searchParams.get('streams')?.split('/') ?? []; for (const name of list) { const pair = name.split('@')[0].toUpperCase(), say = (data) => s.send({ stream: name, data }); s.last ??= n; if (name.endsWith('aggTrade')) { for (let a = s.last + 1; a <= n; a++) say(print(pair, a)); s.last = n; } if (name.endsWith('markPrice')) say({ r: '0.00012', T: at + 9e6 }); if (name.includes('depth')) { s.u ??= 1000; say({ U: s.u + 1, u: s.u + 2, b: [], a: [] }); s.u += 2; } } } }, 400);
if (which === 'rust') {
  const app = spawn(join(root, 'rust/target/release/examples/look'), [steps], { env: { ...env, ...pass(), LOOK_HOME: join(base, 'app'), LOOK_OUT: out }, stdio: 'inherit' });
  await new Promise((r) => app.on('exit', r));
  server.kill();
  process.exit(app.exitCode ?? 1);
}
const size = process.env.SIZE ?? '1360,820';
const chrome = spawn('/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-web-security', `--window-size=${size}`, '--remote-debugging-port=9333', `--user-data-dir=${base}/chrome`, 'about:blank'], { stdio: 'ignore' });
let page; for (let i = 0; i < 100 && !page; i++) { await sleep(100); try { page = (await (await fetch('http://127.0.0.1:9333/json')).json()).find((p) => p.type === 'page'); } catch {} }
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const waits = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.method === 'Runtime.exceptionThrown') console.log('ERR', d.params.exceptionDetails.exception?.description); if (d.id) { waits.get(d.id)(d.result ?? d.error); waits.delete(d.id); } };
const cdp = (method, params = {}) => new Promise((r) => { waits.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
await cdp('Page.enable'); await cdp('Runtime.enable');
const [w, h] = size.split(',').map(Number); await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: Number(process.env.DPR ?? 1), mobile: false });
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `{const base='http://127.0.0.1:8903';const to=(url)=>{const u=new URL(String(url),location.href);return u.hostname==='127.0.0.1'?String(u):base+'/'+u.host+u.pathname+u.search};const {fetch:real,WebSocket:Socket,Date:Clock}=globalThis;globalThis.fetch=(url,init)=>real(to(url.url??url),init);globalThis.WebSocket=class extends Socket{constructor(url,p){super(to(url).replace(/^http/,'ws'),p)}};const ahead=${ahead};globalThis.Date=class extends Clock{constructor(...a){if(a.length)super(...a);else super(Clock.now()+ahead)}static now(){return Clock.now()+ahead}}}` });
await cdp('Page.navigate', { url: 'http://127.0.0.1:8902/' + (process.env.QUERY ?? '') }); await sleep(3000);
const mouse = (type, x, y, button = 'left', clickCount = 1) => cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : button, clickCount });
// Every piece of text a person can see: what is under its own middle is it, or holds it, and nothing it scrolls in cuts it off.
const seen = `() => {
  const out = [], put = (words, r, el) => { words = words.replace(/\\s+/g, ' ').trim(); if (!words || !r.width) return; const x = r.x + r.width / 2, y = r.y + r.height / 2, top = document.elementFromPoint(x, y); for (let up = el.parentElement; up; up = up.parentElement) { const b = up.getBoundingClientRect(); if (getComputedStyle(up).overflowY !== 'visible' && (y < b.top || y > b.bottom)) return; } if (top && (top === el || el.contains(top) || top.contains(el))) out.push({ words, x, y }); };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.nodeType === 3) { const el = n.parentElement; if (['SCRIPT', 'STYLE', 'OPTION', 'TITLE'].includes(el.tagName)) continue; const range = document.createRange(); range.selectNodeContents(n); const all = range.getClientRects(); if (all.length) put(n.data, all[0], el); }
    else if (n.tagName === 'SELECT') put(n.selectedOptions[0]?.text ?? '', n.getBoundingClientRect(), n);
    else if (n.tagName === 'INPUT' && !['checkbox', 'radio', 'color', 'range', 'file'].includes(n.type) || n.tagName === 'TEXTAREA') put(n.value || n.placeholder, n.getBoundingClientRect(), n);
  }
  return out;
}`;
const doing = {
  click: async (x, y) => { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); },
  right: async (x, y) => { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, 'right'); await mouse('mouseReleased', x, y, 'right'); },
  move: (x, y) => mouse('mouseMoved', x, y),
  drag: async (a, b, c, d) => { await mouse('mouseMoved', a, b); await mouse('mousePressed', a, b); for (let k = 1; k <= 8; k++) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a + (c - a) * k / 8, y: b + (d - b) * k / 8, button: 'left', buttons: 1 }); await mouse('mouseReleased', c, d); },
  type: (...t) => cdp('Input.insertText', { text: t.join(' ') }),
  key: async (k, mods = 0) => { const codes = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Delete: 46, Backspace: 8 }; const p = { key: k, code: k.length === 1 ? 'Key' + k.toUpperCase() : k, windowsVirtualKeyCode: codes[k] ?? k.toUpperCase().charCodeAt(0), modifiers: Number(mods), text: k.length === 1 && !Number(mods) ? k : undefined }; await cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...p }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...p }); },
  wait: (ms) => sleep(ms),
  // The same as the Rust one's: presses what shows these words, runs a command by its name, and lists all words in sight.
  press: async (...t) => { const at = await cdp('Runtime.evaluate', { expression: `(${seen})().find((w) => w.words === ${JSON.stringify(t.join(' '))})`, returnByValue: true }); const w = at.result?.value; if (!w) return console.log(`nothing says ${JSON.stringify(t.join(' '))}`); await doing.click(w.x, w.y); await sleep(60); },
  do: async (...t) => { await doing.key('k', 2); await sleep(500); await doing.type(...t); await sleep(400); await doing.key('Enter'); await sleep(700); },
  words: async (name) => { const r = await cdp('Runtime.evaluate', { expression: `(${seen})().map((w) => w.words)`, returnByValue: true }); writeFileSync(`${out}/${name}.words`, (r.result?.value ?? []).join('\n')); },
  js: async (...t) => { const r = await cdp('Runtime.evaluate', { expression: t.join(' '), awaitPromise: true, returnByValue: true }); console.log(r.result?.value ?? r.exceptionDetails?.exception?.description ?? ''); },
  css: async (sel) => { await doing.js(`(()=>{const b=document.querySelector(${JSON.stringify(sel)});b?.scrollIntoView?.({block:'nearest'});b?.click();return b?'clicked':'none '+${JSON.stringify(sel)}})()`); },
  shot: async (name) => { const r = await cdp('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${out}/${name}.png`, Buffer.from(r.data, 'base64')); },
};
for (const line of readFileSync(steps, 'utf8').split('\n').filter((l) => l && !l.startsWith('#'))) { const [name, ...rest] = line.split(' '); await doing[name](...(['type', 'js', 'css', 'shot', 'key', 'press', 'do', 'words'].includes(name) ? (name === 'css' ? [rest.join(' ')] : rest) : rest.map(Number))); }
chrome.kill(); server.kill(); await sleep(200); process.exit(0);
