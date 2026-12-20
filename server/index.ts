import { readdir, readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { createApp } from './app.ts';
import { appOptions, loadEnvFiles } from './config.ts';
import { flushAll } from './jsonFile.ts';
import { trustGateway } from './keysApi.ts';
import { listenForMcp, socketPath } from './mcpProtocol.ts';

const compress = promisify(gzip);
const ALREADY_COMPRESSED = /^(image\/png|image\/x-icon|font\/woff2)/;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// Another project's server shares the command line `node server/index.ts`, and pkill -f on it took this one down too.
process.title = 'tickr';

const home = process.env.TICKR_HOME || resolve(import.meta.dirname, '..');
loadEnvFiles(home);
const options = appOptions(process.env, home);
if (process.env.TICKR_LOCAL_GATEWAY === '1') {
  trustGateway(await readFile('/proc/net/route', 'utf8').catch(() => ''));
}
const config = options.stocks;
const versionIn = (file: string) =>
  readFile(join(import.meta.dirname, '..', file), 'utf8').then((text) => (JSON.parse(text) as { version?: string }).version, () => undefined);
const app = createApp({ ...options, version: (await versionIn('release.json')) ?? (await versionIn('package.json')) });
const closeMcp = await listenForMcp(app.mcp, socketPath(options.dataDir));
const api = app.handle;
const port = Number(process.env.PORT) || 8787;
const host = process.env.HOST || '127.0.0.1';

interface Asset {
  body: Buffer;
  gzipped: Buffer | undefined;
  type: string;
  cache: string;
}

async function loadSite(root: string) {
  const site = new Map<string, Asset>();
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const file = join(entry.parentPath, entry.name);
    const path = `/${relative(root, file).split(sep).join('/')}`;
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    const body = await readFile(file);
    site.set(path, {
      body,
      gzipped: ALREADY_COMPRESSED.test(type) ? undefined : await compress(body, { level: 9 }),
      type,
      cache: path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
  }
  return site;
}

const site = await loadSite(resolve(import.meta.dirname, '..', 'dist'));

function find(pathname: string) {
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  return site.get(path) ?? site.get(`${path.replace(/\/$/, '')}/index.html`) ??
    (extname(path) ? undefined : site.get('/index.html'));
}

async function respond(req: IncomingMessage, res: ServerResponse) {
  if (await api(req, res)) {
    return;
  }
  const asset = find(new URL(req.url ?? '/', 'http://localhost').pathname);
  if (!asset) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    return;
  }
  const headers = { 'Content-Type': asset.type, 'Cache-Control': asset.cache, Vary: 'Accept-Encoding' };
  if (asset.gzipped && /\bgzip\b/.test(String(req.headers['accept-encoding']))) {
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' }).end(asset.gzipped);
    return;
  }
  res.writeHead(200, headers).end(asset.body);
}

export const server = createServer((req, res) => {
  respond(req, res).catch((err: Error) => {
    console.error(`${req.method} ${req.url} failed: ${err.message}`);
    if (res.headersSent) {
      res.destroy();
    } else {
      res.writeHead(400, { 'Content-Type': 'text/plain' }).end('Bad request');
    }
  });
}).listen(port, host, () => {
  console.log(`tickr on http://${host}:${port} (US stocks: ${config ? `Alpaca ${config.feed}` : 'not configured'})`);
});
server.on('error', (err) => {
  console.error(`tickr could not start on port ${port}: ${err.message}`);
  process.exit(1);
});

// Open event streams would hold `server.close()` forever, so it isn't awaited. A second signal exits at once, a
// stuck disk after 5 s.
let stopping = false;
const stop = async (signal: NodeJS.Signals) => {
  console.log(`tickr stopping on ${signal}`);
  if (stopping) {
    process.exit(1);
  }
  stopping = true;
  server.close();
  app.close();
  closeMcp();
  setTimeout(() => process.exit(1), 5000).unref();
  await flushAll();
  process.exit(0);
};
// Node exits on an unhandled rejection by default; one stray promise shouldn't stop every alert.
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));
process.on('SIGTERM', (signal) => void stop(signal));
process.on('SIGINT', (signal) => void stop(signal));
// Closing the terminal window it runs in.
process.on('SIGHUP', (signal) => void stop(signal));
