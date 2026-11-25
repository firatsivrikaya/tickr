import { afterEach, describe, expect, it, vi } from 'vitest';
import { BinanceFeed, WeightMeter } from './binance';
import { feedErrorKind, type LiveTrade } from './types';
import { isPerpetual, pairOf, perpetualTicker } from './symbols';

const json = (body: unknown) => new Response(JSON.stringify(body));
const kline = (t: number) => [t, '1', '2', '0.5', '1.5', '10', t + 59_999, '15', 7, '6', '9', '0'];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('perpetual tickers', () => {
  it('carry a .P suffix on the pair', () => {
    expect(perpetualTicker('BTCUSDT')).toBe('BTCUSDT.P');
    expect(isPerpetual('BTCUSDT.P')).toBe(true);
    expect(isPerpetual('BTCUSDT')).toBe(false);
    expect(pairOf('BTCUSDT.P')).toBe('BTCUSDT');
    expect(pairOf('BTCUSDT')).toBe('BTCUSDT');
  });
});

describe('BinanceFeed', () => {
  it('fetches perpetual bars from the futures exchange and spot bars from spot, with the bought volume', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return json([kline(0)]);
    });
    const feed = new BinanceFeed();
    const [perp] = await feed.fetchCandles('BINANCE:BTCUSDT.P', '1m');
    await feed.fetchCandles('BINANCE:BTCUSDT', '1m');
    expect(urls[0]).toMatch(/^https:\/\/fapi\.binance\.com\/fapi\/v1\/klines\?symbol=BTCUSDT&/);
    expect(urls[1]).toMatch(/^https:\/\/api\.binance\.com\/api\/v3\/klines\?symbol=BTCUSDT&/);
    expect(perp).toEqual({ time: 0, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10, buyVolume: 6 });
  });

  it('finds perpetuals right after their spot pair and leaves out dated futures', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      json(
        url.includes('fapi')
          ? [{ symbol: 'BTCUSDT' }, { symbol: 'BTCUSDT_261225' }, { symbol: 'ETHUSDT' }]
          : [{ symbol: 'BTCUSDT' }, { symbol: 'BTCUSDC' }, { symbol: 'ETHBTC' }],
      ),
    );
    const results = await new BinanceFeed().searchSymbols('btc');
    expect(results.map((r) => r.ticker)).toEqual(['BTCUSDT', 'BTCUSDT.P', 'BTCUSDC', 'ETHBTC']);
    expect(results[1]).toMatchObject({ id: 'BINANCE:BTCUSDT.P', note: 'Perpetual' });
  });

  it('still finds spot pairs when the futures exchange is down', async () => {
    vi.stubGlobal('fetch', async (url: string) => (url.includes('fapi') ? new Response('', { status: 503 }) : json([{ symbol: 'BTCUSDT' }])));
    const results = await new BinanceFeed().searchSymbols('BTC');
    expect(results.map((r) => r.ticker)).toEqual(['BTCUSDT']);
  });
});

describe('BinanceFeed trades', () => {
  class FakeSocket {
    static all: FakeSocket[] = [];
    readyState = 1;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    constructor(readonly url: string) {
      FakeSocket.all.push(this);
    }
    send() {}
    close() {}
  }

  it('reports each trade with the side that took it, from the pair\'s own exchange', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    const feed = new BinanceFeed();
    const spot: LiveTrade[] = [];
    const perp: LiveTrade[] = [];
    const stopSpot = feed.trades('BINANCE:BTCUSDT', (t) => spot.push(t));
    const stopPerp = feed.trades('BINANCE:BTCUSDT.P', (t) => perp.push(t));
    const [spotSocket, perpSocket] = FakeSocket.all;
    expect(spotSocket.url).toContain('stream.binance.com');
    expect(perpSocket.url).toContain('fstream.binance.com');
    const send = (ws: FakeSocket, data: unknown) => ws.onmessage?.({ data: JSON.stringify({ stream: 'btcusdt@aggTrade', data }) });
    send(spotSocket, { p: '100.5', q: '0.25', T: 1000, l: 7, m: false });
    send(spotSocket, { p: '100.4', q: '2', T: 1001, l: 8, m: true });
    send(perpSocket, { p: '101', q: '3', T: 1002, l: 9, m: true });
    expect(spot).toEqual([
      { time: 1000, price: 100.5, quantity: 0.25, buy: true },
      { time: 1001, price: 100.4, quantity: 2, buy: false },
    ]);
    expect(perp).toEqual([{ time: 1002, price: 101, quantity: 3, buy: false }]);
    stopSpot();
    stopPerp();
    send(spotSocket, { p: '100.6', q: '1', T: 1003, l: 10, m: false });
    expect(spot).toHaveLength(2);
    vi.useRealTimers();
  });
});

describe('WeightMeter', () => {
  it('declines background requests past the budget until the next minute, never chart requests', () => {
    let now = 60_000 * 1000 + 5_000;
    const meter = new WeightMeter(10, () => now);
    meter.take(8, true);
    expect(() => meter.take(5, true)).toThrow(/busy/);
    meter.take(5, false);
    now += 60_000;
    meter.take(8, true);
  });

  it('holds every request after Binance asks for a pause, at least until the minute turns', () => {
    let now = 60_000 * 1000 + 50_000;
    const meter = new WeightMeter(10, () => now);
    meter.pause(0);
    expect(() => meter.take(1, false)).toThrow();
    now += 10_000;
    meter.take(1, false);
    meter.pause(30);
    now += 29_000;
    expect(() => meter.take(1, false)).toThrow();
  });
});

describe('BinanceFeed rate limits', () => {
  it('reports a 429 as busy and pauses that exchange', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return new Response('', { status: 429, headers: { 'retry-after': '5' } });
    });
    const feed = new BinanceFeed();
    const first = await feed.fetchCandles('BINANCE:LTCUSDT.P', '1m').catch((e: unknown) => e);
    expect(feedErrorKind(first)).toBe('busy');
    const second = await feed.fetchCandles('BINANCE:LTCUSDT.P', '1m').catch((e: unknown) => e);
    expect(feedErrorKind(second)).toBe('busy');
    expect(calls).toHaveLength(1);
  });
});
