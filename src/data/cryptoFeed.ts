import { binanceReachable, type BinanceFeed } from './binance.ts';
import { FailoverFeed } from './failover.ts';
import { OkxFeed } from './okx.ts';

export type CryptoSource = 'auto' | 'binance' | 'okx';

export const failoverMode = (source: CryptoSource) =>
  source === 'binance' ? 'primary' : source === 'okx' ? 'backup' : 'auto';

export const binanceWithBackup = (binance: BinanceFeed) =>
  new FailoverFeed(binance, new OkxFeed(), { name: 'OKX', heartbeat: 'BINANCE:BTCUSDT', reachable: binanceReachable });
