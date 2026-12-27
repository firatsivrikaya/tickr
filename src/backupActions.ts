import { applyBackup, backupFileName, createBackup, parseBackup, undoBackup, type Backup } from './backup';
import type { AlertCenter } from './alertCenter';
import { download } from './export';
import type { PaperClient } from './paperClient';
import type { PendingRestore } from './pendingRestore';
import type { TradeBook } from './tradeBook';
import { toast, undoToast } from './ui/notify';

interface Parts {
  alerts: AlertCenter;
  paperClient: PaperClient;
  tradeBook: TradeBook;
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function backupActions({ alerts, paperClient, tradeBook }: Parts) {
  const everything = () =>
    createBackup(localStorage, alerts.serverAlerts, Date.now(), paperClient.account, alerts.watchlistAlerts, alerts.portfolioAlert, alerts.newsAlert);

  function restore(backup: Backup, undoable: boolean) {
    try {
      applyBackup(localStorage, backup, undoable ? everything() : null);
    } catch {
      toast('Couldn’t restore', 'The browser’s storage isn’t available or is full.');
      return;
    }
    location.reload();
  }

  function undo() {
    try {
      const previous = undoBackup(localStorage);
      if (previous) {
        restore(previous, false);
      }
    } catch {
      toast('Couldn’t undo', 'The browser’s storage isn’t available.');
    }
  }

  return {
    save() {
      try {
        download(backupFileName(), new Blob([JSON.stringify(everything())], { type: 'application/json' }));
      } catch {
        toast('Couldn’t back up', 'The browser’s storage isn’t available.');
      }
    },

    pick() {
      const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
      input.addEventListener('change', () => {
        void input.files?.[0]
          ?.text()
          .then((text) => restore(parseBackup(text), true))
          .catch((e: unknown) => toast('Couldn’t restore', reason(e)));
      });
      input.click();
    },

    // What a restored backup has for the server, once the page is back.
    finish(pending: PendingRestore) {
      if (pending.trades) {
        void tradeBook.restore(pending.trades, pending.portfolios);
      }
      const alertsMissed = pending.alerts !== undefined && !alerts.restore(pending.alerts);
      if (pending.listAlerts) {
        alerts.restoreLists(pending.listAlerts).catch((e: unknown) => toast('Couldn’t restore watchlist alerts', e instanceof Error ? e.message : ''));
      }
      if (pending.portfolioAlert !== undefined) {
        alerts.restorePortfolioAlert(pending.portfolioAlert).catch((e: unknown) => toast('Couldn’t restore the portfolio alert', e instanceof Error ? e.message : ''));
      }
      if (pending.newsAlert !== undefined) {
        alerts.restoreNewsAlert(pending.newsAlert).catch((e: unknown) => toast('Couldn’t restore the earnings and news alert', e instanceof Error ? e.message : ''));
      }
      const paperMissed = pending.paper !== undefined && !paperClient.available;
      if (alertsMissed || paperMissed) {
        const missed = [alertsMissed && 'alerts', paperMissed && 'paper trading'].filter(Boolean).join(' and ');
        toast(`Couldn’t restore your ${missed}`, 'tickr’s server couldn’t be reached. Restore the backup again once it’s back.');
      }
      if (pending.paper && paperClient.available) {
        void paperClient.restore(pending.paper).catch((e: unknown) => toast('Couldn’t restore paper trading', reason(e)));
      }
      const when = pending.created ? new Date(pending.created).toLocaleString() : 'the backup';
      const title = `Restored from ${when}`;
      if (!pending.undoable) {
        return toast(title, '');
      }
      undoToast(title, undo);
    },
  };
}
