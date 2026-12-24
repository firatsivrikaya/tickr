// Uses today's tickr in a real Chromium, then opens this one beside its data and checks that everything came along: still running
// at first, then closed; and that it says so when the browser has nothing. See moving.sh.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const work = process.env.LOOK_WORK, port = 8902, root = join(import.meta.dirname, '../..'), url = `http://127.0.0.1:${port}`;
const { open, tape } = await import(`${work}/mock.mjs`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ahead = Math.round((Date.parse('2026-12-22T16:07:20Z') - Date.now()) / 1000) * 1000;
await open(8903, ahead);
tape.greet = (s, m) => { if (m.action === 'auth') s.send([{ T: 'success', msg: 'authenticated' }]); if (m.trades) s.send([{ T: 'subscription', trades: m.trades }]); };
let bad = 0;
const check = (what, is) => { console.log(is ? 'ok ' : 'NOT', what); bad += !is; };
const until = async (is, ms = 30000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) if (await is()) return true; return false; };

const run = `/run/user/${process.env.DESK_UID}`, base = mkdtempSync(join(tmpdir(), 'tickr-moving-'));
writeFileSync(join(base, 'sway.conf'), 'output HEADLESS-1 resolution 1360x820 position 0 0 scale 1\ndefault_border none\n');
const screens = () => readdirSync(run).filter((f) => /^wayland-\d+$/.test(f)), old = screens();
const seat = { XDG_RUNTIME_DIR: run, WLR_BACKENDS: 'headless', WLR_LIBINPUT_NO_DEVICES: '1' };
const sway = spawn('sway', ['-c', join(base, 'sway.conf')], { env: { ...process.env, ...seat }, stdio: 'ignore' });
let screen;
await until(() => (screen = screens().find((f) => !old.includes(f))));
await sleep(500);
// Chromium's own sandbox doesn't work inside the one this runs in. Nothing else may open a real browser.
const bin = join(base, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'chromium'), '#!/bin/sh\nexec /usr/bin/chromium --no-sandbox --ozone-platform=wayland "$@"\n');
writeFileSync(join(bin, 'xdg-open'), `#!/bin/sh\necho "$@" >> ${base}/opened\n`);
for (const f of readdirSync(bin)) chmodSync(join(bin, f), 0o755);

function person(name) {
  const home = join(base, name), data = join(home, '.local/share/tickr');
  mkdirSync(data, { recursive: true });
  const env = { PATH: `${bin}:/usr/bin`, HOME: home, WAYLAND_DISPLAY: screen, XDG_RUNTIME_DIR: run, PORT: String(port), TICKR_UPSTREAM: 'http://127.0.0.1:8903', TICKR_AHEAD: String(ahead) };
  writeFileSync(join(data, '.env.local'), 'ALPACA_KEY_ID=KEYKEYKEY\nALPACA_SECRET_KEY=SECRET\n');
  const today = async () => {
    const { ALPACA_KEY_ID, ALPACA_SECRET_KEY } = { ALPACA_KEY_ID: 'KEYKEYKEY', ALPACA_SECRET_KEY: 'SECRET' };
    const kid = spawn(process.execPath, ['--import', join(root, 'rust/compare/mock/detour.mjs'), join(root, 'server/index.ts')], { env: { ...env, ALPACA_KEY_ID, ALPACA_SECRET_KEY, TICKR_HOME: data }, cwd: data, stdio: 'ignore' });
    await until(() => fetch(`${url}/api/alerts`).then((r) => r.ok, () => false));
    return kid;
  };
  const kept = () => { try { return JSON.parse(readFileSync(join(data, 'desktop/settings.json'), 'utf8')); } catch { return {}; } };
  const app = () => spawn(join(root, 'rust/target/release/tickr'), [], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  const picture = (f) => new Promise((ok) => spawn('grim', [join(work, `${f}.png`)], { env }).on('exit', ok));
  return { home, data, env, today, kept, app, picture };
}
const ended = (kid) => (kid.exitCode !== null ? null : new Promise((r) => { kid.on('exit', r); kid.kill('SIGTERM'); }));
const programs = () => readdirSync('/proc').filter((p) => { try { return readFileSync(`/proc/${p}/cmdline`, 'utf8').startsWith(join(root, 'rust/target/release/tickr')); } catch { return false; } }).map(Number);
const stop = async () => { programs().forEach((p) => process.kill(p, 'SIGTERM')); await until(() => programs().length === 0); };

const one = person('one');
const server = await one.today();
const { chromium } = createRequire(join(process.env.PW, 'package.json'))('playwright');
const context = await chromium.launchPersistentContext(join(one.home, '.config/chromium'), { headless: false, executablePath: '/usr/bin/chromium', env: one.env, viewport: null, args: ['--no-sandbox', '--ozone-platform=wayland'] });
const page = context.pages()[0] ?? (await context.newPage());
await page.goto(url);
await page.waitForFunction(() => document.querySelector('.legend')?.textContent.includes('C'));
await page.evaluate(() => {
  const chart = JSON.parse(localStorage['tickr-chart']);
  Object.assign(chart.panes[0], { symbol: 'NASDAQ:MSFT', interval: '4h', indicators: [{ uid: 'a', id: 'rsi', params: { length: 9 } }, { uid: 'b', id: 'script:supertrend', params: {} }] });
  localStorage['tickr-chart'] = JSON.stringify(chart);
  localStorage['tickr:drawings:v1:NASDAQ:MSFT'] = JSON.stringify([{ id: 'line', kind: 'hline', price: 240, label: 'Mine' }]);
  localStorage['tickr:layouts:v1'] = JSON.stringify([{ id: 'l', name: 'Never saved', updated: 1.78e12, ...chart }]);
  // As if the tab closed before it could send them.
  window.stop();
});
const held = await page.evaluate(() => ({ ...localStorage }));
await context.close();

let app = one.app();
await sleep(4000);
await one.picture('moving-1');
check('while the earlier one runs, nothing is taken yet', one.kept()['tickr-moving'] === 'true' && !existsSync(join(base, 'opened')));
await stop();
await ended(server);
app = one.app();
check('the charts come over', await until(() => 'tickr-chart' in one.kept() && !('tickr-moving' in one.kept())));
await sleep(5000);
await one.picture('moving-2');
const kept = one.kept(), pane = JSON.parse(kept['tickr-chart'] ?? '{"panes":[{}]}').panes[0];
check(`the chart is MSFT, 4h, RSI 9 and SuperTrend: ${pane.symbol} ${pane.interval} ${JSON.stringify(pane.indicators)}`, pane.symbol === 'NASDAQ:MSFT' && pane.interval === '4h' && pane.indicators?.[0]?.params.length === 9 && pane.indicators[1]?.id === 'script:supertrend');
check('the drawing is there', kept['tickr:drawings:v1:NASDAQ:MSFT']?.includes('"price":240'));
const lost = Object.keys(held).filter((k) => held[k] !== 'null' && !(k in kept));
check(`every key of the browser is there${lost.length ? `, but ${lost}` : ` (${Object.keys(held).length})`}`, lost.length === 0);
const lists = (s) => JSON.parse(s['tickr:settings:v2']).watchlists;
check('so are the watchlists', JSON.stringify(lists(kept)) === JSON.stringify(lists(held)));
const status = await fetch(`${url}/api/us/status`).then((r) => r.json());
check('and the Alpaca keys, without asking', status.configured === true);
check('what the browser had not sent yet reaches the server', await until(async () => JSON.stringify(await fetch(`${url}/api/settings`).then((r) => r.json())).includes('Never saved'), 10000));
await stop();
app = one.app();
await sleep(3000);
check('the second start asks nothing', !('tickr-moving' in one.kept()) && !existsSync(join(base, 'opened')));
await stop();

const two = person('two');
await ended(await two.today());
app = two.app();
check('a browser with nothing is followed by the usual one', await until(() => existsSync(join(base, 'opened')), 40000));
await until(() => false, 21000);
await two.picture('moving-3');
check('and it is asked for again next time', two.kept()['tickr-moving'] === 'true');
await stop();

const three = person('three');
app = three.app();
await sleep(3000);
check('someone new is asked nothing', !('tickr-moving' in three.kept()));
await stop();
sway.kill();
console.log(bad ? `${bad} wrong` : 'all right');
process.exit(bad ? 1 : 0);
