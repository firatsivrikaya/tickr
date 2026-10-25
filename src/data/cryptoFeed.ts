import { binanceReachable, type BinanceFeed } from './binance.ts';
import { FailoverFeed } from './failover.ts';
import { OkxFeed } from './okx.ts';

// Binance, with OKX standing in for its spot pairs while it is down or refuses this client.
export const binanceWithBackup = (binance: BinanceFeed) =>
  new FailoverFeed(binance, new OkxFeed(), { name: 'OKX', heartbeat: 'BINANCE:BTCUSDT', reachable: binanceReachable });
