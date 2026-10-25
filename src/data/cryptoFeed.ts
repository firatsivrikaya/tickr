import { binanceReachable, type BinanceFeed } from './binance.ts';
import { FailoverFeed } from './failover.ts';
import { OkxFeed } from './okx.ts';

// Where crypto spot prices come from: Binance with OKX standing in while it is down, or always one of them.
export type CryptoSource = 'auto' | 'binance' | 'okx';

export const failoverMode = (source: CryptoSource) =>
  source === 'binance' ? 'primary' : source === 'okx' ? 'backup' : 'auto';

// Binance, with OKX standing in for its spot pairs while it is down or refuses this client.
export const binanceWithBackup = (binance: BinanceFeed) =>
  new FailoverFeed(binance, new OkxFeed(), { name: 'OKX', heartbeat: 'BINANCE:BTCUSDT', reachable: binanceReachable });
