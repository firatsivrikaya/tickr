#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync,
  rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { parseArgs, parseEnv } from 'node:util';

const FORBIDDEN_PORTS = new Set([8787, 8790]);
const FIRST_PORT = 8800;
const LAST_PORT = 8899;
const READY_MS = 30_000;
const STOP_MS = 6_000;
const TEARDOWN_MS = 1_000;
const PLAYWRIGHT = '1.64.1';
const WEBKIT_DEBS = [
  'main/i/icu/libicu74_74.2-1ubuntu3_amd64.deb',
  'main/libx/libxml2/libxml2_2.9.14+dfsg-1.3ubuntu3_amd64.deb',
  'universe/f/flite/libflite1_2.2-6build3_amd64.deb',
];
const SYNC_EXCLUDES = ['node_modules', '/data', '/dist', 'release', '.git', '.env', '.env.*', '/.claude'];
const SOURCE_DIRS = ['src', 'server', 'shared', 'public', 'index.html', 'vite.config.ts', 'package.json'];
const KEY_NAMES = ['ALPACA_KEY_ID', 'ALPACA_SECRET_KEY', 'ALPACA_FEED', 'ALPACA_TRADING_URL'];
const CHROMIUM = '/usr/bin/chromium';
const GPU_FLAGS = ['--headless=new', '--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist',
  '--enable-gpu-rasterization', '--enable-accelerated-2d-canvas'];

const base = resolve(process.env.TICKR_VERIFY_DIR || join(homedir(), '.cache', 'tickr-verify'));
const defaultSource = resolve(import.meta.dirname, '..', '..', '..');

const die = (message) => {
  console.error(`tickr-verify: ${message}`);
  process.exit(1);
};
const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
const runDir = (id) => join(base, 'runs', id);
const evidenceDir = (id) => join(base, 'evidence', id);
const readRun = (id) => JSON.parse(readFileSync(join(runDir(id), 'run.json'), 'utf8'));
const writeRun = (run) => writeFileSync(join(runDir(run.id), 'run.json'), `${JSON.stringify(run, null, 2)}\n`);
const listRuns = () => (existsSync(join(base, 'runs')) ? readdirSync(join(base, 'runs')) : []);

function pickRun(id) {
  if (id) {
    return existsSync(join(runDir(id), 'run.json')) ? id : die(`no run ${id}`);
  }
  const runs = listRuns();
  if (runs.length !== 1) {
    die(runs.length ? `several runs, name one: ${runs.join(' ')}` : 'no runs; use start');
  }
  return runs[0];
}

function assertIsolated(source) {
  for (const root of [source, mainCheckout(source)]) {
    if (`${base}${sep}`.startsWith(`${root}${sep}`)) {
      die(`TICKR_VERIFY_DIR ${base} is inside the checkout ${root}`);
    }
  }
}

function mainCheckout(source) {
  const dir = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: source, encoding: 'utf8' });
  return dir.status === 0 ? dirname(dir.stdout.trim()) : source;
}

const portFree = (port) =>
  new Promise((done) => {
    const probe = createServer();
    probe.once('error', () => done(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => done(true)));
  });

async function choosePort(wanted) {
  if (wanted !== undefined) {
    if (FORBIDDEN_PORTS.has(wanted)) {
      die(`refusing port ${wanted}: it belongs to a server that is not ours`);
    }
    return (await portFree(wanted)) ? wanted : die(`port ${wanted} is in use`);
  }
  for (let port = FIRST_PORT; port <= LAST_PORT; port++) {
    if (await portFree(port)) {
      return port;
    }
  }
  return die(`no free port in ${FIRST_PORT}-${LAST_PORT}`);
}

function installDeps(source) {
  const lock = readFileSync(join(source, 'package-lock.json'));
  const hash = createHash('sha256').update(lock).digest('hex').slice(0, 16);
  const dir = join(base, 'deps', hash);
  if (!existsSync(join(dir, 'node_modules', '.bin', 'vite'))) {
    mkdirSync(dir, { recursive: true });
    cpSync(join(source, 'package.json'), join(dir, 'package.json'));
    cpSync(join(source, 'package-lock.json'), join(dir, 'package-lock.json'));
    console.log(`Installing dependencies into ${dir}`);
    sh('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], dir);
  }
  return join(dir, 'node_modules');
}

// node_modules is linked, not copied, so a second run on the same lockfile skips the install.
function build(run) {
  const app = join(runDir(run.id), 'app');
  mkdirSync(app, { recursive: true });
  const excludes = SYNC_EXCLUDES.map((e) => `--exclude=${e}`);
  sh('rsync', ['-a', '--delete', ...excludes, `${run.source}/`, `${app}/`]);
  rmSync(join(app, 'node_modules'), { force: true, recursive: true });
  sh('ln', ['-s', installDeps(run.source), join(app, 'node_modules')]);
  rmSync(join(app, 'dist'), { force: true, recursive: true });
  sh(join(app, 'node_modules', '.bin', 'vite'), ['build', '--logLevel', 'warn'], app);
  const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: run.source, encoding: 'utf8' });
  run.rev = head.stdout.trim();
  run.builtAt = Date.now();
}

function alpacaKeys(source) {
  const file = join(mainCheckout(source), '.env.local');
  if (!existsSync(file)) {
    die(`--keys needs ${file}`);
  }
  const env = parseEnv(readFileSync(file, 'utf8'));
  if (!env.ALPACA_KEY_ID || !env.ALPACA_SECRET_KEY) {
    die(`--keys found no Alpaca keys in ${file}`);
  }
  return Object.fromEntries(KEY_NAMES.filter((k) => env[k]).map((k) => [k, env[k]]));
}

function serverEnv(run) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(TICKR_|ALPACA_)/.test(k)));
  return {
    ...env,
    ...(run.keys ? alpacaKeys(run.source) : { ALPACA_KEY_ID: '', ALPACA_SECRET_KEY: '' }),
    HOST: '127.0.0.1',
    PORT: String(run.port),
    TICKR_HOME: join(runDir(run.id), 'home'),
  };
}

function launchServer(run) {
  const dir = runDir(run.id);
  mkdirSync(join(dir, 'home'), { recursive: true });
  const log = openSync(join(dir, 'server.log'), 'a');
  const child = spawn(process.execPath, ['server/index.ts'], {
    cwd: join(dir, 'app'),
    detached: true,
    env: serverEnv(run),
    stdio: ['ignore', log, log],
  });
  child.unref();
  closeSync(log);
  run.pid = child.pid;
  writeRun(run);
}

const appDir = (id) => join(runDir(id), 'app');

function ownsPid(run) {
  try {
    return readlinkSync(`/proc/${run.pid}/cwd`) === appDir(run.id);
  } catch {
    return false;
  }
}

const listenerPid = (port) =>
  Number(/pid=(\d+)/.exec(sh('ss', ['-ltnpH', `sport = :${port}`]))?.[1] ?? 0);

async function get(run, path) {
  const res = await fetch(`http://127.0.0.1:${run.port}${path}`, { signal: AbortSignal.timeout(3000) });
  return { ok: res.ok, text: await res.text() };
}

async function checks(run) {
  const results = [];
  const check = async (name, test) => {
    const detail = await Promise.resolve().then(test).catch((err) => `FAIL ${err.message}`);
    results.push([name, detail]);
  };
  await check('process', () => (ownsPid(run) ? `ok pid ${run.pid}` : `FAIL pid ${run.pid} is gone or not ours`));
  await check('port', () => {
    const pid = listenerPid(run.port);
    return pid === run.pid ? `ok ${run.port}` : `FAIL ${run.port} is held by pid ${pid || 'nobody'}`;
  });
  await check('home', () => {
    const environ = readFileSync(`/proc/${run.pid}/environ`, 'utf8').split('\0');
    const home = environ.find((v) => v.startsWith('TICKR_HOME='))?.slice('TICKR_HOME='.length);
    return home === join(runDir(run.id), 'home') ? `ok ${home}` : `FAIL TICKR_HOME is ${home}`;
  });
  await check('build', async () => {
    const page = await get(run, '/');
    const built = readFileSync(join(appDir(run.id), 'dist', 'index.html'), 'utf8');
    return page.text === built ? `ok ${run.rev}` : 'FAIL the server holds another build; use rebuild';
  });
  await check('fresh', () => {
    const changed = SOURCE_DIRS.flatMap((p) => changedSince(join(run.source, p), run.builtAt));
    return changed.length ? `FAIL ${changed.length} changed since the build; use rebuild` : 'ok';
  });
  await check('api', async () => {
    const res = await get(run, '/api/trades');
    return res.ok ? `ok ${JSON.parse(res.text).trades.length} trades` : 'FAIL /api/trades';
  });
  await check('stocks', () => (run.keys ? 'ok Alpaca keys loaded' : 'ok keyless'));
  return results;
}

function changedSince(path, time) {
  if (!existsSync(path)) {
    return [];
  }
  if (!statSync(path).isDirectory()) {
    return statSync(path).mtimeMs > time ? [path] : [];
  }
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && statSync(join(e.parentPath, e.name)).mtimeMs > time)
    .map((e) => join(e.parentPath, e.name));
}

async function waitReady(run) {
  const deadline = Date.now() + READY_MS;
  while (Date.now() < deadline) {
    const results = await checks(run);
    if (results.every(([, detail]) => !detail.startsWith('FAIL'))) {
      return true;
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  return false;
}

async function stopServer(run) {
  if (!ownsPid(run)) {
    return;
  }
  process.kill(run.pid, 'SIGTERM');
  const deadline = Date.now() + STOP_MS;
  while (ownsPid(run) && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 100));
  }
  if (ownsPid(run)) {
    process.kill(run.pid, 'SIGKILL');
  }
}

function keepEvidence(run) {
  const dir = runDir(run.id);
  const kept = evidenceDir(run.id);
  mkdirSync(join(kept, 'data'), { recursive: true });
  const data = join(dir, 'home', 'data');
  for (const file of existsSync(data) ? readdirSync(data) : []) {
    if (file.endsWith('.json') && !/^(vapid|push-subscriptions|notifiers)/.test(file)) {
      cpSync(join(data, file), join(kept, 'data', file));
    }
  }
  if (existsSync(join(dir, 'server.log'))) {
    cpSync(join(dir, 'server.log'), join(kept, 'server.log'));
  }
}

async function startCommand(flags) {
  const source = realpathSync(resolve(flags.source ?? defaultSource));
  assertIsolated(source);
  const port = await choosePort(flags.port === undefined ? undefined : Number(flags.port));
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const id = `${stamp}-${port}`;
  const run = { id, port, source, keys: !!flags.keys, pid: 0, rev: '', builtAt: 0, url: `http://127.0.0.1:${port}` };
  mkdirSync(runDir(id), { recursive: true });
  mkdirSync(evidenceDir(id), { recursive: true });
  writeRun(run);
  console.log(`Building ${source}`);
  try {
    build(run);
  } catch (err) {
    await stopCommand(id);
    die(`the build failed: ${err.message}`);
  }
  launchServer(run);
  if (!(await waitReady(run))) {
    console.error(readFileSync(join(runDir(id), 'server.log'), 'utf8').slice(-2000));
    await stopCommand(id);
    die('the server never became ready');
  }
  console.log(`READY id=${id} url=${run.url} pid=${run.pid} rev=${run.rev}`);
  console.log(`EVIDENCE ${evidenceDir(id)}`);
}

async function rebuildCommand(id) {
  const run = readRun(pickRun(id));
  build(run);
  await stopServer(run);
  launchServer(run);
  if (!(await waitReady(run))) {
    die(`run ${run.id} did not come back; see ${join(runDir(run.id), 'server.log')}`);
  }
  console.log(`READY id=${run.id} url=${run.url} pid=${run.pid} rev=${run.rev}`);
}

async function doctorCommand(id) {
  const run = readRun(pickRun(id));
  const results = await checks(run);
  for (const [name, detail] of results) {
    console.log(`${name.padEnd(8)} ${detail}`);
  }
  if (results.some(([, detail]) => detail.startsWith('FAIL'))) {
    process.exit(1);
  }
}

async function stopCommand(id) {
  const run = readRun(pickRun(id));
  await stopServer(run);
  if (ownsPid(run)) {
    die(`pid ${run.pid} would not stop`);
  }
  keepEvidence(run);
  rmSync(runDir(run.id), { recursive: true, force: true });
  console.log(`STOPPED id=${run.id}`);
  console.log(`EVIDENCE ${evidenceDir(run.id)}`);
}

function listCommand() {
  for (const id of listRuns()) {
    const run = readRun(id);
    console.log(`${id} ${run.url} pid=${run.pid} ${ownsPid(run) ? 'running' : 'dead'}`);
  }
}

function browsersCommand() {
  const dir = join(base, 'pw');
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, 'node_modules', 'playwright'))) {
    writeFileSync(join(dir, 'package.json'), '{"private":true}\n');
    sh('npm', ['i', `playwright@${PLAYWRIGHT}`, '--no-audit', '--no-fund'], dir);
  }
  const env = {
    ...process.env,
    PLAYWRIGHT_BROWSERS_PATH: join(dir, 'browsers'),
    PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS: '1',
  };
  execFileSync('npx', ['playwright', 'install', 'webkit'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'inherit'] });
  const webkit = readdirSync(join(dir, 'browsers')).find((d) => d.startsWith('webkit-'));
  const lib = join(dir, 'browsers', webkit, 'minibrowser-wpe', 'lib');
  const unpacked = join(dir, 'debs');
  mkdirSync(unpacked, { recursive: true });
  for (const path of WEBKIT_DEBS) {
    const deb = join(unpacked, path.split('/').pop());
    if (!existsSync(deb)) {
      sh('curl', ['-fsSLo', deb, `http://archive.ubuntu.com/ubuntu/pool/${path}`]);
    }
    sh('sh', ['-c', 'bsdtar -xOf "$0" "data.tar.*" | bsdtar -xf - -C "$1"', deb, unpacked]);
  }
  const libs = join(unpacked, 'usr', 'lib', 'x86_64-linux-gnu');
  for (const file of readdirSync(libs).filter((f) => f.includes('.so') && statSync(join(libs, f)).isFile())) {
    copyFileSync(join(libs, file), join(lib, file));
  }
  console.log(`READY browsers in ${dir}`);
}

function loadPlaywright() {
  const entry = join(base, 'pw', 'package.json');
  if (!existsSync(entry)) {
    die('Playwright is missing; run the browsers command');
  }
  process.env.PLAYWRIGHT_BROWSERS_PATH = join(base, 'pw', 'browsers');
  process.env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = '1';
  return createRequire(entry)('playwright');
}

async function openBrowser(pw, profile, gpu) {
  if (profile === 'phone') {
    const browser = await pw.webkit.launch();
    return { browser, options: { ...pw.devices['iPhone 15'] } };
  }
  const args = gpu ? GPU_FLAGS : [];
  const browser = await pw.chromium.launch({ executablePath: CHROMIUM, args });
  return { browser, options: { viewport: { width: 1440, height: 900 } } };
}

// Every driver goes through this, so no script can reach a server this skill didn't start.
export async function launch({ id, profile = 'desktop', gpu = false, seedTrades } = {}) {
  const run = readRun(pickRun(id));
  const failures = (await checks(run)).filter(([, detail]) => detail.startsWith('FAIL'));
  if (failures.length) {
    die(`run ${run.id} is not driveable: ${failures.map((f) => f.join(' ')).join('; ')}`);
  }
  const pw = loadPlaywright();
  const { browser, options } = await openBrowser(pw, profile, gpu);
  const dir = join(evidenceDir(run.id), profile);
  mkdirSync(dir, { recursive: true });
  const problems = [];
  let step = 0;

  const newPage = async () => {
    const context = await browser.newContext({ ...options, baseURL: run.url });
    await context.route(/:(8787|8790)(\/|$)/, (route) => route.abort());
    if (seedTrades) {
      await context.addInitScript((trades) => {
        if (localStorage.getItem('tickr:portfolio:trades:v1') === null) {
          localStorage.setItem('tickr:portfolio:trades:v1', JSON.stringify(trades));
        }
      }, seedTrades);
    }
    const page = await context.newPage();
    let navigatedAt = 0;
    page.on('request', (req) => {
      if (req.isNavigationRequest()) {
        navigatedAt = Date.now();
      }
    });
    // WebKit reports every fetch a navigation cuts off as a page error, including the always-open /api/stream.
    const teardown = (text) => /access control checks/.test(text) && Date.now() - navigatedAt < TEARDOWN_MS;
    page.on('pageerror', (err) => {
      if (!teardown(err.message)) {
        problems.push(`pageerror: ${err.message}`);
      }
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        problems.push(`console: ${msg.text()}`);
      }
    });
    return page;
  };

  const shot = async (page, name) => {
    step += 1;
    const path = join(dir, `${String(step).padStart(2, '0')}-${name}.png`);
    await page.screenshot({ path });
    return path;
  };

  const api = async (path) => JSON.parse((await get(run, path)).text);
  const close = async () => {
    writeFileSync(join(dir, 'console.log'), `${problems.join('\n')}\n`);
    await browser.close();
  };
  return { run, dir, newPage, shot, api, problems, close, serverFile: (name) => join(runDir(run.id), 'home', 'data', name) };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { keys: { type: 'boolean' }, port: { type: 'string' }, source: { type: 'string' } },
  });
  const [command, id] = positionals;
  const commands = {
    browsers: browsersCommand,
    doctor: () => doctorCommand(id),
    list: listCommand,
    rebuild: () => rebuildCommand(id),
    start: () => startCommand(values),
    stop: () => stopCommand(id),
  };
  if (!commands[command]) {
    die('usage: tickr-verify.mjs browsers | start [--keys] [--port N] [--source DIR] | doctor [id] | rebuild [id] | stop [id] | list');
  }
  await commands[command]();
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  await main();
}
