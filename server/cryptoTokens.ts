import { PromiseCache } from './cache.ts';
import { HttpError, sendError, sendJson, type Handler } from './http.ts';

const PRODUCTS_URL = 'https://www.binance.com/bapi/asset/v2/public/asset-service/product/get-products';
const TTL = 6 * 3_600_000;

interface Product {
  b?: string;
  tags?: string[];
}

export function stockTokens(products: Product[]) {
  return [...new Set(products.flatMap((p) => (p.b && p.tags?.includes('bStocks') ? [p.b] : [])))].sort();
}

// Which coins are tokenized stocks, which only Binance's own product list says. It sits on a page rather than the API,
// so a browser can't read it. Without it the heatmap just shows them.
export function createCryptoApi(fetchFn: typeof fetch = (u, i) => fetch(u, i)): Handler {
  const cache = new PromiseCache<string[]>(1);
  const load = async () => {
    const res = await fetchFn(PRODUCTS_URL, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      throw new HttpError(502, `Binance: ${res.status}`);
    }
    return stockTokens(((await res.json()) as { data?: Product[] }).data ?? []);
  };
  return async (req, res) => {
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/api/crypto/stock-tokens') {
      return false;
    }
    try {
      return sendJson(res, 200, await cache.get('tokens', TTL, load));
    } catch (e) {
      return sendError(res, e);
    }
  };
}
