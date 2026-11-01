import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { applyTradeChange, isTrade, parseTradeChange, TRADES_KEY, type Trade, type TradeChange, type TradeCopy } from '../shared/trades.ts';
import { HttpError, readJson, sendError, sendJson, type Handler } from './http.ts';
import { JsonFile } from './jsonFile.ts';
import type { SettingsStore } from './settings.ts';

const MAX_BODY = 64 * 1024 * 1024;

function readTrades(text: string): Trade[] {
  try {
    const rows: unknown = JSON.parse(text);
    return Array.isArray(rows) ? (rows as Trade[]).filter((t) => isTrade(t)) : [];
  } catch {
    return [];
  }
}

export class TradeStore {
  private copy: TradeCopy;
  private readonly file: JsonFile<TradeCopy | null>;
  private readonly listeners = new Set<(version: number) => void>();

  constructor(dataDir: string, settings: SettingsStore) {
    this.file = new JsonFile(join(dataDir, 'trades.json'));
    const saved = this.file.read(null);
    this.copy = saved && Number.isInteger(saved.version) && Array.isArray(saved.trades) ? this.identified(saved) : this.fromSettings(settings);
  }

  private identified(saved: TradeCopy) {
    if (saved.store) {
      return saved;
    }
    const copy = { ...saved, store: randomUUID() };
    void this.file.write(copy);
    return copy;
  }

  // Trades used to sync with the settings. Moved here once, so no device has to hold the only copy.
  private fromSettings(settings: SettingsStore): TradeCopy {
    const text = settings.current.entries[TRADES_KEY];
    if (text === undefined) {
      return { store: randomUUID(), version: 0, trades: [] };
    }
    const copy = { store: randomUUID(), version: 1, trades: readTrades(text) };
    void this.file.write(copy);
    settings.change({ base: settings.version, set: {}, remove: [TRADES_KEY] });
    return copy;
  }

  get current() {
    return this.copy;
  }

  // Answers once it's on disk: a device drops its own copy of what the server says it holds.
  async change(c: TradeChange) {
    this.copy = applyTradeChange(this.copy, c);
    await this.file.save(this.copy);
    for (const listener of this.listeners) {
      listener(this.copy.version);
    }
    return this.copy;
  }

  subscribe(listener: (version: number) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export function createTradesApi(store: TradeStore): Handler {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/trades') {
      return false;
    }
    try {
      if (req.method === 'GET') {
        return sendJson(res, 200, store.current);
      }
      if (req.method === 'POST') {
        const change = parseTradeChange(await readJson(req, MAX_BODY));
        if (!change) {
          throw new HttpError(400, 'Invalid trade change');
        }
        return sendJson(res, 200, await store.change(change));
      }
      throw new HttpError(405, 'Method not allowed');
    } catch (e) {
      return sendError(res, e);
    }
  };
}
