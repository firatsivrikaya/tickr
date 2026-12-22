import { binanceReachable, type BinanceFeed } from './binance.ts';
import { FailoverFeed, type Backup } from './failover.ts';

export type CryptoSource = 'auto' | 'binance' | 'okx';

export const failoverMode = (source: CryptoSource) =>
  source === 'binance' ? 'primary' : source === 'okx' ? 'backup' : 'auto';

export const binanceWithBackup = (binance: BinanceFeed, okx: Backup) =>
  new FailoverFeed(binance, okx, { name: 'OKX', heartbeat: 'BINANCE:BTCUSDT', reachable: binanceReachable });
