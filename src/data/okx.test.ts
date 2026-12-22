import { afterEach, describe, expect, it, vi } from 'vitest';
import { OkxFeed } from './okx';
import { okxInstrument } from './okxInstrument';

const row = (t: number) => [String(t), '1', '2', '0.5', '1.5', '10', '15', '15', '1'];

afterEach(() => vi.unstubAllGlobals());

describe('OKX', () => {
  it("names Binance's spot pairs as OKX does, and leaves perpetuals out", () => {
    expect(okxInstrument('BINANCE:BTCUSDT')).toBe('BTC-USDT');
    expect(okxInstrument('BINANCE:ETHBTC')).toBe('ETH-BTC');
    expect(okxInstrument('BINANCE:BTCUSDT.P')).toBeNull();
    expect(okxInstrument('BINANCE:USDT')).toBeNull();
  });

  it('pages back from the recent endpoint into the history one, oldest first, in UTC days', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      const after = Number(new URL(url).searchParams.get('after') ?? 1_000_000);
      const limit = Number(new URL(url).searchParams.get('limit'));
      const data = Array.from({ length: limit }, (_, i) => row(after - (i + 1) * 1000));
      return Response.json({ code: '0', msg: '', data });
    });
    const bars = await new OkxFeed().fetchCandles('BINANCE:BTCUSDT', '1d', { limit: 450 });
    expect(bars).toHaveLength(450);
    expect(bars[0].time).toBeLessThan(bars[449].time);
    expect(bars[449]).toEqual({ time: 999_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 });
    expect(urls.map((u) => new URL(u).pathname.split('/').pop())).toEqual(['candles', 'history-candles', 'history-candles']);
    expect(new URL(urls[0]).searchParams.get('bar')).toBe('1Dutc');
    expect(new URL(urls[1]).searchParams.get('after')).toBe('700000');
  });

  it('reads an end time as bars up to it, and reports what it lacks', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return Response.json({ code: '51001', msg: "Instrument ID doesn't exist", data: [] });
    });
    const feed = new OkxFeed();
    await expect(feed.fetchCandles('BINANCE:NOPEUSDT', '1h', { endTime: 5000, limit: 10 })).rejects.toMatchObject({ kind: 'not-found' });
    expect(new URL(urls[0]).searchParams.get('after')).toBe('5001');
    expect(new URL(urls[0]).pathname).toMatch(/history-candles$/);
    await expect(feed.fetchCandles('BINANCE:BTCUSDT', '8h')).rejects.toThrow('no 8h bars');
    expect(feed.supportsInterval('BINANCE:BTCUSDT', '3d')).toBe(false);
  });
});
