import type { StockStatus } from '../../shared/stocks';

// Asked before a stocks request that isn't needed without keys, so it doesn't fail in the console.
export async function stocksConnected() {
  const res = await fetch('/api/us/status').catch(() => null);
  return res?.ok ? ((await res.json()) as StockStatus).configured : false;
}
