import { AlertService } from './alertService.ts';
import { createAlertsApi } from './alertsApi.ts';
import { AlpacaClient } from './alpaca.ts';
import { createStocksApi, tickers } from './api.ts';
import type { StockConfig } from './config.ts';
import { HttpError, isTrustedRequest, openEventStream, sendError, type Handler } from './http.ts';
import { StockHub } from './hub.ts';
import { createKeysApi } from './keysApi.ts';
import { FeedPrices, HubPrices, type PriceListener } from './prices.ts';
import { BinanceFeed } from '../src/data/binance.ts';
import { binanceWithBackup } from '../src/data/cryptoFeed.ts';
import { OkxFeed } from '../src/data/okx.ts';
import { PushService } from './push.ts';
import { createNotifiersApi, Notifiers } from './notifiers.ts';
import { QuietGate } from './quietHours.ts';
import { createPaperApi, PaperService } from './paper.ts';
import { alpacaSplits, createPortfolioAlertApi, PortfolioAlertService } from './portfolioAlert.ts';
import { createInsidersApi, InsiderService } from './insiders.ts';
import { createFundamentalsApi, FundamentalsService } from './fundamentals.ts';
import { createFundsApi, FundService } from './funds.ts';
import { filingPoints } from '../src/data/filings.ts';
import { HyperliquidStream } from '../src/data/hyperliquid.ts';
import { indexEtf } from '../src/data/indices.ts';
import { parseSymbol, qualify, tickerOf } from '../src/data/symbols.ts';
import { holdingsOf, inKnownPortfolios } from '../shared/portfolio.ts';
import { BistDaily } from './bist.ts';
import { BistBulletin } from './bistBulletin.ts';
import { CboeDaily } from './cboe.ts';
import { CotDaily } from './cot.ts';
import { EcbRates } from './ecb.ts';
import { OunceDaily } from './ounce.ts';
import { join } from 'node:path';
import { createIndexApi, FredRates, indexInterests, IndexPrices, streamIndex } from './indices.ts';
import type { SessionLoader } from './alertService.ts';
import { calendarSessions, serverBarFeed } from './barFeeds.ts';
import { PerpHistory } from './perpHistory.ts';
import { createListAlertsApi, ListAlertService } from './listAlerts.ts';
import { createCryptoApi } from './cryptoTokens.ts';
import { createSettingsApi, SettingsStore } from './settings.ts';
import { createNewsAlertApi, NewsAlertService } from './newsAlert.ts';
import { MCP_INSTRUCTIONS, mcpTools, watchlists } from './mcpTools.ts';
import { McpServer } from './mcpProtocol.ts';
import { createSp500Api, Sp500 } from './sp500.ts';
import { createTradesApi, TradeStore } from './trades.ts';
import { createYieldsApi, TreasuryCurves } from './treasury.ts';
import { createHealthApi } from './health.ts';
import { writeFailures } from './jsonFile.ts';

export interface AppOptions {
  stocks: StockConfig | null;
  dataDir: string;
  envFile: string;
  pushContact?: string;
  publicUrl?: string;
  // SEC EDGAR asks every client to send an email it can reach the operator at.
  secContact?: string;
  version?: string;
}

function stocksFor(config: StockConfig | null, dataDir: string) {
  const client = config ? new AlpacaClient(config, undefined, join(dataDir, 'bars')) : null;
  client?.warm();
  const hub = client && config ? new StockHub(client, config) : null;
  return { config, client, hub, api: createStocksApi(config, client, hub) };
}

const sessionsFrom =
  (client: AlpacaClient | null): SessionLoader =>
  (symbol, from, to) =>
    client && (parseSymbol(symbol).market === 'us' || indexEtf(symbol)) ? calendarSessions(client, from, to) : null;

export function createApp(options: AppOptions) {
  let stocks = stocksFor(options.stocks, options.dataDir);
  const usPrices = (hub: StockHub | null) => (hub ? (onPrice: PriceListener) => new HubPrices(hub, onPrice) : null);
  const indexStream = new HyperliquidStream();
  const crypto = binanceWithBackup(new BinanceFeed(), new OkxFeed());
  const rates = new FredRates(
    undefined,
    undefined,
    {
      bist: new BistDaily(options.dataDir),
      bistfund: new BistBulletin(options.dataDir),
      cboe: new CboeDaily(),
      cot: new CotDaily(),
      ecb: new EcbRates(),
      ounce: new OunceDaily((ticker) => stocks.client?.bars(ticker, '1d', undefined, 10_000, false, undefined, false) ?? null),
    },
    join(options.dataDir, 'rates'),
  );
  const treasury = new TreasuryCurves(join(options.dataDir, 'rates'));
  const yieldsApi = createYieldsApi(treasury);
  const perps = new PerpHistory();
  const indexApi = createIndexApi(undefined, rates, perps);
  const indexPrices = (hub: StockHub | null) => (onPrice: PriceListener) =>
    new IndexPrices(indexStream, hub, onPrice, rates);
  const push = new PushService(options.dataDir, options.pushContact);
  const notifiers = new Notifiers(options.dataDir, options.publicUrl);
  const quiet = new QuietGate(options.dataDir, (event) => Promise.all([push.notify(), notifiers.notify(event, 'people')]));
  const initialUs = usPrices(stocks.hub);
  const splits = async (symbol: string) => ((await stocks.client?.actions(tickerOf(symbol)))?.splits ?? []).map((s) => ({ date: s.d, ratio: s.to / s.from }));
  const fundamentals = new FundamentalsService(options.secContact, undefined, splits);
  const insidersApi = createInsidersApi(
    new InsiderService(options.dataDir, options.secContact, { company: (symbol) => fundamentals.company(symbol), splits }),
  );
  const filings = async (symbol: string) =>
    parseSymbol(symbol).market === 'us' ? filingPoints((await fundamentals.get(symbol))?.known ?? []) : [];
  const alerts = new AlertService({
    dataDir: options.dataDir,
    sources: {
      crypto: (onPrice) => new FeedPrices(crypto, onPrice),
      ...(initialUs ? { us: initialUs } : {}),
      index: indexPrices(stocks.hub),
    },
    notify: (event) => (quiet.hold(event) ? notifiers.notify(event, 'programs') : Promise.all([push.notify(), notifiers.notify(event)])),
    quiet: () => quiet.quiet,
    sessions: sessionsFrom(stocks.client),
    bars: serverBarFeed(stocks, indexStream, rates, perps, crypto),
    filings,
  });
  let bars = serverBarFeed(stocks, indexStream, rates, perps, crypto);
  const listAlerts = new ListAlertService(options.dataDir, () => bars, (event) => alerts.record(event));
  listAlerts.start();
  const paper = new PaperService(options.dataDir, {
    crypto: (onPrice) => new FeedPrices(crypto, onPrice),
    ...(initialUs ? { us: initialUs } : {}),
    index: indexPrices(stocks.hub),
  });
  const paperApi = createPaperApi(paper);
  const settings = new SettingsStore(options.dataDir);
  const settingsApi = createSettingsApi(settings);
  const trades = new TradeStore(options.dataDir, settings);
  const tradesApi = createTradesApi(trades);
  const splitsFrom = (client: AlpacaClient | null) => (client ? alpacaSplits(client) : null);
  const portfolioAlert = new PortfolioAlertService({
    dataDir: options.dataDir,
    sources: {
      crypto: (onPrice) => new FeedPrices(crypto, onPrice),
      ...(initialUs ? { us: initialUs } : {}),
      index: indexPrices(stocks.hub),
    },
    trades,
    splits: splitsFrom(stocks.client),
    onEvent: (event) => alerts.record(event),
  });
  void portfolioAlert.start();
  const newsAlert = new NewsAlertService({
    dataDir: options.dataDir,
    lists: () => watchlists(settings.current).map((l) => ({ ...l, symbols: l.symbols.map(qualify) })),
    holdings: () => holdingsOf(inKnownPortfolios(trades.current.trades, trades.current.portfolios ?? [])).map((h) => h.symbol),
    filings: (start) => fundamentals.newestReports(start),
    companyOf: (symbol) => fundamentals.company(symbol),
    news: (tickers, since) => stocks.client?.newsSince(tickers, since) ?? Promise.resolve([]),
    price: async (symbol) => (await bars.fetchCandles(symbol, '1d', { limit: 2 })).at(-1)?.close ?? 0,
    onEvent: (event) => alerts.record(event),
  });
  newsAlert.start();
  const newsAlertApi = createNewsAlertApi(newsAlert);
  const portfolioAlertApi = createPortfolioAlertApi(portfolioAlert);
  const fundamentalsApi = createFundamentalsApi(fundamentals);
  const funds = new FundService(options.secContact);
  const fundsApi = createFundsApi(funds);
  const sp500Api = createSp500Api(new Sp500(options.dataDir, funds, fundamentals, () => stocks.client));
  const keysApi = createKeysApi(
    options.envFile,
    () => stocks.config,
    (config) => {
      stocks.hub?.close();
      stocks = stocksFor(config, options.dataDir);
      alerts.setSource('us', usPrices(stocks.hub));
      alerts.setSource('index', indexPrices(stocks.hub));
      paper.setSource('us', usPrices(stocks.hub));
      paper.setSource('index', indexPrices(stocks.hub));
      portfolioAlert.setSource('us', usPrices(stocks.hub));
      portfolioAlert.setSource('index', indexPrices(stocks.hub));
      portfolioAlert.setSplits(splitsFrom(stocks.client));
      alerts.setSessions(sessionsFrom(stocks.client));
      bars = serverBarFeed(stocks, indexStream, rates, perps, crypto);
      alerts.setBars(bars);
    },
  );
  const mcp = new McpServer(
    options.version ?? 'unknown',
    MCP_INSTRUCTIONS,
    mcpTools({
      settings: () => settings.current,
      alerts: () => alerts.snapshot(),
      listAlerts: () => listAlerts.list(),
      bars: () => bars,
      filings,
    }),
  );
  const alertsApi = createAlertsApi(alerts, push);
  const listAlertsApi = createListAlertsApi(listAlerts);
  const notifiersApi = createNotifiersApi(notifiers, quiet);
  const cryptoApi = createCryptoApi();
  const started = Date.now();
  const healthApi = createHealthApi(() => {
    const usage = stocks.client?.usage();
    return {
      now: Date.now(),
      started,
      alerts: [...alerts.checks(), ...listAlerts.checks(), ...portfolioAlert.checks(), ...newsAlert.checks()],
      alpaca: usage
        ? { lastMinute: usage.lastMinute, limit: usage.limit, refused: usage.byEndpoint.reduce((n, e) => n + e.refused, 0) }
        : null,
      rates: [...rates.copies(), ...treasury.copies()],
      writes: writeFailures(),
    };
  });
  // Browsers allow only six connections per site over HTTP/1.1, so everything live shares one stream per tab.
  const streamApi: Handler = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/stream') {
      return false;
    }
    if (req.method !== 'GET') {
      return sendError(res, new HttpError(405, 'Method not allowed'));
    }
    const cleanups: (() => void)[] = [];
    const send = openEventStream(req, res, () => cleanups.forEach((stop) => stop()));
    if (url.searchParams.get('alerts') === '1') {
      send('snapshot', alerts.snapshot());
      cleanups.push(alerts.subscribe(send));
    }
    if (url.searchParams.get('paper') === '1') {
      send('paper', paper.snapshot());
      cleanups.push(paper.subscribe(send));
    }
    if (url.searchParams.get('trades') === '1') {
      send('ledger', { version: trades.current.version, store: trades.current.store });
      cleanups.push(trades.subscribe(({ version, store }) => send('ledger', { version, store })));
    }
    if (url.searchParams.get('settings') === '1') {
      cleanups.push(settings.subscribe((version) => send('settings', { version })));
    }
    const chart = tickers(url, 'chart');
    const watch = tickers(url, 'watch');
    const hub = stocks.hub;
    if (hub && (chart.length || watch.length)) {
      const listener = { chart: new Set(chart), watch: new Set(watch), send };
      hub.add(listener);
      cleanups.push(() => hub.remove(listener));
    }
    const index = indexInterests(url);
    if (index.length) {
      cleanups.push(streamIndex(indexStream, index, send));
    }
    return true;
  };
  const handle: Handler = async (req, res) =>
    (req.url?.startsWith('/api/') && !isTrustedRequest(req) && sendError(res, new HttpError(403, 'Forbidden'))) ||
    (await streamApi(req, res)) ||
    (await keysApi(req, res)) ||
    (await stocks.api(req, res)) ||
    (await indexApi(req, res)) ||
    (await notifiersApi(req, res)) ||
    (await paperApi(req, res)) ||
    (await fundamentalsApi(req, res)) ||
    (await fundsApi(req, res)) ||
    (await insidersApi(req, res)) ||
    (await sp500Api(req, res)) ||
    (await listAlertsApi(req, res)) ||
    (await portfolioAlertApi(req, res)) ||
    (await newsAlertApi(req, res)) ||
    (await settingsApi(req, res)) ||
    (await cryptoApi(req, res)) ||
    (await yieldsApi(req, res)) ||
    (await tradesApi(req, res)) ||
    (await healthApi(req, res)) ||
    alertsApi(req, res);
  return {
    handle,
    mcp,
    close: () => {
      alerts.close();
      quiet.close();
      listAlerts.close();
      portfolioAlert.close();
      newsAlert.close();
      paper.shutdown();
      stocks.hub?.close();
      indexStream.close();
    },
  };
}
