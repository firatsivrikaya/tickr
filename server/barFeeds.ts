import { TIMEFRAMES, type WireTrade } from '../shared/stocks.ts';
import { RegularSessions, TradeAggregator, settleDays } from '../src/data/aggregate.ts';
import { isIntraday } from '../src/data/regularHours.ts';
import { BINANCE_INTERVALS } from '../src/data/binance.ts';
import { HyperliquidFeed, PERP_PROFILE, type HyperliquidStream } from '../src/data/hyperliquid.ts';
import { IndexFeed } from '../src/data/indexFeed.ts';
import { NEW_YORK_CALENDAR, UTC_CALENDAR } from '../src/data/intervals.ts';
import { ResamplingFeed } from '../src/data/resample.ts';
import { newYorkTime } from '../src/data/sessions.ts';
import { parseSymbol, tickerOf, type Market } from '../src/data/symbols.ts';
import { SpreadFeed } from '../src/data/spread.ts';
import type { Candle, CandleRequest, ConnectionState, DataFeed, Interval, TradingSession } from '../src/data/types.ts';
import type { BarFeed } from '../src/studyAlerts.ts';
import type { AlpacaClient } from './alpaca.ts';
import type { Listener, StockHub } from './hub.ts';
import { FredBars, type FredRates } from './indices.ts';
import { busy, type PerpHistory } from './perpHistory.ts';

export function calendarSessions(client: AlpacaClient, from: number, to: number): Promise<TradingSession[]> {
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
}

// The server side of the browser's stocks feed: history straight from Alpaca, live bars from the hub's trade
// stream through the same aggregator, so indicator alerts see the bars the chart shows.
export class AlpacaBars implements DataFeed {
  private readonly client: AlpacaClient;
  private readonly hub: StockHub;

  constructor(client: AlpacaClient, hub: StockHub) {
    this.client = client;
    this.hub = hub;
  }

  async fetchCandles(symbol: string, interval: Interval, opts: CandleRequest = {}): Promise<Candle[]> {
    const bars = await this.client.bars(tickerOf(symbol), interval, opts.endTime, opts.limit ?? 1000);
    return bars.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }));
  }

  sessions(_symbol: string, from: number, to: number) {
    return calendarSessions(this.client, from, to);
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
    seed?: Candle,
  ) {
    // Daily and longer bars are the regular session's, in history and so live too; nothing outside a session is a bar.
    const calendar = new RegularSessions((from, to) => this.sessions(symbol, from, to));
    const aggregator = new TradeAggregator(interval, seed, (t) => (isIntraday(interval) ? calendar.trading(t) : calendar.has(t)));
    const listener: Listener = {
      chart: new Set([tickerOf(symbol)]),
      watch: new Set(),
      send: (event, data) => {
        if (event !== 'trades') {
          return;
        }
        let latest: Candle | null = null;
        for (const t of data as WireTrade[]) {
          latest = aggregator.add(t.p, t.v, t.t) ?? latest;
        }
        if (latest) {
          onCandle(latest);
        }
      },
    };
    this.hub.add(listener);
    onState?.('open');
    const stopSettling = isIntraday(interval)
      ? () => {}
      : settleDays(calendar, async (live) => {
          const bar = (await this.fetchCandles(symbol, interval, { limit: 1 })).at(-1);
          if (bar && live()) {
            aggregator.settled(bar);
            onCandle(bar);
          }
        });
    return () => {
      stopSettling();
      this.hub.remove(listener);
    };
  }

  subscribeTickers() {
    return () => {};
  }

  async searchSymbols() {
    return [];
  }
}

export function serverBarFeed(
  stocks: { client: AlpacaClient | null; hub: StockHub | null },
  indexStream: HyperliquidStream,
  rates: FredRates,
  perps: PerpHistory,
  crypto: DataFeed,
): BarFeed {
  const us =
    stocks.client && stocks.hub
      ? new ResamplingFeed(new AlpacaBars(stocks.client, stocks.hub), {
          natives: Object.keys(TIMEFRAMES),
          calendar: NEW_YORK_CALENDAR,
          zone: 'new-york',
          liveAnyInterval: true,
        })
      : null;
  const feeds: Record<Market, BarFeed | null> = {
    crypto: new ResamplingFeed(crypto, { natives: BINANCE_INTERVALS, calendar: UTC_CALENDAR, zone: 'utc' }),
    us,
    index: new IndexFeed(
      new ResamplingFeed(
        new HyperliquidFeed(indexStream, (t, i, o) => perps.candles(t, i, o) ?? Promise.reject(busy())),
        PERP_PROFILE,
      ),
      us,
      new ResamplingFeed(new FredBars(rates), { natives: ['1d'], calendar: UTC_CALENDAR, zone: 'utc' }),
    ),
    spread: new SpreadFeed(() => bars),
  };
  const bars: BarFeed = {
    fetchCandles(symbol, interval, opts) {
      const feed = feeds[parseSymbol(symbol).market];
      return feed ? feed.fetchCandles(symbol, interval, opts) : Promise.reject(new Error('US stocks are not connected'));
    },
    subscribeCandles(symbol, interval, onCandle, onState, seed, request) {
      const feed = feeds[parseSymbol(symbol).market];
      return feed ? feed.subscribeCandles(symbol, interval, onCandle, onState, seed, request) : () => {};
    },
  };
  return bars;
}
