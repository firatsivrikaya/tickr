import { AlertService } from './alertService.ts';
import { createAlertsApi } from './alertsApi.ts';
import { AlpacaClient } from './alpaca.ts';
import { createStocksApi } from './api.ts';
import type { StockConfig } from './config.ts';
import type { Handler } from './http.ts';
import { StockHub } from './hub.ts';
import { BinancePrices, HubPrices } from './prices.ts';
import { PushService } from './push.ts';

export interface AppOptions {
  stocks: StockConfig | null;
  dataDir: string;
  pushContact?: string;
}

export function createApp(options: AppOptions) {
  const client = options.stocks ? new AlpacaClient(options.stocks) : null;
  const hub = client && options.stocks ? new StockHub(client, options.stocks) : null;
  const push = new PushService(options.dataDir, options.pushContact);
  const alerts = new AlertService({
    dataDir: options.dataDir,
    sources: {
      crypto: (onPrice) => new BinancePrices(onPrice),
      ...(hub ? { us: (onPrice) => new HubPrices(hub, onPrice) } : {}),
    },
    notify: () => push.notify(),
  });
  const stocksApi = createStocksApi(options.stocks, client, hub);
  const alertsApi = createAlertsApi(alerts, push);
  const handle: Handler = async (req, res) => (await stocksApi(req, res)) || alertsApi(req, res);
  return { handle, close: () => alerts.close() };
}
