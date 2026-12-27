import type { Alert } from './alerts';
import type { ListAlert } from '../shared/listAlerts';
import type { PaperAccount } from '../shared/paper';
import type { NewsAlert } from '../shared/newsAlert';
import type { PortfolioAlert } from '../shared/portfolioAlert';
import type { Portfolio, Trade } from '../shared/trades';
import { KEYS } from './keys';

export interface PendingRestore {
  created: number;
  alerts?: Alert[];
  listAlerts?: ListAlert[];
  portfolioAlert?: PortfolioAlert | null;
  newsAlert?: NewsAlert | null;
  paper?: PaperAccount;
  trades?: Trade[];
  portfolios?: Portfolio[];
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
