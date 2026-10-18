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
  return { config, hub, api: createStocksApi(config, client, hub) };
}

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
  });
  const keysApi = createKeysApi(
    options.envFile,
    () => stocks.config,
    (config) => {
      stocks.hub?.close();
      stocks = stocksFor(config);
      alerts.setSource('us', usPrices(stocks.hub));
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
