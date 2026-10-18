import { AlertService } from './alertService.ts';
import { createAlertsApi } from './alertsApi.ts';
import { AlpacaClient } from './alpaca.ts';
import { createStocksApi, tickers } from './api.ts';
import type { StockConfig } from './config.ts';
import { HttpError, openEventStream, sendError, type Handler } from './http.ts';
import { StockHub } from './hub.ts';
import { createKeysApi } from './keysApi.ts';
import { BinancePrices, HubPrices, type PriceListener } from './prices.ts';
import { PushService } from './push.ts';
import { parseSymbol } from '../src/data/symbols.ts';
import type { SessionLoader } from './alertService.ts';
import { calendarSessions, serverBarFeed } from './barFeeds.ts';

export interface AppOptions {
  stocks: StockConfig | null;
  dataDir: string;
  envFile: string;
  pushContact?: string;
}

function stocksFor(config: StockConfig | null) {
  const client = config ? new AlpacaClient(config) : null;
  client?.warm();
  const hub = client && config ? new StockHub(client, config) : null;
  return { config, client, hub, api: createStocksApi(config, client, hub) };
}

// US line alerts are measured in trading time, so the alert service needs the exchange calendar.
const sessionsFrom =
  (client: AlpacaClient | null): SessionLoader =>
  (symbol, from, to) =>
    client && parseSymbol(symbol).market === 'us' ? calendarSessions(client, from, to) : null;

export function createApp(options: AppOptions) {
  let stocks = stocksFor(options.stocks);
  const usPrices = (hub: StockHub | null) => (hub ? (onPrice: PriceListener) => new HubPrices(hub, onPrice) : null);
  const push = new PushService(options.dataDir, options.pushContact);
  const initialUs = usPrices(stocks.hub);
  const alerts = new AlertService({
    dataDir: options.dataDir,
    sources: {
      crypto: (onPrice) => new BinancePrices(onPrice),
      ...(initialUs ? { us: initialUs } : {}),
    },
    notify: () => push.notify(),
    sessions: sessionsFrom(stocks.client),
    bars: serverBarFeed(stocks),
  });
  const keysApi = createKeysApi(
    options.envFile,
    () => stocks.config,
    (config) => {
      stocks.hub?.close();
      stocks = stocksFor(config);
      alerts.setSource('us', usPrices(stocks.hub));
      alerts.setSessions(sessionsFrom(stocks.client));
      alerts.setBars(serverBarFeed(stocks));
    },
  );
  const alertsApi = createAlertsApi(alerts, push);
  // One event stream per browser tab for everything live (alerts, stock trades and quotes). Browsers allow only
  // six connections per site over HTTP/1.1, so a stream per feature starved a second tab of connections.
  const streamApi: Handler = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/stream') return false;
    if (req.method !== 'GET') return sendError(res, new HttpError(405, 'Method not allowed'));
    const cleanups: (() => void)[] = [];
    const send = openEventStream(req, res, () => cleanups.forEach((stop) => stop()));
    if (url.searchParams.get('alerts') === '1') {
      send('snapshot', alerts.snapshot());
      cleanups.push(alerts.subscribe(send));
    }
    const chart = tickers(url, 'chart');
    const watch = tickers(url, 'watch');
    const hub = stocks.hub;
    if (hub && (chart.length || watch.length)) {
      const listener = { chart: new Set(chart), watch: new Set(watch), send };
      hub.add(listener);
      cleanups.push(() => hub.remove(listener));
    }
    return true;
  };
  const handle: Handler = async (req, res) =>
    (await streamApi(req, res)) || (await keysApi(req, res)) || (await stocks.api(req, res)) || alertsApi(req, res);
  return {
    handle,
    close: () => {
      alerts.close();
      stocks.hub?.close();
    },
  };
}
