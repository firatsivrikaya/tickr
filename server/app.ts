import { AlertService } from './alertService.ts';
import { createAlertsApi } from './alertsApi.ts';
import { AlpacaClient } from './alpaca.ts';
import { createStocksApi } from './api.ts';
import type { StockConfig } from './config.ts';
import type { Handler } from './http.ts';
import { StockHub } from './hub.ts';
import { createKeysApi } from './keysApi.ts';
import { BinancePrices, HubPrices, type PriceListener } from './prices.ts';
import { PushService } from './push.ts';
import { newYorkTime } from '../src/data/sessions.ts';
import { parseSymbol } from '../src/data/symbols.ts';
import type { SessionLoader } from './alertService.ts';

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
  (symbol, from, to) => {
    if (!client || parseSymbol(symbol).market !== 'us') return null;
    const first = new Date(from).getUTCFullYear();
    const years = Array.from({ length: new Date(to).getUTCFullYear() - first + 1 }, (_, i) => first + i);
    return Promise.all(years.map((y) => client.calendar(y))).then((calendars) =>
      calendars.flat().map((d) => ({
        preOpen: newYorkTime(d.d, d.pre),
        open: newYorkTime(d.d, d.o),
        close: newYorkTime(d.d, d.c),
        postClose: newYorkTime(d.d, d.post),
      })),
    );
  };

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
  });
  const keysApi = createKeysApi(
    options.envFile,
    () => stocks.config,
    (config) => {
      stocks.hub?.close();
      stocks = stocksFor(config);
      alerts.setSource('us', usPrices(stocks.hub));
      alerts.setSessions(sessionsFrom(stocks.client));
    },
  );
  const alertsApi = createAlertsApi(alerts, push);
  const handle: Handler = async (req, res) =>
    (await keysApi(req, res)) || (await stocks.api(req, res)) || alertsApi(req, res);
  return {
    handle,
    close: () => {
      alerts.close();
      stocks.hub?.close();
    },
  };
}
