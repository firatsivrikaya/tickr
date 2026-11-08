import type { Alert } from './alerts';
import type { ListAlert } from '../shared/listAlerts';
import type { PaperAccount } from '../shared/paper';
import { parsePortfolioAlert, type PortfolioAlert } from '../shared/portfolioAlert';
import { isTrade, type Trade } from '../shared/trades';
import { isBackedUp, KEYS } from './keys';
import type { PendingRestore } from './pendingRestore';

export interface Backup {
  format: 'tickr-backup';
  version: 1;
  created: number;
  storage: Record<string, string>;
  // These live on the server, not in the browser.
  alerts?: Alert[];
  listAlerts?: ListAlert[];
  // Null when the server had no rule, so restoring removes one.
  portfolioAlert?: PortfolioAlert | null;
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
): Backup {
  const data: Record<string, string> = {};
  for (const key of keys(storage)) {
    data[key] = storage.getItem(key) ?? '';
  }
  return {
    format: 'tickr-backup',
    version: 1,
    created: now,
    storage: data,
    ...(alerts ? { alerts } : {}),
    ...(listAlerts ? { listAlerts } : {}),
    ...(portfolioAlert !== undefined ? { portfolioAlert } : {}),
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
  return {
    format: 'tickr-backup',
    version: 1,
    created: Number(b.created) || 0,
    storage,
    ...(alerts ? { alerts } : {}),
    ...(listAlerts ? { listAlerts } : {}),
    ...(portfolioAlert !== undefined ? { portfolioAlert } : {}),
    ...(paper ? { paper } : {}),
  };
}

function tradesIn(backup: Backup): Trade[] | undefined {
  const text = backup.storage[KEYS.trades];
  if (text === undefined) {
    return undefined;
  }
  try {
    const rows: unknown = JSON.parse(text);
    return Array.isArray(rows) ? (rows as Trade[]).filter((t) => isTrade(t)) : undefined;
  } catch {
    return undefined;
  }
}

// Keeps the current state so the restore can be undone; the reloaded page sends the alerts, paper account and
// trades on.
// A restore that doesn't fit leaves everything as it was.
export function applyBackup(storage: Storage, backup: Backup, current: Backup | null) {
  const before = keys(storage).map((key): [string, string] => [key, storage.getItem(key) ?? '']);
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
    for (const [key, value] of Object.entries(backup.storage)) {
      storage.setItem(key, value);
    }
    const pending: PendingRestore = {
      created: backup.created,
      alerts: backup.alerts,
      listAlerts: backup.listAlerts,
      portfolioAlert: backup.portfolioAlert,
      paper: backup.paper,
      trades: tradesIn(backup),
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
