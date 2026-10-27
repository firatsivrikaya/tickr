import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { build } from 'vite';
import { pack } from '../server/updates.ts';

// Builds the downloads in release/, and with --publish puts them on GitHub as a release of <you>/tickr-releases.
// Updates are signed with a key kept outside the repo; without it, installed copies can't be updated.

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'release');
const cache = join(homedir(), '.cache', 'tickr-release');
const keyFile = join(homedir(), '.config', 'tickr', 'release-key.pem');
const publish = process.argv.includes('--publish');
const node = process.versions.node;

const TARGETS = [
  { name: 'windows', node: 'win-x64', archive: 'zip', binary: 'node.exe', launcher: 'tickr.cmd' },
  { name: 'mac-apple-silicon', node: 'darwin-arm64', archive: 'tar.xz', binary: 'bin/node', launcher: 'tickr.command' },
  { name: 'mac-intel', node: 'darwin-x64', archive: 'tar.xz', binary: 'bin/node', launcher: 'tickr.command' },
  { name: 'linux', node: 'linux-x64', archive: 'tar.xz', binary: 'bin/node', launcher: 'tickr.sh' },
];

const run = (command: string, args: string[], cwd = root) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

function signingKey() {
  if (!existsSync(keyFile)) {
    mkdirSync(join(keyFile, '..'), { recursive: true });
    const { privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    console.log(`Created the update signing key at ${keyFile}. Back it up: without it, installed copies can't update.`);
  }
  return createPrivateKey(readFileSync(keyFile));
}

function filesIn(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesIn(path) : [path];
  });
}

async function runtime(target: (typeof TARGETS)[number]) {
  const file = `node-v${node}-${target.node}.${target.archive}`;
  const path = join(cache, file);
  if (!existsSync(path)) {
    mkdirSync(cache, { recursive: true });
    const res = await fetch(`https://nodejs.org/dist/v${node}/${file}`);
    if (!res.ok) {
      throw new Error(`nodejs.org answered ${res.status} for ${file}`);
    }
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  }
  const sums = await (await fetch(`https://nodejs.org/dist/v${node}/SHASUMS256.txt`)).text();
  const expected = sums.split('\n').find((line) => line.endsWith(`  ${file}`))?.split(' ')[0];
  if (!expected || createHash('sha256').update(readFileSync(path)).digest('hex') !== expected) {
    rmSync(path);
    throw new Error(`${file} does not match nodejs.org's checksum`);
  }
  return path;
}

async function main() {
  if (publish && run('git', ['status', '--porcelain'])) {
    throw new Error('Commit or stash your changes first: a release is built from a commit.');
  }
  const time = new Date(Number(run('git', ['log', '-1', '--format=%ct'])) * 1000);
  const version = [time.getUTCFullYear(), time.getUTCMonth() + 1, time.getUTCDate(), time.getUTCHours() * 100 + time.getUTCMinutes()].join('.');
  const repo = process.env.TICKR_RELEASES || `${run('gh', ['api', 'user', '-q', '.login'])}/tickr-releases`;
  const key = signingKey();

  run('npm', ['run', 'build']);
  rmSync(out, { recursive: true, force: true });
  const app = join(out, 'app');
  await build({
    configFile: false,
    logLevel: 'warn',
    root,
    build: {
      ssr: join(root, 'server', 'desktop.ts'),
      outDir: join(app, 'server'),
      target: 'node22',
      rollupOptions: { output: { entryFileNames: '[name].mjs', chunkFileNames: '[name]-[hash].mjs' } },
    },
    ssr: { noExternal: true },
  });
  cpSync(join(root, 'dist'), join(app, 'dist'), { recursive: true });
  const publicKey = createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString();
  const major = Number(node.split('.')[0]);
  writeFileSync(join(app, 'release.json'), JSON.stringify({ version, updates: `https://github.com/${repo}/releases`, publicKey, node: major }, null, 2));

  const files = Object.fromEntries(filesIn(app).map((path) => [relative(app, path).split('\\').join('/'), readFileSync(path)]));
  const { bundle, signature } = pack(files, key);
  const bundleName = `tickr-app-${version}.bin`;
  writeFileSync(join(out, bundleName), bundle);
  writeFileSync(join(out, 'latest.json'), JSON.stringify({ version, node: major, app: bundleName, signature }, null, 2));

  const assets = [join(out, bundleName), join(out, 'latest.json')];
  for (const target of TARGETS) {
    const stage = join(out, 'stage', target.name);
    const dir = join(stage, 'tickr');
    mkdirSync(join(dir, 'runtime'), { recursive: true });
    const archive = await runtime(target);
    const inside = `node-v${node}-${target.node}/${target.binary}`;
    if (target.archive === 'zip') {
      run('unzip', ['-q', '-j', archive, inside, '-d', join(dir, 'runtime')]);
    } else {
      run('tar', ['-xJf', archive, '-C', join(dir, 'runtime'), '--strip-components=2', inside]);
    }
    cpSync(app, join(dir, 'app'), { recursive: true });
    cpSync(join(root, 'scripts', 'desktop', 'start.mjs'), join(dir, 'start.mjs'));
    cpSync(join(root, 'scripts', 'desktop', target.launcher), join(dir, target.launcher));
    chmodSync(join(dir, target.launcher), 0o755);
    const zip = join(out, `tickr-${target.name}.zip`);
    run('zip', ['-q', '-r', '-X', zip, 'tickr'], stage);
    assets.push(zip);
    console.log(`${relative(root, zip)}: ${(statSync(zip).size / 1e6).toFixed(0)} MB`);
  }
  rmSync(join(out, 'stage'), { recursive: true, force: true });

  if (!publish) {
    console.log(`Built tickr ${version} in release/. Run with --publish to put it on github.com/${repo}.`);
    return;
  }
  try {
    run('gh', ['repo', 'view', repo, '--json', 'name']);
  } catch {
    run('gh', ['repo', 'create', repo, '--public', '--description', 'Downloads of tickr, a self-hosted market charting app']);
  }
  const notes = readFileSync(join(root, 'scripts', 'desktop', 'INSTALL.md'), 'utf8');
  run('gh', ['release', 'create', `v${version}`, '-R', repo, '--title', `tickr ${version}`, '--notes', notes, ...assets]);
  console.log(`Published tickr ${version}: https://github.com/${repo}/releases/latest`);
}

await main();
