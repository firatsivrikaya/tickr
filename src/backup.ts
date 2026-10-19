import type { Alert } from './alerts';
import type { PaperAccount } from '../shared/paper';

// Everything tickr keeps in the browser lives under this prefix: settings, watchlists, layouts, drawings, templates
// and scripts. The keys that carry a restore across the reload sit outside it, so a restore never overwrites them.
const PREFIX = 'tickr:';
const PENDING_KEY = 'tickr-restore-pending';
const UNDO_KEY = 'tickr-restore-undo';

export interface Backup {
  format: 'tickr-backup';
  version: 1;
  created: number;
  storage: Record<string, string>;
  // The server's alerts and paper trading account, which live outside the browser.
  alerts?: Alert[];
  paper?: PaperAccount;
}

export interface PendingRestore {
  created: number;
  alerts?: Alert[];
  paper?: PaperAccount;
  undoable: boolean;
}

function keys(storage: Storage) {
  const out: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(PREFIX)) out.push(key);
  }
  return out;
}

export function createBackup(storage: Storage, alerts: Alert[] | undefined, now = Date.now(), paper?: PaperAccount | null): Backup {
  const data: Record<string, string> = {};
  for (const key of keys(storage)) data[key] = storage.getItem(key) ?? '';
  return { format: 'tickr-backup', version: 1, created: now, storage: data, ...(alerts ? { alerts } : {}), ...(paper ? { paper } : {}) };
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
  if (b.version !== 1) throw new Error('This backup comes from a newer version of tickr.');
  const storage: Record<string, string> = {};
  for (const [key, value] of Object.entries(b.storage)) {
    if (key.startsWith(PREFIX) && typeof value === 'string') storage[key] = value;
  }
  const alerts = Array.isArray(b.alerts) ? b.alerts : undefined;
  const paper = b.paper && typeof b.paper === 'object' ? b.paper : undefined;
  return { format: 'tickr-backup', version: 1, created: Number(b.created) || 0, storage, ...(alerts ? { alerts } : {}), ...(paper ? { paper } : {}) };
}

// Replaces what the browser holds with the backup, keeping the current state so the restore can be undone. The app
// reloads afterwards; the alerts go to the server once it has started again.
export function applyBackup(storage: Storage, backup: Backup, current: Backup | null) {
  if (current) storage.setItem(UNDO_KEY, JSON.stringify(current));
  else storage.removeItem(UNDO_KEY);
  for (const key of keys(storage)) storage.removeItem(key);
  for (const [key, value] of Object.entries(backup.storage)) storage.setItem(key, value);
  const pending: PendingRestore = { created: backup.created, alerts: backup.alerts, paper: backup.paper, undoable: current !== null };
  storage.setItem(PENDING_KEY, JSON.stringify(pending));
}

export function takePendingRestore(storage: Storage): PendingRestore | null {
  const raw = storage.getItem(PENDING_KEY);
  storage.removeItem(PENDING_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PendingRestore;
  } catch {
    return null;
  }
}

export function undoBackup(storage: Storage): Backup | null {
  const raw = storage.getItem(UNDO_KEY);
  if (!raw) return null;
  try {
    return parseBackup(raw);
  } catch {
    return null;
  }
}

export const backupFileName = (now = new Date()) => `tickr-backup-${now.toISOString().slice(0, 10)}.json`;
