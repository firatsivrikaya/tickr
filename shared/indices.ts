import type { WireBar } from './stocks.ts';

// The forming bar of one index at one interval, as the server's stream sends it.
export interface WireIndexCandle extends WireBar {
  s: string;
  i: string;
}

export interface IndexStatus {
  live: boolean;
}
