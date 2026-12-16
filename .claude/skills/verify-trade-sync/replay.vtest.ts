import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRADES_KEY, type Trade } from '@repo/shared/trades.ts';
import { trade, World } from './world';

let world: World;

vi.mock('@repo/src/data/serverStream.ts', () => ({
  serverStream: {
    wantTrades: () => {},
    on: (_: string, handler: (data: { version: number; store: string }) => void) => world.listen(handler),
  },
}));

beforeEach(() => {
  world = new World();
});

afterEach(async () => {
  await world.end();
});

const add = (id: string) => (trades: Trade[]) => [...trades, trade(id)];
const edit = (id: string) => (trades: Trade[]) => trades.map((t) => (t.id === id ? { ...t, qty: t.qty + 1 } : t));
const remove = (id: string) => (trades: Trade[]) => trades.filter((t) => t.id !== id);

async function start(...tabs: string[]) {
  for (const tab of tabs) {
    await world.open(tab);
    await world.round(tab);
  }
}

async function saved(tab: string, change: (trades: Trade[]) => Trade[]) {
  await world.save(tab, change);
  await world.round(tab);
}

async function caughtUp(tab: string) {
  await world.tabShown(tab);
  await world.round(tab);
}

async function restoreOffline(tab: string, backup: ReturnType<World['backup']>, device = tab) {
  await world.ownerRestores(tab, backup);
  if (device !== tab) {
    throw new Error('ownerRestores keeps the tab’s device');
  }
  await world.fails(tab);
  await world.finishStart(tab);
  await world.fails(tab);
}

// Each test here is one row of checks.json that expects `breaks`, told step by step through the real code. It asserts
// the harm, so when the bug is fixed the test fails and the row and this story go together.
describe('findings', () => {
  it('restore-eats-late-save: a trade saved before finishRestore runs is wiped by restore()', async () => {
    await start('d1');
    await saved('d1', add('a'));
    const backup = world.backup('d1');
    await world.ownerRestores('d1', backup);
    await world.round('d1');
    await world.save('d1', add('late'));
    expect(world.shown('d1')).toEqual(['a', 'late']);
    await world.finishStart('d1');
    expect(world.shown('d1')).toEqual(['a']);
    await world.round('d1');
    expect(world.held()).toEqual(['a']);
    expect(world.stored('d1')).toEqual(['a']);
  });

  it('restore-eats-other-device: a restore waiting offline deletes what another device saved meanwhile', async () => {
    await start('phone', 'laptop');
    await saved('phone', add('a'));
    await caughtUp('laptop');
    await restoreOffline('laptop', world.backup('laptop'));
    await saved('phone', add('b'));
    expect(world.held()).toEqual(['a', 'b']);
    await caughtUp('laptop');
    expect(world.held()).toEqual(['a']);
    await caughtUp('phone');
    expect(world.shown('phone')).toEqual(['a']);
    expect(world.stored('phone')).toEqual(['a']);
  });

  it('restore-undoes-late-delete: a restore waiting offline brings back what another device deleted', async () => {
    await start('phone', 'laptop');
    await saved('phone', add('a'));
    await caughtUp('laptop');
    await restoreOffline('laptop', world.backup('laptop'));
    await saved('phone', remove('a'));
    expect(world.held()).toEqual([]);
    await caughtUp('laptop');
    expect(world.held()).toEqual(['a']);
  });

  it('unwritten-read-outlives-restore: a tab that read the server’s unwritten memory refills a new store after the restore', async () => {
    await start('phone', 'laptop');
    await world.save('phone', add('a'));
    const backup = world.backup('phone');
    await world.save('phone', add('b'));
    await world.serverAnswers('phone');
    await world.tabGets('phone');
    world.serverReceives('phone');
    await caughtUp('laptop');
    expect(world.shown('laptop')).toEqual(['a', 'b']);
    await world.ownerRestores('phone', backup);
    await world.serverStops();
    await world.fails('phone');
    await world.finishStart('phone');
    world.serverStarts();
    await world.round('phone');
    expect(world.held()).toEqual(['a']);
    await caughtUp('laptop');
    expect(world.held()).toEqual(['a', 'b']);
  });

  it('unsent-elsewhere-outlives-restore: a trade unacknowledged on another device reaches a new store after the restore', async () => {
    await start('phone', 'laptop');
    await world.save('phone', add('a'));
    const backup = world.backup('phone');
    await world.save('phone', add('b'));
    await world.serverAnswers('phone');
    await world.tabGets('phone');
    world.serverReceives('phone');
    expect(world.held()).toEqual(['a', 'b']);
    await world.ownerRestores('laptop', backup);
    await world.serverStops();
    await world.fails('phone');
    await world.fails('laptop');
    await world.finishStart('laptop');
    world.serverStarts();
    await world.round('laptop');
    await caughtUp('phone');
    expect(world.held()).toEqual(['a', 'b']);
  });

  it('restore-replaces-late-save-of-tab: a tab beside the restoring one saves, and the replace removes it from every copy', async () => {
    await world.open('t1', 'phone');
    await world.round('t1');
    await world.open('t2', 'phone');
    await world.round('t2');
    await world.restore('t1', []);
    await world.serverAnswers('t1');
    await world.tabGets('t1');
    await saved('t2', add('y'));
    expect(world.held()).toEqual(['y']);
    await world.serverAnswers('t1');
    await world.tabGets('t1');
    expect(world.held()).toEqual([]);
    await caughtUp('t2');
    expect(world.shown('t2')).toEqual([]);
    expect(world.stored('phone')).toEqual([]);
  });

  it('resent-set-undoes-delete, fixed: a retried POST that carries a replace leaves a delete made since', async () => {
    await start('phone', 'laptop');
    await saved('phone', add('a'));
    await caughtUp('laptop');
    await world.restore('laptop', [trade('a')]);
    await world.serverAnswers('laptop');
    await world.save('laptop', add('x'));
    await world.tabGets('laptop');
    await world.serverAnswers('laptop');
    await world.fails('laptop');
    expect(world.held()).toEqual(['a', 'x']);
    await caughtUp('phone');
    await saved('phone', remove('x'));
    expect(world.held()).toEqual(['a']);
    await caughtUp('laptop');
    expect(world.held()).toEqual(['a']);
    await caughtUp('phone');
    expect(world.shown('phone')).toEqual(['a']);
  });

  it('stale-tab-replays-older-restore: only the last id is remembered, so a tab still holding an older restore applies it', async () => {
    await world.open('t1', 'phone');
    await world.round('t1');
    await world.restore('t1', [trade('first')]);
    await world.fails('t1');
    await world.open('t2', 'phone');
    await world.fails('t2');
    await caughtUp('t1');
    await world.restore('t1', [trade('second')]);
    await world.round('t1');
    expect(world.held()).toEqual(['second']);
    await caughtUp('t2');
    expect(world.held()).toEqual(['first']);
  });

  it('edit-outlives-restore: a stale tab puts a replaced trade back in storage, and an edit sent with the replace keeps it', async () => {
    world.seed('phone', TRADES_KEY, []);
    await world.open('t1', 'phone');
    await world.round('t1');
    await world.open('t2', 'phone');
    await world.round('t2');
    const backup = world.backup('t1');
    await saved('t1', add('old'));
    await world.tabShown('t2');
    await world.ownerRestores('t1', backup);
    await world.round('t1');
    await world.finishStart('t1');
    await world.round('t2');
    expect(world.stored('phone')).toEqual(['old']);
    await world.open('t1', 'phone');
    expect(world.shown('t1')).toEqual(['old']);
    await world.save('t1', edit('old'));
    await world.round('t1');
    expect(world.held()).toEqual(['old']);
    expect(world.heldQty('old')).toBe(2);
  });

  it('waiting-delete-beats-restore: an unsent delete from before the restore lands after it and removes the restored trade', async () => {
    await start('phone', 'laptop');
    await saved('phone', add('a'));
    await caughtUp('laptop');
    await world.save('phone', remove('a'));
    await world.fails('phone');
    await world.restore('laptop', [trade('a')]);
    await world.round('laptop');
    expect(world.held()).toEqual(['a']);
    await caughtUp('phone');
    expect(world.held()).toEqual([]);
    await caughtUp('laptop');
    expect(world.shown('laptop')).toEqual([]);
  });

  it('stream-event-after-rollback: a reply ahead of the file reuses a version, and a stale GET then lands unnoticed', async () => {
    await start('d1', 'd2');
    await world.save('d1', add('a'));
    await world.serverAnswers('d1');
    await world.tabGets('d1');
    world.serverReceives('d1');
    await world.save('d2', add('b'));
    world.serverReceives('d2');
    await world.tabGets('d2');
    world.serverReceives('d2');
    await world.fileWritten('d1');
    await world.tabGets('d1');
    expect(world.shown('d1')).toEqual(['a', 'b']);
    const ahead = world.version();
    await world.serverStops();
    await world.fails('d2');
    world.serverStarts();
    expect(world.version()).toBe(ahead - 1);
    await world.tabShown('d1');
    world.serverReceives('d1');
    await caughtUp('d2');
    expect(world.version()).toBe(ahead);
    world.streamConnects('d1');
    await world.streamEvent('d1');
    expect(world.requesting('d1')).toBe(true);
    await world.tabGets('d1');
    expect(world.requesting('d1')).toBe(false);
    expect(world.shown('d1')).toEqual(['a']);
    expect(world.held()).toEqual(['a', 'b']);
  });

  it('first-bad-reply-ends-sync: a proxy page as the very first reply stops this page until it reloads', async () => {
    await world.open('d1');
    await world.badReply('d1');
    await world.save('d1', add('a'));
    expect(world.requesting('d1')).toBe(false);
    expect(world.held()).toEqual([]);
  });

  it('refill-undoes-delete: a wiped store forgets `removed`, so a device that missed a delete sends the trade again', async () => {
    await start('d1', 'd2');
    await saved('d1', add('a'));
    await caughtUp('d2');
    await saved('d1', remove('a'));
    expect(world.held()).toEqual([]);
    await world.serverStops();
    world.serverLosesData();
    world.serverStarts();
    await caughtUp('d2');
    expect(world.held()).toEqual(['a']);
    await caughtUp('d1');
    expect(world.shown('d1')).toEqual(['a']);
  });

  it('legacy-version-passed: a device from before store ids doesn’t refill a new store that passed its version', async () => {
    await start('d2');
    await saved('d2', add('b'));
    world.seed('d1', TRADES_KEY, [trade('a')]);
    world.seed('d1', 'tickr-trades-version', 1);
    await start('d1');
    expect(world.shown('d1')).toEqual(['b']);
    expect(world.stored('d1')).toEqual(['b']);
    expect(world.held()).toEqual(['b']);
  });
});

// Each test here guards behaviour a Mutant in TradeSync.tla removes, or a finding that has been fixed, so the same break
// in the code fails here too.
describe('promises kept', () => {
  it('outbox-no-reread: two tabs’ unsent trades both survive', async () => {
    await world.open('t1', 'phone');
    await world.round('t1');
    await world.open('t2', 'phone');
    await world.round('t2');
    await world.save('t1', add('x'));
    await world.fails('t1');
    await world.save('t2', add('y'));
    await world.fails('t2');
    await world.open('t1', 'phone');
    await world.round('t1');
    expect(world.held()).toEqual(['x', 'y']);
    expect(world.shown('t1')).toEqual(['x', 'y']);
  });

  it('ack-before-disk: no reply until the file holds the change, and a crash before that loses nothing', async () => {
    await start('d1');
    await world.save('d1', add('a'));
    await world.serverAnswers('d1');
    await world.tabGets('d1');
    world.serverReceives('d1');
    await new Promise((r) => setTimeout(r, 5));
    expect(world.answered('d1')).toBe(false);
    await world.serverStops();
    await world.fails('d1');
    world.serverStarts();
    expect(world.held()).toEqual([]);
    await caughtUp('d1');
    expect(world.held()).toEqual(['a']);
    expect(world.shown('d1')).toEqual(['a']);
  });

  it('crash-undoes-delete: a removal not yet on disk is sent again', async () => {
    await start('d1');
    await saved('d1', add('a'));
    await world.save('d1', remove('a'));
    await world.serverAnswers('d1');
    await world.tabGets('d1');
    world.serverReceives('d1');
    await world.serverStops();
    await world.fails('d1');
    world.serverStarts();
    expect(world.held()).toEqual(['a']);
    await caughtUp('d1');
    expect(world.held()).toEqual([]);
  });

  it('a failed disk write answers 500 and the change stays unsent', async () => {
    await start('d1');
    await world.save('d1', add('a'));
    await world.serverAnswers('d1');
    await world.tabGets('d1');
    world.serverReceives('d1');
    await world.fileWriteFails('d1');
    await world.tabGets('d1');
    expect(world.shown('d1')).toEqual(['a']);
    await caughtUp('d1');
    await world.serverStops();
    world.serverStarts();
    expect(world.held()).toEqual(['a']);
  });

  it('send-no-store-compare: a POST that lands on a new store still offers what only this device holds', async () => {
    await start('d1');
    await saved('d1', add('a'));
    await world.save('d1', add('b'));
    await world.serverAnswers('d1');
    await world.serverStops();
    world.serverLosesData();
    world.serverStarts();
    await world.tabGets('d1');
    await world.round('d1');
    await caughtUp('d1');
    expect(world.held()).toEqual(['a', 'b']);
  });

  it('no-tombstone: a retry after another device’s delete doesn’t bring the trade back', async () => {
    await start('d1', 'd2');
    await world.save('d1', add('a'));
    await world.serverAnswers('d1');
    await world.tabGets('d1');
    await world.serverAnswers('d1');
    await world.fails('d1');
    await caughtUp('d2');
    await saved('d2', remove('a'));
    await caughtUp('d1');
    expect(world.held()).toEqual([]);
    expect(world.shown('d1')).toEqual([]);
  });

  it('no-tombstone: an edit after another device’s delete doesn’t bring the trade back', async () => {
    await start('d1', 'd2');
    await saved('d1', add('a'));
    await caughtUp('d2');
    await saved('d1', remove('a'));
    await saved('d2', edit('a'));
    expect(world.held()).toEqual([]);
    expect(world.shown('d2')).toEqual([]);
  });

  it('no-tombstone: an edit landing after a restore’s removal doesn’t bring the trade back', async () => {
    await start('d1', 'd2');
    await saved('d1', add('a'));
    await caughtUp('d2');
    await world.save('d1', edit('a'));
    await world.serverAnswers('d1');
    await world.tabGets('d1');
    await world.restore('d2', []);
    await world.round('d2');
    expect(world.held()).toEqual([]);
    await world.serverAnswers('d1');
    await world.tabGets('d1');
    expect(world.held()).toEqual([]);
  });

  it('no-tombstone: a delete that reaches a new store first keeps a device that missed it from refilling', async () => {
    await start('d1', 'd2');
    await saved('d1', add('a'));
    await caughtUp('d2');
    await world.serverStops();
    await world.save('d1', remove('a'));
    await world.fails('d1');
    world.serverLosesData();
    world.serverStarts();
    await caughtUp('d1');
    await caughtUp('d2');
    expect(world.held()).toEqual([]);
    expect(world.shown('d2')).toEqual([]);
  });

  it('post-in-flight-eats-restore (fixed): a POST out when restore() runs can’t spend the restore', async () => {
    await start('d1');
    await world.save('d1', add('a'));
    const backup = world.backup('d1');
    await world.save('d1', remove('a'));
    await world.ownerRestores('d1', backup);
    await world.serverAnswers('d1');
    await world.serverStops();
    await world.tabGets('d1');
    world.serverStarts();
    await world.serverAnswers('d1');
    await world.tabGets('d1');
    await world.tabShown('d1');
    await world.serverAnswers('d1');
    await world.tabGets('d1');
    await world.finishStart('d1');
    await world.round('d1');
    await caughtUp('d1');
    expect(world.held()).toEqual(['a']);
    expect(world.shown('d1')).toEqual(['a']);
    expect(world.stored('d1')).toEqual(['a']);
  });

  it('resent-replace-eats-save (fixed), replace-no-id: on one device, a trade sent with a replace outlives a lost reply', async () => {
    await start('d1');
    await saved('d1', add('old'));
    await world.restore('d1', []);
    await world.serverAnswers('d1');
    await world.save('d1', add('new'));
    await world.tabGets('d1');
    await world.serverAnswers('d1');
    await world.fails('d1');
    expect(world.held()).toEqual(['new']);
    await world.tabShown('d1');
    await world.round('d1');
    expect(world.held()).toEqual(['new']);
    await caughtUp('d1');
    expect(world.shown('d1')).toEqual(['new']);
    expect(world.stored('d1')).toEqual(['new']);
  });

  it('resent-replace-eats-save (fixed), replace-no-id: a retried replace leaves what another device saved since', async () => {
    await start('phone', 'laptop');
    await saved('phone', add('a'));
    await caughtUp('laptop');
    await world.restore('laptop', [trade('a')]);
    await world.serverAnswers('laptop');
    await world.tabGets('laptop');
    await world.serverAnswers('laptop');
    await world.fails('laptop');
    await saved('phone', add('b'));
    expect(world.held()).toEqual(['a', 'b']);
    await caughtUp('laptop');
    expect(world.held()).toEqual(['a', 'b']);
    await caughtUp('phone');
    expect(world.shown('phone')).toEqual(['a', 'b']);
    expect(world.stored('phone')).toEqual(['a', 'b']);
  });

  it('resent-replace-undoes-delete (fixed), replace-no-id: a retried replace leaves what was deleted since', async () => {
    await start('phone', 'laptop');
    await saved('phone', add('a'));
    await caughtUp('laptop');
    await world.restore('laptop', [trade('a')]);
    await world.serverAnswers('laptop');
    await world.tabGets('laptop');
    await world.serverAnswers('laptop');
    await world.fails('laptop');
    await caughtUp('phone');
    await saved('phone', remove('a'));
    expect(world.held()).toEqual([]);
    await caughtUp('laptop');
    expect(world.held()).toEqual([]);
  });

  it('replace-no-id: the restored id outlives a server restart', async () => {
    await start('d1');
    await saved('d1', add('old'));
    await world.restore('d1', []);
    await world.serverAnswers('d1');
    await world.save('d1', add('new'));
    await world.tabGets('d1');
    await world.serverAnswers('d1');
    await world.serverStops();
    await world.fails('d1');
    world.serverStarts();
    await caughtUp('d1');
    expect(world.held()).toEqual(['new']);
  });

  it('set-keeps-removed: a trade saved after a restore and already on the store survives the replace', async () => {
    await world.open('t1', 'phone');
    await world.round('t1');
    await world.open('t2', 'phone');
    await world.round('t2');
    await saved('t1', add('old'));
    await caughtUp('t2');
    await world.restore('t1', []);
    await world.fails('t1');
    await world.save('t1', add('x'));
    await world.fails('t1');
    await saved('t2', add('y'));
    expect(world.held()).toEqual(['old', 'x', 'y']);
    await caughtUp('t1');
    expect(world.held()).toEqual(['x']);
  });

  it('restore-needs-outbox: an empty backup still replaces what the server holds', async () => {
    await start('d1');
    await saved('d1', add('old'));
    await world.restore('d1', []);
    await world.round('d1');
    expect(world.held()).toEqual([]);
  });

  it('restore-stays-armed (fixed), replace-not-cleared: a landed restore leaves nothing armed', async () => {
    world.seed('phone', TRADES_KEY, []);
    await start('phone', 'laptop');
    const backup = world.backup('phone');
    await world.ownerRestores('phone', backup);
    await world.round('phone');
    await world.finishStart('phone');
    await world.round('phone');
    await saved('laptop', add('b'));
    await caughtUp('phone');
    expect(world.held()).toEqual(['b']);
    expect(world.shown('phone')).toEqual(['b']);
    await caughtUp('laptop');
    expect(world.stored('laptop')).toEqual(['b']);
  });

  it('stale-tab-disarms-restore (fixed): another tab’s older GET can’t spend the restore', async () => {
    await world.open('t1', 'phone');
    await world.round('t1');
    await world.open('t2', 'phone');
    await world.round('t2');
    await saved('t1', add('x'));
    await caughtUp('t2');
    await world.restore('t1', [trade('y')]);
    await caughtUp('t2');
    await world.round('t1');
    expect(world.held()).toEqual(['y']);
    await caughtUp('t2');
    expect(world.shown('t2')).toEqual(['y']);
  });

  it('save-keeps-displaced (fixed): a save in a stale tab doesn’t shield what the restore replaced', async () => {
    await world.open('t1', 'phone');
    await world.round('t1');
    await world.open('t2', 'phone');
    await world.round('t2');
    await saved('t1', add('kept'));
    const backup = world.backup('t1');
    await saved('t1', add('old'));
    await caughtUp('t2');
    await restoreOffline('t1', backup);
    await world.save('t2', add('y'));
    await world.fails('t2');
    await caughtUp('t1');
    await caughtUp('t2');
    expect(world.held()).toEqual(['kept', 'y']);
  });

  it('replace-keeps-removed: a restored backup brings a deleted trade back, and it can be edited', async () => {
    await start('d1');
    await saved('d1', add('a'));
    const backup = world.backup('d1');
    await saved('d1', remove('a'));
    await world.ownerRestores('d1', backup);
    await world.round('d1');
    await world.finishStart('d1');
    await world.round('d1');
    expect(world.held()).toEqual(['a']);
    expect(world.shown('d1')).toEqual(['a']);
    await saved('d1', edit('a'));
    expect(world.heldQty('a')).toBe(2);
  });

  it('restore-keeps-outbox: an unsent trade outside the backup doesn’t outlive the restore', async () => {
    await start('d1');
    await saved('d1', add('old'));
    await world.save('d1', add('unsent'));
    await world.fails('d1');
    await world.open('d1');
    await world.fails('d1');
    await world.restore('d1', [trade('kept')]);
    await world.round('d1');
    expect(world.held()).toEqual(['kept']);
  });

  it('replace-ignored: a restore replaces what the server held', async () => {
    await start('d1');
    await saved('d1', add('old'));
    await world.restore('d1', [trade('kept')]);
    await world.round('d1');
    expect(world.held()).toEqual(['kept']);
    expect(world.shown('d1')).toEqual(['kept']);
  });

  it('replace-cleared-any, take-while-restoring: the reply to one restore leaves a newer restore waiting', async () => {
    await start('d1');
    await saved('d1', add('old'));
    await world.restore('d1', [trade('first')]);
    await world.serverAnswers('d1');
    await world.tabGets('d1');
    await world.restore('d1', [trade('second')]);
    await world.serverAnswers('d1');
    await world.tabGets('d1');
    expect(world.held()).toEqual(['first']);
    expect(world.shown('d1')).toEqual(['second']);
    await world.round('d1');
    expect(world.held()).toEqual(['second']);
    expect(world.shown('d1')).toEqual(['second']);
  });

  it('fill-while-restoring: a page reloaded during a restore doesn’t offer the new store what it replaces', async () => {
    await world.open('t1', 'phone');
    await world.round('t1');
    await world.open('t2', 'phone');
    await world.round('t2');
    await saved('t1', add('old'));
    await caughtUp('t2');
    await world.serverStops();
    await world.restore('t1', [trade('kept')]);
    await world.fails('t1');
    await world.save('t2', add('y'));
    await world.fails('t2');
    expect(world.stored('phone')).toEqual(['old', 'y']);
    world.serverLosesData();
    world.serverStarts();
    await world.open('t1', 'phone');
    await world.round('t1');
    expect(world.held()).toEqual(['kept', 'y']);
  });

  it('404-latches: a 404 after a server has answered only delays the next round', async () => {
    await start('d1');
    await world.tabShown('d1');
    await world.badReply('d1', 404);
    await world.save('d1', add('a'));
    expect(world.requesting('d1')).toBe(true);
    await world.round('d1');
    expect(world.held()).toEqual(['a']);
  });

  it('send-clears-all: an edit made while the POST is out stays unsent', async () => {
    await start('d1');
    await world.save('d1', add('a'));
    await world.serverAnswers('d1');
    await world.tabGets('d1');
    world.serverReceives('d1');
    await world.fileWritten('d1');
    await world.save('d1', edit('a'));
    await world.tabGets('d1');
    await world.round('d1');
    expect(world.shown('d1')).toEqual(['a']);
    expect(world.heldQty('a')).toBe(2);
  });

  it('fill-always: a device on the same store doesn’t send back what another deleted', async () => {
    await start('d1', 'd2');
    await saved('d1', add('a'));
    await caughtUp('d2');
    await saved('d1', remove('a'));
    await caughtUp('d2');
    expect(world.held()).toEqual([]);
    expect(world.shown('d2')).toEqual([]);
  });

  it('stream-no-store: the same version on a new store starts a round', async () => {
    await start('d1', 'd2');
    await saved('d1', add('a'));
    await world.serverStops();
    await world.save('d2', add('b'));
    await world.fails('d2');
    world.serverLosesData();
    world.serverStarts();
    await caughtUp('d2');
    world.streamConnects('d1');
    await world.streamEvent('d1');
    expect(world.requesting('d1')).toBe(true);
    await world.round('d1');
    expect(world.shown('d1')).toEqual(world.held());
  });

  it('bad-reply-latches: a proxy page after a server has answered only delays the next round', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await start('d1');
    await world.tabShown('d1');
    await world.badReply('d1');
    expect(timers.mock.calls.some(([, ms]) => ms === 15_000)).toBe(true);
    timers.mockRestore();
    await world.save('d1', add('a'));
    expect(world.requesting('d1')).toBe(true);
    await world.round('d1');
    expect(world.held()).toEqual(['a']);
  });

  it('no-retry: a failed round arms the retry timer', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await world.open('d1');
    await world.fails('d1');
    expect(timers.mock.calls.some(([, ms]) => ms === 15_000)).toBe(true);
    timers.mockRestore();
  });
});

describe('portfolios', () => {
  const growth = { id: 'g', name: 'Growth' };
  const into = (id: string) => (trades: Trade[]) => trades.map((t) => (t.id === id ? { ...t, portfolio: 'g' } : t));
  const out = (id: string) => (trades: Trade[]) => trades.map((t) => (t.id === id ? { ...t, portfolio: '' } : t));

  it('refill-race-takes-older-portfolio: two devices refill a new store at once, and the one that missed a move lands last', async () => {
    await start('d1');
    await world.savePortfolios('d1', [growth]);
    await world.round('d1');
    await saved('d1', (trades) => [...trades, { ...trade('a'), portfolio: 'g' }]);
    await start('d2');
    await world.save('d1', out('a'));
    await world.serverStops();
    world.serverLosesData();
    world.serverStarts();
    await world.fails('d1');
    await world.tabShown('d1');
    await world.tabShown('d2');
    for (const device of ['d1', 'd2']) {
      await world.serverAnswers(device);
      await world.tabGets(device);
    }
    await world.round('d1');
    await world.round('d2');
    expect(world.held()).toEqual(['a']);
    expect(world.heldPortfolio('a')).toBe('g');
  });
  const unaware = (id: string) => (trades: Trade[]) =>
    trades.map((t) => (t.id === id ? { id, symbol: t.symbol, side: t.side, qty: t.qty + 1, price: t.price, time: t.time } : t));

  it('merge-resets: a save that says nothing of portfolios leaves the trade in its own', async () => {
    await start('d1', 'd2');
    await world.savePortfolios('d1', [growth]);
    await world.round('d1');
    await saved('d1', add('a'));
    await saved('d1', into('a'));
    await caughtUp('d2');
    await saved('d2', unaware('a'));
    expect(world.heldPortfolio('a')).toBe('g');
    expect(world.heldQty('a')).toBe(2);
  });

  it('delete-takes-trades: deleting a portfolio while another device adds to it keeps both trades', async () => {
    await start('d1', 'd2');
    await world.savePortfolios('d1', [growth]);
    await world.round('d1');
    await saved('d1', (trades) => [...trades, { ...trade('a'), portfolio: 'g' }]);
    await caughtUp('d2');
    await world.save('d2', (trades) => [...trades, { ...trade('b'), portfolio: 'g' }]);
    await world.savePortfolios('d1', []);
    await world.round('d1');
    await world.round('d2');
    await caughtUp('d1');
    expect(world.held()).toEqual(['a', 'b']);
    expect(world.shown('d1')).toEqual(['a', 'b']);
    expect(world.portfolios()).toEqual([]);
  });

  it('refill-skips-portfolio: a new store that got the trade back without its portfolio is told of it', async () => {
    await start('d1');
    await world.savePortfolios('d1', [growth]);
    await world.round('d1');
    await saved('d1', (trades) => [...trades, { ...trade('a'), portfolio: 'g' }]);
    await world.serverStops();
    world.serverLosesData();
    world.serverStarts();
    await world.open('program');
    await world.round('program');
    await saved('program', add('a'));
    expect(world.heldPortfolio('a')).toBeUndefined();
    await caughtUp('d1');
    expect(world.heldPortfolio('a')).toBe('g');
    expect(world.portfolios()).toEqual(['g']);
  });

  it('outbox-drops-move: an edit in a tab that missed a move keeps the move', async () => {
    await world.open('t1', 'd1');
    await world.round('t1');
    await saved('t1', add('a'));
    await world.open('t2', 'd1');
    await world.round('t2');
    await world.save('t1', into('a'));
    await world.fails('t1');
    await saved('t2', edit('a'));
    expect(world.heldPortfolio('a')).toBe('g');
  });

  it('old-restore-resets: a backup from before portfolios leaves them as they are', async () => {
    await start('d1');
    await world.savePortfolios('d1', [growth]);
    await world.round('d1');
    await saved('d1', (trades) => [...trades, { ...trade('a'), portfolio: 'g' }]);
    await world.restore('d1', [trade('a', 5)]);
    await world.round('d1');
    expect(world.heldPortfolio('a')).toBe('g');
    expect(world.portfolios()).toEqual(['g']);
  });
});
