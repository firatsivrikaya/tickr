import type { Alert } from './alerts';
import type { ListAlert } from '../shared/listAlerts';
import type { PaperAccount } from '../shared/paper';
import { parseNewsAlert, type NewsAlert } from '../shared/newsAlert';
import { parsePortfolioAlert, type PortfolioAlert } from '../shared/portfolioAlert';
import { isPortfolio, isTrade, keepKnown, type Portfolio, type Trade } from '../shared/trades';
import { isBackedUp, KEYS } from './keys';
import type { PendingRestore } from './pendingRestore';

export interface Backup {
  format: 'tickr-backup';
  version: 1;
  created: number;
  storage: Record<string, string>;
  alerts?: Alert[];
  listAlerts?: ListAlert[];
  portfolioAlert?: PortfolioAlert | null;
  newsAlert?: NewsAlert | null;
  paper?: PaperAccount;
}

function keys(storage: Storage) {
  const out: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && isBackedUp(key)) {
      out.push(key);
    }
  }
  return out;
}

export function createBackup(
  storage: Storage,
  alerts: Alert[] | undefined,
  now = Date.now(),
  paper?: PaperAccount | null,
  listAlerts?: ListAlert[],
  portfolioAlert?: PortfolioAlert | null,
  newsAlert?: NewsAlert | null,
): Backup {
  const data: Record<string, string> = {};
  for (const key of keys(storage)) {
    data[key] = storage.getItem(key) ?? '';
  }
  data[KEYS.portfolios] ??= '[]';
  return {
    format: 'tickr-backup',
    version: 1,
    created: now,
    storage: data,
    ...(alerts ? { alerts } : {}),
    ...(listAlerts ? { listAlerts } : {}),
    ...(portfolioAlert !== undefined ? { portfolioAlert } : {}),
    ...(newsAlert !== undefined ? { newsAlert } : {}),
    ...(paper ? { paper } : {}),
  };
}

export function parseBackup(text: string): Backup {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('This file isn’t a tickr backup.');
  }
  const b = raw as Partial<Backup> | null;
  if (b?.format !== 'tickr-backup' || typeof b.storage !== 'object' || b.storage === null) {
    throw new Error('This file isn’t a tickr backup.');
  }
  if (b.version !== 1) {
    throw new Error('This backup comes from a newer version of tickr.');
  }
  const storage: Record<string, string> = {};
  for (const [key, value] of Object.entries(b.storage)) {
    if (isBackedUp(key) && typeof value === 'string') {
      storage[key] = value;
    }
  }
  const alerts = Array.isArray(b.alerts) ? b.alerts : undefined;
  const listAlerts = Array.isArray(b.listAlerts) ? b.listAlerts : undefined;
  const paper = b.paper && typeof b.paper === 'object' ? b.paper : undefined;
  const portfolioAlert = b.portfolioAlert === null ? null : (parsePortfolioAlert(b.portfolioAlert) ?? undefined);
  const newsAlert = b.newsAlert === null ? null : (parseNewsAlert(b.newsAlert) ?? undefined);
  return {
    format: 'tickr-backup',
    version: 1,
    created: Number(b.created) || 0,
    storage,
    ...(alerts ? { alerts } : {}),
    ...(listAlerts ? { listAlerts } : {}),
    ...(portfolioAlert !== undefined ? { portfolioAlert } : {}),
    ...(newsAlert !== undefined ? { newsAlert } : {}),
    ...(paper ? { paper } : {}),
  };
}

function rowsIn<T>(text: string | null | undefined, valid: (row: T) => boolean): T[] | undefined {
  try {
    const rows: unknown = JSON.parse(text ?? 'null');
    return Array.isArray(rows) ? (rows as T[]).filter((r) => valid(r)) : undefined;
  } catch {
    return undefined;
  }
}

function withPortfolios(storage: Storage, backup: Backup): Record<string, string> {
  if (backup.storage[KEYS.portfolios] !== undefined) {
    return backup.storage;
  }
  const trades = rowsIn<Trade>(backup.storage[KEYS.trades], isTrade);
  const held = new Map(rowsIn<Trade>(storage.getItem(KEYS.trades), isTrade)?.map((t) => [t.id, t]));
  return {
    ...backup.storage,
    [KEYS.portfolios]: storage.getItem(KEYS.portfolios) ?? '[]',
    ...(trades ? { [KEYS.trades]: JSON.stringify(trades.map((t) => keepKnown(t, held.get(t.id)))) } : {}),
  };
}

export function applyBackup(storage: Storage, backup: Backup, current: Backup | null) {
  const before = keys(storage).map((key): [string, string] => [key, storage.getItem(key) ?? '']);
  const next = withPortfolios(storage, backup);
  const clear = () => {
    for (const key of keys(storage)) {
      storage.removeItem(key);
    }
  };
  try {
    if (current) {
      storage.setItem(KEYS.restoreUndo, JSON.stringify(current));
    } else {
      storage.removeItem(KEYS.restoreUndo);
    }
    clear();
    for (const [key, value] of Object.entries(next)) {
      storage.setItem(key, value);
    }
    const pending: PendingRestore = {
      created: backup.created,
      alerts: backup.alerts,
      listAlerts: backup.listAlerts,
      portfolioAlert: backup.portfolioAlert,
      newsAlert: backup.newsAlert,
      paper: backup.paper,
      trades: rowsIn<Trade>(next[KEYS.trades], isTrade),
      portfolios: rowsIn<Portfolio>(backup.storage[KEYS.portfolios], isPortfolio),
      undoable: current !== null,
    };
    storage.setItem(KEYS.restorePending, JSON.stringify(pending));
  } catch (e) {
    storage.removeItem(KEYS.restoreUndo);
    clear();
    for (const [key, value] of before) {
      storage.setItem(key, value);
    }
    throw e;
  }
}

export function undoBackup(storage: Storage): Backup | null {
  const raw = storage.getItem(KEYS.restoreUndo);
  if (!raw) {
    return null;
  }
  try {
    return parseBackup(raw);
  } catch {
    return null;
  }
}

export const backupFileName = (now = new Date()) => `tickr-backup-${now.toISOString().slice(0, 10)}.json`;
