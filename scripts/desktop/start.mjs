import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Shipped once with each download and never updated, so it stays this small: it starts the newest version that
// tickr has downloaded, or the one it came with.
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
    return JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8')).version.split('.').map(Number);
  } catch {
    return null;
  }
};
const newer = (a, b) => {
  const i = a.findIndex((n, k) => n !== (b[k] ?? 0));
  return i >= 0 && a[i] > (b[i] ?? 0);
};

const bundled = join(import.meta.dirname, 'app');
const versions = join(home, 'versions');
let best = bundled;
for (const name of existsSync(versions) ? readdirSync(versions) : []) {
  const dir = join(versions, name);
  const version = versionOf(dir);
  if (version && newer(version, versionOf(best))) {
    best = dir;
  }
}

mkdirSync(home, { recursive: true });
process.chdir(home);
process.env.TICKR_HOME = home;
const start = (dir) => import(pathToFileURL(join(dir, 'server', 'desktop.mjs')).href);
try {
  await start(best);
} catch (err) {
  if (best === bundled) {
    throw err;
  }
  console.log(`The downloaded tickr did not start (${err.message}); starting the one this download came with.`);
  await start(bundled);
}
