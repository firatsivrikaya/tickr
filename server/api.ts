import type { IncomingMessage, ServerResponse } from 'node:http';
import { TICKER_PATTERN, type StockStatus } from '../shared/stocks.ts';
import { AlpacaClient, HttpError } from './alpaca.ts';
import type { StockConfig } from './config.ts';
import { StockHub, type Listener } from './hub.ts';

const MAX_SYMBOLS = 2000;
const NOT_CONFIGURED =
  'US stocks are not configured. Add ALPACA_KEY_ID and ALPACA_SECRET_KEY to .env.local and restart the server.';

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
  return true;
}

function tickers(url: URL, key: string) {
  const raw = (url.searchParams.get(key) ?? '').toUpperCase().split(',');
  return [...new Set(raw.filter((s) => TICKER_PATTERN.test(s)))].slice(0, MAX_SYMBOLS);
}

function openStream(req: IncomingMessage, res: ServerResponse, hub: StockHub, url: URL) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  const listener: Listener = {
    chart: new Set(tickers(url, 'chart')),
    watch: new Set(tickers(url, 'watch')),
    send: (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
  };
  hub.add(listener);
  const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
  req.on('close', () => {
    clearInterval(ping);
    hub.remove(listener);
  });
  return true;
}

export function createStocksApi(config: StockConfig | null) {
  const client = config ? new AlpacaClient(config) : null;
  const hub = client && config ? new StockHub(client, config) : null;
  const status: StockStatus = config ? { configured: true, feed: config.feed, streamLimit: config.streamLimit } : { configured: false };

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/us/')) return false;
    const route = url.pathname.slice('/api/us/'.length);
    try {
      if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
      if (route === 'status') return sendJson(res, 200, hub?.problem ? { ...status, error: hub.problem } : status);
      if (!client || !hub) throw new HttpError(503, NOT_CONFIGURED);
      if (route === 'stream') return openStream(req, res, hub, url);
      if (route === 'search') return sendJson(res, 200, await client.search((url.searchParams.get('q') ?? '').slice(0, 40)));
      if (route === 'bars') {
        const [ticker] = tickers(url, 'symbol');
        if (!ticker) throw new HttpError(400, 'Invalid symbol');
        const end = url.searchParams.has('end') ? Number(url.searchParams.get('end')) : undefined;
        if (end !== undefined && !Number.isFinite(end)) throw new HttpError(400, 'Invalid end');
        const limit = Math.max(1, Math.min(10_000, Number(url.searchParams.get('limit')) || 1000));
        return sendJson(res, 200, await client.bars(ticker, url.searchParams.get('interval') ?? '1d', end, limit));
      }
      throw new HttpError(404, 'Not found');
    } catch (e) {
      const statusCode = e instanceof HttpError ? e.status : 502;
      return sendJson(res, statusCode, { error: e instanceof Error ? e.message : 'Request failed' });
    }
  };
}
