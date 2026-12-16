import { describe, expect, it } from 'vitest';
import { readChart, saveChart } from './savedCharts';

describe('saved charts', () => {
  it('open from the network as usual when the browser has no storage', async () => {
    expect(await readChart('BINANCE:BTCUSDT|1h|regular')).toBeNull();
    await expect(saveChart('BINANCE:BTCUSDT|1h|regular', { candles: [], at: 0 })).resolves.toBeUndefined();
  });
});
