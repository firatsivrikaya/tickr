import type { Alert } from './alerts';
import type { ListAlert } from '../shared/listAlerts';
import type { PaperAccount } from '../shared/paper';
import type { Trade } from '../shared/trades';

// What a restore leaves for the reloaded page to finish. Kept apart from the backup code, which only loads on demand.
export const PENDING_KEY = 'tickr-restore-pending';

export interface PendingRestore {
  created: number;
  alerts?: Alert[];
  listAlerts?: ListAlert[];
  paper?: PaperAccount;
  trades?: Trade[];
  undoable: boolean;
}

export function takePendingRestore(storage: Storage): PendingRestore | null {
  const raw = storage.getItem(PENDING_KEY);
  storage.removeItem(PENDING_KEY);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as PendingRestore;
  } catch {
    return null;
  }
}
