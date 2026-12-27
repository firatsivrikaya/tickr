import { describe, expect, it } from 'vitest';
import { applyBackup, createBackup, parseBackup, undoBackup } from './backup';
import type { Backup } from './backup';
import { KEYS } from './keys';
import { takePendingRestore } from './pendingRestore';

function memoryStorage(entries: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  };
}

const alert = { id: 'a1', symbol: 'BINANCE:BTCUSDT', condition: 'cross', price: 1, repeat: false, active: true, created: 0 } as const;

describe('backups', () => {
  it('holds every tickr key and the server alerts, and nothing else', () => {
    const storage = memoryStorage({ 'tickr:settings:v2': '{"a":1}', 'tickr:drawings:v1:X': '[]', other: 'x' });
    const backup = createBackup(storage, [alert], 5);
    expect(backup).toEqual({
      format: 'tickr-backup',
      version: 1,
      created: 5,
      storage: { 'tickr:settings:v2': '{"a":1}', 'tickr:drawings:v1:X': '[]', [KEYS.portfolios]: '[]' },
      alerts: [alert],
    });
    expect(parseBackup(JSON.stringify(backup))).toEqual(backup);
  });

  it('holds what was built, this device’s view of it and its copies of the server’s, and not its bookkeeping or caches', () => {
    const storage = memoryStorage({
      [KEYS.layouts]: '[]',
      [KEYS.chart]: '{"panes":[]}',
      [KEYS.alertLog]: '[]',
      [KEYS.syncState]: '{}',
      [KEYS.watchlistPrices]: '{}',
      [KEYS.restorePending]: '{}',
    });
    const backup = createBackup(storage, undefined, 1);
    expect(backup.storage).toEqual({ [KEYS.layouts]: '[]', [KEYS.chart]: '{"panes":[]}', [KEYS.alertLog]: '[]', [KEYS.portfolios]: '[]' });
    const parsed = parseBackup(JSON.stringify({ ...backup, storage: { ...backup.storage, 'tickr-sync': '{}', 'tickr-watchlist-prices': '{}' } }));
    expect(parsed.storage).toEqual(backup.storage);
  });

  it('carries the portfolio alert, the lack of one, and not a rule it can’t read', () => {
    const rule = { lossOver: 500, moveOver: null, active: true, created: 3 };
    const storage = memoryStorage();
    const withRule = createBackup(storage, undefined, 1, null, undefined, rule);
    expect(withRule.portfolioAlert).toEqual(rule);
    expect(parseBackup(JSON.stringify(withRule)).portfolioAlert).toEqual(rule);
    const none = createBackup(storage, undefined, 1, null, undefined, null);
    expect(none.portfolioAlert).toBeNull();
    expect(parseBackup(JSON.stringify(none)).portfolioAlert).toBeNull();
    expect('portfolioAlert' in createBackup(storage, undefined, 1)).toBe(false);
    const news = { list: '', name: 'All', earnings: true, news: false, active: true, created: 1 };
    const withNews = createBackup(storage, undefined, 1, null, undefined, undefined, news);
    expect(parseBackup(JSON.stringify(withNews)).newsAlert).toEqual(news);
    expect('newsAlert' in parseBackup(JSON.stringify({ ...withNews, newsAlert: { list: 1 } }))).toBe(false);
    expect('portfolioAlert' in parseBackup(JSON.stringify({ ...withRule, portfolioAlert: { lossOver: -1 } }))).toBe(false);
    applyBackup(storage, none, null);
    expect(takePendingRestore(storage)).toEqual({ created: 1, portfolioAlert: null, portfolios: [], undoable: false });
  });

  it('rejects files that are not backups and drops keys outside tickr', () => {
    expect(() => parseBackup('nope')).toThrow('isn’t a tickr backup');
    expect(() => parseBackup('{"format":"other"}')).toThrow('isn’t a tickr backup');
    expect(() => parseBackup('{"format":"tickr-backup","version":2,"storage":{}}')).toThrow('newer version');
    const parsed = parseBackup('{"format":"tickr-backup","version":1,"created":1,"storage":{"tickr:a":"1","evil":"2","tickr:n":3}}');
    expect(parsed.storage).toEqual({ 'tickr:a': '1' });
  });

  it('leaves everything as it was when the backup does not fit', () => {
    const limited = new Map([
      ['tickr:mine', 'x'.repeat(40)],
      ['tickr:other', 'y'.repeat(40)],
      ['unrelated', 'z'],
    ]);
    const size = () => [...limited.values()].reduce((n, v) => n + v.length, 0);
    const storage = {
      get length() {
        return limited.size;
      },
      key: (i: number) => [...limited.keys()][i] ?? null,
      getItem: (k: string) => limited.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (size() + v.length - (limited.get(k)?.length ?? 0) > 400) {
          throw new DOMException('full', 'QuotaExceededError');
        }
        limited.set(k, v);
      },
      removeItem: (k: string) => void limited.delete(k),
    } as unknown as Storage;
    const before = Object.fromEntries(limited);
    const huge = { format: 'tickr-backup', version: 1, created: 1, storage: { 'tickr:a': 'a'.repeat(300), 'tickr:b': 'b'.repeat(300) } } as Backup;

    expect(() => applyBackup(storage, huge, createBackup(storage, undefined, 1))).toThrow();

    expect(Object.fromEntries(limited)).toEqual(before);
  });

  it('replaces the backed-up keys, leaves the rest, and can be undone once', () => {
    const storage = memoryStorage({ 'tickr:old': '1', 'tickr:shared': 'before', [KEYS.chart]: 'mine', other: 'keep', [KEYS.syncState]: '{}' });
    const current = createBackup(storage, undefined, 1);
    applyBackup(storage, { format: 'tickr-backup', version: 1, created: 9, storage: { 'tickr:shared': 'after' }, alerts: [alert] }, current);
    expect(storage.getItem('tickr:old')).toBeNull();
    expect(storage.getItem('tickr:shared')).toBe('after');
    expect(storage.getItem(KEYS.chart)).toBeNull();
    expect(storage.getItem('other')).toBe('keep');
    expect(storage.getItem(KEYS.syncState)).toBe('{}');
    expect(takePendingRestore(storage)).toEqual({ created: 9, alerts: [alert], undoable: true });
    expect(takePendingRestore(storage)).toBeNull();

    const previous = undoBackup(storage)!;
    applyBackup(storage, previous, null);
    expect(storage.getItem('tickr:old')).toBe('1');
    expect(storage.getItem('tickr:shared')).toBe('before');
    expect(storage.getItem(KEYS.chart)).toBe('mine');
    expect(undoBackup(storage)).toBeNull();
    expect(takePendingRestore(storage)).toEqual({ created: 1, portfolios: [], undoable: false });
  });

  const held = { id: 'a', symbol: 'NASDAQ:AAPL', side: 'buy', qty: 1, price: 100, time: 1000 } as const;
  const growth = [{ id: 'g', name: 'Growth' }];

  it('carries portfolios, so restoring and undoing both bring back which trade was in which', () => {
    const before = { [KEYS.trades]: JSON.stringify([{ ...held, portfolio: 'g' }]), [KEYS.portfolios]: JSON.stringify(growth) };
    const storage = memoryStorage(before);
    const backup = parseBackup(JSON.stringify(createBackup(storage, undefined)));
    storage.setItem(KEYS.trades, JSON.stringify([held]));
    storage.setItem(KEYS.portfolios, '[]');
    applyBackup(storage, backup, createBackup(storage, undefined));
    expect(storage.getItem(KEYS.portfolios)).toBe(before[KEYS.portfolios]);
    expect(takePendingRestore(storage)).toMatchObject({ trades: [{ ...held, portfolio: 'g' }], portfolios: growth });
    applyBackup(storage, undoBackup(storage)!, null);
    expect(takePendingRestore(storage)).toMatchObject({ trades: [held], portfolios: [] });
  });

  it('restores a backup from before portfolios without taking its trades out of theirs', () => {
    const storage = memoryStorage({ [KEYS.trades]: JSON.stringify([{ ...held, portfolio: 'g' }]), [KEYS.portfolios]: JSON.stringify(growth) });
    const old = parseBackup(JSON.stringify({ format: 'tickr-backup', version: 1, created: 1, storage: { [KEYS.trades]: JSON.stringify([{ ...held, qty: 3 }]) } }));
    applyBackup(storage, old, null);
    const pending = takePendingRestore(storage)!;
    expect(pending.trades).toEqual([{ ...held, qty: 3, portfolio: 'g' }]);
    expect(pending.portfolios).toBeUndefined();
    expect(JSON.parse(storage.getItem(KEYS.portfolios)!)).toEqual(growth);
  });
});
