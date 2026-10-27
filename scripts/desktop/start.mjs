import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Shipped once with each download and never updated, so it stays this small: it starts the newest version tickr
// has, and the next newest whenever one stops before it is serving.
const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
const shared = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
const home =
  process.env.TICKR_HOME ||
  (process.platform === 'win32'
    ? join(local, 'tickr')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'tickr')
      : join(shared, 'tickr'));

const versionOf = (dir) => {
  try {
    const version = JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8')).version;
    return /^\d+(\.\d+)*$/.test(version) ? version.split('.').map(Number) : null;
  } catch {
    return null;
  }
};
const compare = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) {
      return (b[i] ?? 0) - (a[i] ?? 0);
    }
  }
  return 0;
};

const versions = join(home, 'versions');
const installed = existsSync(versions) ? readdirSync(versions).map((name) => join(versions, name)) : [];
const candidates = [join(import.meta.dirname, 'app'), ...installed]
  .map((dir) => ({ dir, version: versionOf(dir) }))
  .filter((c) => c.version)
  .sort((a, b) => compare(a.version, b.version));

mkdirSync(home, { recursive: true });

// The terminal sends these to tickr too, which saves and stops; this process waits for it rather than dying first.
process.on('SIGINT', () => {});
process.on('SIGHUP', () => {});
let child = null;
process.on('SIGTERM', () => child?.kill('SIGTERM'));

const run = (dir) =>
  new Promise((resolve) => {
    let ready = false;
    child = spawn(process.execPath, [join(dir, 'server', 'desktop.mjs')], {
      cwd: home,
      env: { ...process.env, TICKR_HOME: home },
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    });
    child.on('message', (message) => {
      ready ||= message === 'ready';
    });
    child.on('error', () => resolve({ ready, code: 1 }));
    child.on('exit', (code) => resolve({ ready, code: code ?? 1 }));
  });

for (const [i, { dir, version }] of candidates.entries()) {
  const { ready, code } = await run(dir);
  if (ready || code === 0 || i === candidates.length - 1) {
    process.exit(code);
  }
  console.log(`tickr ${version.join('.')} stopped before it started; trying ${candidates[i + 1].version.join('.')}.`);
}
