import type { IncomingMessage, ServerResponse } from 'node:http';
import { TICKER_PATTERN, type StockStatus, type WireActions } from '../shared/stocks.ts';
import { MAX_BATCH_SYMBOLS, type AlpacaClient } from './alpaca.ts';
import type { StockConfig } from './config.ts';
import { HttpError, openEventStream, sendError, sendJson, type Handler } from './http.ts';
import type { Listener, StockHub } from './hub.ts';

const MAX_SYMBOLS = 2000;
const NOT_CONFIGURED =
  'US stocks are not connected. Add your Alpaca keys in tickr.';

export function tickers(url: URL, key: string) {
  const raw = (url.searchParams.get(key) ?? '').toUpperCase().split(',');
  return [...new Set(raw.filter((s) => TICKER_PATTERN.test(s)))].slice(0, MAX_SYMBOLS);
}

function openStream(req: IncomingMessage, res: ServerResponse, hub: StockHub, url: URL) {
  const listener: Listener = {
    chart: new Set(tickers(url, 'chart')),
    watch: new Set(tickers(url, 'watch')),
    send: (event, data) => send(event, data),
  };
  const send = openEventStream(req, res, () => hub.remove(listener));
  hub.add(listener);
  return true;
}

export function createStocksApi(config: StockConfig | null, client: AlpacaClient | null, hub: StockHub | null): Handler {
  const status: StockStatus = config ? { configured: true, feed: config.feed, streamLimit: config.streamLimit } : { configured: false };

  return async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/us/')) {
      return false;
    }
    const route = url.pathname.slice('/api/us/'.length);
    try {
      if (req.method !== 'GET') {
        throw new HttpError(405, 'Method not allowed');
      }
      if (route === 'status') {
        return sendJson(res, 200, hub?.problem ? { ...status, error: hub.problem } : status);
      }
      if (!client || !hub) {
        throw new HttpError(503, NOT_CONFIGURED);
      }
      if (route === 'usage') {
        return sendJson(res, 200, client.usage());
      }
      if (route === 'stream') {
        return openStream(req, res, hub, url);
      }
      if (route === 'search') {
        return sendJson(res, 200, await client.search((url.searchParams.get('q') ?? '').slice(0, 40)));
      }
      if (route === 'assets') {
        return sendJson(res, 200, await client.listed(tickers(url, 'symbols')));
      }
      if (route === 'screener') {
        return sendJson(res, 200, await client.screener());
      }
      if (route === 'news') {
        const symbol = (url.searchParams.get('symbol') ?? '').toUpperCase();
        if (!TICKER_PATTERN.test(symbol)) {
          throw new HttpError(400, 'Invalid symbol');
        }
        return sendJson(res, 200, await client.news(symbol));
      }
      if (route === 'news/many') {
        const before = Number(url.searchParams.get('before') ?? NaN);
        const wanted = tickers(url, 'symbols');
        return sendJson(res, 200, wanted.length ? await client.newsOf(wanted, Number.isFinite(before) ? before : undefined) : { stories: [], more: false });
      }
      if (route === 'splits') {
        const wanted = tickers(url, 'symbols');
        const found = await client.actionsMany(wanted);
        const out: Record<string, WireActions['splits']> = {};
        found.forEach((r, i) => {
          if (r.status === 'fulfilled') {
            out[wanted[i]] = r.value.splits;
          }
        });
        return sendJson(res, 200, out);
      }
      if (route === 'dividends') {
        return sendJson(res, 200, await client.dividends(tickers(url, 'symbols')));
      }
      if (route === 'actions') {
        const [ticker] = tickers(url, 'symbol');
        if (!ticker) {
          throw new HttpError(400, 'Invalid symbol');
        }
        return sendJson(res, 200, await client.actions(ticker));
      }
      if (route === 'options/chain' || route === 'options/outlook') {
        const [ticker] = tickers(url, 'symbol');
        if (!ticker) {
          throw new HttpError(400, 'Invalid symbol');
        }
        const background = url.searchParams.get('background') === '1';
        if (background && client.busy) {
          res.writeHead(204).end();
          return true;
        }
        if (route === 'options/chain') {
          return sendJson(res, 200, await client.options.chain(ticker, url.searchParams.get('expiry'), background));
        }
        const price = Number(url.searchParams.get('price'));
        if (!(price > 0)) {
          throw new HttpError(400, 'Invalid price');
        }
        return sendJson(res, 200, await client.options.outlook(ticker, Number(url.searchParams.get('horizon')), price, background));
      }
      if (route === 'calendar') {
        const year = Number(url.searchParams.get('year'));
        if (!Number.isInteger(year) || year < 2000 || year > 2100) {
          throw new HttpError(400, 'Invalid year');
        }
        return sendJson(res, 200, await client.calendar(year));
      }
      const adjustment = url.searchParams.get('adjust') === 'dividends' ? 'all' : 'split';
      if (route === 'bars/many') {
        const symbols = tickers(url, 'symbols').slice(0, MAX_BATCH_SYMBOLS);
        if (!symbols.length) {
          throw new HttpError(400, 'Invalid symbols');
        }
        const limit = Math.max(1, Math.min(1000, Number(url.searchParams.get('limit')) || 250));
        const interval = url.searchParams.get('interval') ?? '1d';
        if (url.searchParams.get('background') !== '1') {
          return sendJson(res, 200, await client.barsMany(symbols, interval, limit, adjustment));
        }
        const bars = client.backgroundBarsMany(symbols, interval, limit, adjustment);
        if (!bars) {
          res.writeHead(204).end();
          return true;
        }
        return sendJson(res, 200, await bars);
      }
      if (route === 'bars') {
        const [ticker] = tickers(url, 'symbol');
        if (!ticker) {
          throw new HttpError(400, 'Invalid symbol');
        }
        const end = url.searchParams.has('end') ? Number(url.searchParams.get('end')) : undefined;
        if (end !== undefined && !Number.isFinite(end)) {
          throw new HttpError(400, 'Invalid end');
        }
        const limit = Math.max(1, Math.min(10_000, Number(url.searchParams.get('limit')) || 1000));
        const interval = url.searchParams.get('interval') ?? '1d';
        const overnight = url.searchParams.get('hours') !== 'regular';
        const gone = new AbortController();
        res.on('close', () => {
          if (!res.writableFinished) {
            gone.abort();
          }
        });
        if (url.searchParams.get('background') === '1') {
          const bars = client.backgroundBars(ticker, interval, end, limit, gone.signal, overnight, adjustment);
          if (!bars) {
            res.writeHead(204).end();
            return true;
          }
          return sendJson(res, 200, await bars);
        }
        return sendJson(res, 200, await client.bars(ticker, interval, end, limit, false, gone.signal, overnight, adjustment));
      }
      throw new HttpError(404, 'Not found');
    } catch (e) {
      return sendError(res, e);
    }
  };
}
