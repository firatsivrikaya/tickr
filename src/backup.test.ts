import { describe, expect, it } from 'vitest';
import { applyBackup, createBackup, parseBackup, undoBackup } from './backup';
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
      storage: { 'tickr:settings:v2': '{"a":1}', 'tickr:drawings:v1:X': '[]' },
      alerts: [alert],
    });
    expect(parseBackup(JSON.stringify(backup))).toEqual(backup);
  });

  it('rejects files that are not backups and drops keys outside tickr', () => {
    expect(() => parseBackup('nope')).toThrow('isn’t a tickr backup');
    expect(() => parseBackup('{"format":"other"}')).toThrow('isn’t a tickr backup');
    expect(() => parseBackup('{"format":"tickr-backup","version":2,"storage":{}}')).toThrow('newer version');
    const parsed = parseBackup('{"format":"tickr-backup","version":1,"created":1,"storage":{"tickr:a":"1","evil":"2","tickr:n":3}}');
    expect(parsed.storage).toEqual({ 'tickr:a': '1' });
  });

  it('replaces the tickr keys, leaves the rest, and can be undone once', () => {
    const storage = memoryStorage({ 'tickr:old': '1', 'tickr:shared': 'before', other: 'keep' });
    const current = createBackup(storage, undefined, 1);
    applyBackup(storage, { format: 'tickr-backup', version: 1, created: 9, storage: { 'tickr:shared': 'after' }, alerts: [alert] }, current);
    expect(storage.getItem('tickr:old')).toBeNull();
    expect(storage.getItem('tickr:shared')).toBe('after');
    expect(storage.getItem('other')).toBe('keep');
    expect(takePendingRestore(storage)).toEqual({ created: 9, alerts: [alert], undoable: true });
    expect(takePendingRestore(storage)).toBeNull();

    const previous = undoBackup(storage)!;
    applyBackup(storage, previous, null);
    expect(storage.getItem('tickr:old')).toBe('1');
    expect(storage.getItem('tickr:shared')).toBe('before');
    expect(undoBackup(storage)).toBeNull();
    expect(takePendingRestore(storage)).toEqual({ created: 1, undoable: false });
  });
});
