import type { WireBar } from './stocks.ts';

export interface WireIndexCandle extends WireBar {
  s: string;
  i: string;
}

export interface IndexStatus {
  live: boolean;
}
