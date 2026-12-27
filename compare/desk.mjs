// Opens the app on an invisible desktop against made-up markets and does what a file says. See desk.sh.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { open, tape, print } = await import(`${process.env.LOOK_WORK}/mock.mjs`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ahead = Math.round((Date.parse('2026-12-22T16:07:20Z') - Date.now()) / 1000) * 1000;
const isLive = process.env.LIVE === '1';
if (!isLive) await open(8903, ahead);
tape.greet = (s, m) => {
  if (m.action === 'auth') s.send([{ T: 'success', msg: 'authenticated' }]);
  if (m.trades) { m.trades.forEach((t) => s.trades.add(t)); s.send([{ T: 'subscription', trades: m.trades }]); }
};
setInterval(() => {
  const at = Date.now() + ahead, n = Math.floor(at / 200);
  for (const s of tape.sockets) {
    s.last ??= n;
    for (const name of new URL(s.path, 'http://x').searchParams.get('streams')?.split('/') ?? []) {
      const say = (data) => s.send({ stream: name, data });
      if (name.endsWith('aggTrade')) for (let a = s.last + 1; a <= n; a++) say(print(name.split('@')[0].toUpperCase(), a));
    }
    s.last = n;
  }
}, 400);
const base = mkdtempSync(join(tmpdir(), 'tickr-desk-')), run = `/run/user/${process.env.DESK_UID}`;
const conf = join(base, 'sway.conf');
writeFileSync(conf, `output HEADLESS-1 resolution ${process.env.SCREEN ?? '1360x820'} position 0 0 scale ${process.env.DPR ?? 1}\ndefault_border none\nseat * hide_cursor 0\nxwayland enable\n`);
const screens = () => readdirSync(run).filter((f) => /^wayland-\d+$/.test(f)), old = screens();
const seat = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_RUNTIME_DIR: run, WLR_BACKENDS: 'headless', WLR_LIBINPUT_NO_DEVICES: '1' };
if (process.env.X11 === '1') process.env.X11_KNOWN = JSON.stringify(readdirSync('/tmp/.X11-unix'));
const sway = spawn('sway', ['-c', conf], { env: seat, stdio: 'ignore' });
let screen;
for (let i = 0; i < 60 && !screen; i++) { await sleep(50); screen = screens().find((f) => !old.includes(f)); }
await sleep(400);
const socket = readdirSync(run).find((f) => f.startsWith('sway-ipc') && f.includes(`.${sway.pid}.`));
const desk = { ...seat, WAYLAND_DISPLAY: screen, SWAYSOCK: join(run, socket) };
const env = { ...desk, HOME: base, PORT: '8902', TICKR_UPSTREAM: 'http://127.0.0.1:8903', TICKR_AHEAD: String(ahead), ALPACA_KEY_ID: 'KEYKEYKEY', ALPACA_SECRET_KEY: 'SECRET', TICKR_TRACE: process.env.TICKR_TRACE ?? '', ...(process.env.WAYLAND_DEBUG && { WAYLAND_DEBUG: process.env.WAYLAND_DEBUG }) };
if (isLive) for (const k of ['TICKR_UPSTREAM', 'TICKR_AHEAD', 'ALPACA_KEY_ID', 'ALPACA_SECRET_KEY']) delete env[k];
if (isLive && process.env.KEYS === '1') for (const k of ['ALPACA_KEY_ID', 'ALPACA_SECRET_KEY', 'ALPACA_TRADING_URL', 'TICKR_SEC_CONTACT']) if (process.env[k]) env[k] = process.env[k];
// The older way in, through Xwayland.
if (process.env.X11 === '1') {
  const shown = () => readdirSync('/tmp/.X11-unix').filter((f) => /^X\d+$/.test(f)), known = JSON.parse(process.env.X11_KNOWN ?? '[]');
  for (let i = 0; i < 40 && !shown().some((f) => !known.includes(f)); i++) await sleep(50);
  env.DISPLAY = `:${shown().find((f) => !known.includes(f))?.slice(1)}`;
  delete env.WAYLAND_DISPLAY;
  console.log('X11 display', env.DISPLAY);
}
// A real input method of its own, as `IME=pinyin` or any other that Fcitx knows.
if (process.env.IME) {
  const own = join(base, '.config/fcitx5'), method = process.env.IME;
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, 'profile'), `[Groups/0]\nName=Default\nDefault Layout=us\nDefaultIM=${method}\n\n[Groups/0/Items/0]\nName=${method}\nLayout=\n\n[GroupOrder]\n0=Default\n`);
  spawn('dbus-run-session', ['fcitx5', '--disable', 'notificationitem,cloudpinyin,xcb'], { env: { ...desk, HOME: base }, stdio: 'ignore' });
  // A keyboard that stays, or the focus goes with each one that types.
  const still = spawn('wtype', ['-s', '600000', '-k', 'Shift_L'], { env: desk, stdio: 'ignore' });
  process.on('exit', () => still.kill());
  await sleep(1500);
}
const tickr = join(import.meta.dirname, '../target/release/tickr');
for (let i = 0; i < Number(process.env.TIMES ?? 0); i++) console.log(spawnSync(tickr, ['timing'], { env, encoding: 'utf8' }).stdout.trim());
const app = spawn(tickr, [], { env, stdio: ['ignore', 'inherit', 'inherit'] });
app.on('exit', (code, signal) => console.log('the app ended:', signal ?? code));
const does = (program, ...args) => { const r = spawnSync(program, args, { env: desk, encoding: 'utf8' }); if (r.status) console.log(program, args.join(' '), r.stderr || r.stdout); };
const [width, height] = (process.env.SCREEN ?? '1360x820').split('x').map((n) => String(Math.round(Number(n) / Number(process.env.DPR ?? 1))));
const hand = spawn(join(process.env.LOOK_WORK, 'hand'), [width, height], { env: desk, stdio: ['pipe', 'inherit', 'inherit'] });
const point = async (...lines) => { for (const line of lines) { hand.stdin.write(`${line}\n`); await sleep(20); } };
const spent = () => { const f = readFileSync(`/proc/${app.pid}/stat`, 'utf8').split(' '); return Number(f[13]) + Number(f[14]); };
await sleep(1500);
for (const line of readFileSync(process.argv[2], 'utf8').split('\n').filter((l) => l && !l.startsWith('#'))) {
  const [what, ...a] = line.split(' ');
  if (what === 'move') await point(line);
  else if (what === 'click') await point('down', 'up');
  else if (what === 'right') await point('right down', 'right up');
  else if (what === 'wheel') await point(line);
  else if (what === 'drag') { const [x, y, to, down] = a.map(Number), steps = 60; await point(`move ${x} ${y}`, 'down'); for (let k = 1; k <= steps; k++) { hand.stdin.write(`move ${Math.round(x + (to - x) * k / steps)} ${Math.round(y + (down - y) * k / steps)}\n`); await sleep(8); } await point('up'); }
  else if (what === 'type') does('wtype', '-s', '60', a.join(' '));
  else if (what === 'key') does('wtype', '-s', '60', '-k', a[0]);
  else if (what === 'hold') { spawn('wtype', ['-M', a[0], '-s', a[1], '-m', a[0]], { env, stdio: 'ignore' }); await sleep(200); }
  else if (what === 'chord') does('wtype', '-s', '60', '-M', a[0], ...(a[1].length > 1 ? ['-k', a[1]] : [a[1]]), '-m', a[0]);
  else if (what === 'post') console.log(a[0], (await fetch(`http://127.0.0.1:8902${a[0]}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: readFileSync(a[1], 'utf8') })).status);
  else if (what === 'wait') await sleep(Number(a[0]));
  else if (what === 'shot') { await sleep(200); does('grim', join(process.env.LOOK_OUT, `${a[0]}.png`)); }
  else if (what === 'copied') console.log('clipboard:', spawnSync('wl-paste', ['-n'], { env: desk, encoding: 'utf8' }).stdout);
  else if (what === 'idle') { const from = spent(); await sleep(a[0] * 1000); const rss = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${app.pid}/status`, 'utf8'))[1]; console.log(`idle: ${((spent() - from) / a[0]).toFixed(1)}% of a core, ${(rss / 1024).toFixed(0)} MB`); }
  await sleep(60);
}
does('swaymsg', 'kill');
await sleep(500);
spawnSync('pkill', ['-f', `${tickr} serve`]);
sway.kill();
await sleep(300);
process.exit(0);
