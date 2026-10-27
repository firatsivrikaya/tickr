import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { newer, unpack } from './updates.ts';

interface Release {
  version: string;
  commit: string;
  updates: string;
  publicKey: string;
  node: number;
}

interface Latest {
  version: string;
  node: number;
  app: string;
  signature: string;
}

const CHECK_EVERY = 6 * 3_600_000;
const VERSION = /^\d+\.\d+\.\d+$/;

const app = join(import.meta.dirname, '..');
const release = JSON.parse(await readFile(join(app, 'release.json'), 'utf8')) as Release;
const home = process.env.TICKR_HOME ?? process.cwd();
const versions = join(home, 'versions');
const url = `http://127.0.0.1:${Number(process.env.PORT) || 8787}`;

function openBrowser() {
  const [command, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(command, args, { stdio: 'ignore', detached: true })
    .on('error', () => console.log(`Open ${url} in your browser.`))
    .unref();
}

async function running() {
  const res = await fetch(`${url}/api/alerts`, { signal: AbortSignal.timeout(1000) }).catch(() => null);
  return res?.ok === true;
}

async function download(path: string) {
  const res = await fetch(`${release.updates}/${path}`, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) {
    throw new Error(`GitHub answered ${res.status}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function update() {
  const latest = JSON.parse((await download('latest/download/latest.json')).toString('utf8')) as Latest;
  if (!VERSION.test(latest.version)) {
    throw new Error(`The release says its version is ${latest.version}`);
  }
  const target = join(versions, latest.version);
  if (!newer(latest.version, release.version) || existsSync(target)) {
    return;
  }
  if (latest.node > Number(process.versions.node.split('.')[0])) {
    console.log(`tickr ${latest.version} is out. Download it again from ${release.updates}/latest`);
    return;
  }
  const files = unpack(await download(`download/v${latest.version}/${latest.app}`), latest.signature, release.publicKey);
  if ((JSON.parse(files['release.json']?.toString('utf8') ?? '{}') as Partial<Release>).version !== latest.version) {
    throw new Error('The update is not the version it says');
  }
  const partial = `${target}.partial`;
  await rm(partial, { recursive: true, force: true });
  for (const [path, data] of Object.entries(files)) {
    await mkdir(dirname(join(partial, path)), { recursive: true });
    await writeFile(join(partial, path), data);
  }
  await rename(partial, target);
  console.log(`tickr ${latest.version} is ready: it starts the next time you open tickr.`);
}

// Keeps the running version and the one before it, to fall back on. A newer one is there only if it stopped before
// it started, so it goes too, and is downloaded again: a download cut short then mends itself.
async function prune() {
  const names = existsSync(versions) ? await readdir(versions) : [];
  const older = names.filter((name) => VERSION.test(name) && newer(release.version, name)).sort((a, b) => (newer(a, b) ? -1 : 1));
  for (const name of names) {
    const dir = join(versions, name);
    if (dir !== app && name !== older[0]) {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

function checkForUpdates() {
  update().catch((err: Error) => console.log(`Could not check for a new tickr: ${err.message}`));
}

function serve() {
  return new Promise<{ ready: boolean; code: number }>((resolve) => {
    let ready = false;
    const child = spawn(process.execPath, [process.argv[1]], {
      env: { ...process.env, TICKR_SERVER: '1' },
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    });
    serving = true;
    const forward = () => child.kill('SIGTERM');
    process.on('SIGTERM', forward);
    child.on('message', (message) => {
      ready ||= message === 'ready';
      if (ready) {
        started();
      }
    });
    child.on('exit', (code) => {
      serving = false;
      process.off('SIGTERM', forward);
      resolve({ ready, code: code ?? 1 });
    });
  });
}

let serving = false;
let up = false;
function started() {
  if (up) {
    return;
  }
  up = true;
  process.send?.('ready');
  console.log(`\ntickr ${release.version} (${release.commit.slice(0, 7)}) is running at ${url}`);
  console.log('Keep this window open while you use tickr; closing it stops tickr and its alerts.\n');
  openBrowser();
  prune()
    .catch((err: Error) => console.log(`Could not remove old versions: ${err.message}`))
    .finally(() => setTimeout(checkForUpdates, 10_000));
  setInterval(checkForUpdates, CHECK_EVERY).unref();
}

if (process.env.TICKR_SERVER === '1') {
  const { server } = await import('./index.ts');
  server.once('listening', () => process.send?.('ready'));
  process.on('disconnect', () => process.kill(process.pid, 'SIGTERM'));
} else {
  if (await running()) {
    console.log(`tickr is already running at ${url}.`);
    openBrowser();
    process.exit(0);
  }
  // The terminal sends these to the server too, which saves and stops; this process waits for it, or stops at once
  // while it waits to start the server again.
  const quit = () => {
    if (!serving) {
      process.exit(0);
    }
  };
  process.on('SIGINT', quit);
  process.on('SIGHUP', quit);
  process.on('SIGTERM', quit);
  let delay = 500;
  for (;;) {
    const since = Date.now();
    const { ready, code } = await serve();
    if (code === 0 || !up || !ready) {
      process.exit(code);
    }
    delay = Date.now() - since > 60_000 ? 1000 : Math.min(delay * 2, 30_000);
    console.log(`tickr stopped unexpectedly; starting it again in ${delay / 1000} s.`);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}
