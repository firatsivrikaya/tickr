import type { Alert } from './alerts';
import type { ListAlert } from '../shared/listAlerts';
import type { PaperAccount } from '../shared/paper';
import type { PortfolioAlert } from '../shared/portfolioAlert';
import type { Trade } from '../shared/trades';
import { KEYS } from './keys';

// What a restore leaves for the reloaded page to finish. Kept apart from the backup code, which only loads on demand.
export interface PendingRestore {
  created: number;
  alerts?: Alert[];
  listAlerts?: ListAlert[];
  portfolioAlert?: PortfolioAlert | null;
  paper?: PaperAccount;
  trades?: Trade[];
  undoable: boolean;
}

export function takePendingRestore(storage: Storage): PendingRestore | null {
  const raw = storage.getItem(KEYS.restorePending);
  storage.removeItem(KEYS.restorePending);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as PendingRestore;
  } catch {
    return null;
  }
}
