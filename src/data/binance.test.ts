import { afterEach, describe, expect, it, vi } from 'vitest';
import { BinanceFeed } from './binance';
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
