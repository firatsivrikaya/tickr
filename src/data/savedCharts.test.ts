import { describe, expect, it } from 'vitest';
import { readCharts, saveCharts } from './savedCharts';

describe('saved charts', () => {
  it('open from the network as usual when the browser has no storage', async () => {
    expect(await readCharts()).toEqual(new Map());
    await expect(saveCharts(new Map([['BINANCE:BTCUSDT|1h|regular', { candles: [], at: 0 }]]))).resolves.toBeUndefined();
  });
});
