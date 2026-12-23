import type { CachedCandles } from './candleCache';

const DB = 'tickr';
const STORE = 'charts';
const BY_AGE = 'at';
const MAX_SAVED = 250;

function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let db: Promise<IDBDatabase> | null = null;

function database() {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 3);
    req.onupgradeneeded = () => {
      if (req.result.objectStoreNames.contains(STORE)) {
        req.result.deleteObjectStore(STORE);
      }
      req.result.createObjectStore(STORE).createIndex(BY_AGE, BY_AGE);
    };
    req.onsuccess = () => {
      // Another tab on a newer build can't upgrade the database while this one holds it open.
      req.result.onversionchange = () => {
        req.result.close();
        db = null;
      };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
  return db;
}

// Kept in IndexedDB rather than localStorage, whose small quota settings and drawings need.
export async function readChart(key: string): Promise<CachedCandles | null> {
  try {
    const saved = await request<CachedCandles | undefined>((await database()).transaction(STORE).objectStore(STORE).get(key));
    return saved ?? null;
  } catch {
    return null;
  }
}

export async function saveChart(key: string, chart: CachedCandles) {
  try {
    const store = (await database()).transaction(STORE, 'readwrite').objectStore(STORE);
    store.put(chart, key);
    let extra = (await request(store.count())) - MAX_SAVED;
    if (extra <= 0) {
      return;
    }
    const oldest = store.index(BY_AGE).openCursor();
    oldest.onsuccess = () => {
      if (oldest.result && extra-- > 0) {
        oldest.result.delete();
        oldest.result.continue();
      }
    };
  } catch {
  }
}
