import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { createApp } from './app.ts';
import { appOptions, loadEnvFiles } from './config.ts';
import { flushAll } from './jsonFile.ts';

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

const home = process.env.TICKR_HOME || resolve(import.meta.dirname, '..');
loadEnvFiles(home);
const options = appOptions(process.env, home);
const config = options.stocks;
const app = createApp(options);
const api = app.handle;
const root = resolve(import.meta.dirname, '..', 'dist');
const port = Number(process.env.PORT) || 8787;
const host = process.env.HOST || '127.0.0.1';

async function serveStatic(pathname: string) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const file = resolve(root, `.${decoded}`);
  if (file !== root && !file.startsWith(root + sep)) {
    return null;
  }
  try {
    const info = await stat(file);
    return info.isFile() ? file : join(file, 'index.html');
  } catch {
    return extname(file) ? null : join(root, 'index.html');
  }
}

async function respond(req: IncomingMessage, res: ServerResponse) {
  if (await api(req, res)) {
    return;
  }
  const file = await serveStatic(new URL(req.url ?? '/', 'http://localhost').pathname);
  const body = file && (await readFile(file).catch(() => null));
  if (!file || !body) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  res.end(body);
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
const stop = async () => {
  if (stopping) {
    process.exit(1);
  }
  stopping = true;
  server.close();
  app.close();
  setTimeout(() => process.exit(1), 5000).unref();
  await flushAll();
  process.exit(0);
};
// Node exits on an unhandled rejection by default; one stray promise shouldn't stop every alert.
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
// Closing the terminal window it runs in.
process.on('SIGHUP', () => void stop());
