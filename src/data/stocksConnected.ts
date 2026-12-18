import type { StockStatus } from '../../shared/stocks';

export async function stocksConnected() {
  const res = await fetch('/api/us/status').catch(() => null);
  return res?.ok ? ((await res.json()) as StockStatus).configured : false;
}
