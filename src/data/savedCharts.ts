import type { CachedCandles } from './candleCache';

const DB = 'tickr';
const STORE = 'charts';
const OPEN = 'open';

function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let db: Promise<IDBDatabase> | null = null;

function database() {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    // Version 2 drops the charts saved while a reused stock ticker still came with its previous holder's bars.
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      if (req.result.objectStoreNames.contains(STORE)) {
        req.result.deleteObjectStore(STORE);
      }
      req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return db;
}

// The charts open when the page was last left, by candle cache key, so a reopened page paints them at once while
// their newest bars load. Kept in IndexedDB rather than localStorage, whose small quota settings and drawings need.
export async function readCharts(): Promise<Map<string, CachedCandles>> {
  try {
    const store = (await database()).transaction(STORE).objectStore(STORE);
    const saved = await request<unknown>(store.get(OPEN));
    return saved instanceof Map ? saved : new Map();
  } catch {
    return new Map();
  }
}

export async function saveCharts(charts: Map<string, CachedCandles>) {
  try {
    (await database()).transaction(STORE, 'readwrite').objectStore(STORE).put(charts, OPEN);
  } catch {
    // Without storage the next visit loads from the network, as it would have anyway.
  }
}
