import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseTradeChange, TRADES_KEY, type Trade } from '../shared/trades.ts';
import { flushAll } from './jsonFile.ts';
import { SettingsStore } from './settings.ts';
import { TradeStore } from './trades.ts';

const trade = (id: string): Trade => ({ id, symbol: 'NASDAQ:AAPL', side: 'buy', qty: 1, price: 100, time: 1000 });

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tickr-trades-'));
});

afterEach(async () => {
  await flushAll();
  rmSync(dir, { recursive: true, force: true });
});

function settingsWith(text: string) {
  const settings = new SettingsStore(dir);
  settings.change({ base: 0, set: { [TRADES_KEY]: text, 'tickr:other': 'kept' }, remove: [] });
  return settings;
}

describe('trade store', () => {
  it('moves trades out of the settings once, leaving the other settings alone', async () => {
    const settings = settingsWith(JSON.stringify([trade('a'), { id: 'broken' }]));
    const store = new TradeStore(dir, settings);
    expect(store.current.trades.map((t) => t.id)).toEqual(['a']);
    expect(settings.current.entries).toEqual({ 'tickr:other': 'kept' });
    await flushAll();
    expect(new TradeStore(dir, settings).current.trades.map((t) => t.id)).toEqual(['a']);
  });

  it('keeps notes and tags a change doesn’t mention, clears them when asked, and drops unreadable ones', () => {
    const store = new TradeStore(dir, new SettingsStore(dir));
    const change = (t: object) => void store.change(parseTradeChange({ set: [t], remove: [] })!);
    change({ ...trade('a'), note: 'Gap up', tags: ['Breakout'] });
    change({ ...trade('a'), qty: 5 });
    expect(store.current.trades).toEqual([{ ...trade('a'), qty: 5, note: 'Gap up', tags: ['Breakout'] }]);
    change({ ...trade('a'), note: '', tags: [] });
    expect(store.current.trades).toEqual([{ ...trade('a'), note: '', tags: [] }]);
    change({ ...trade('b'), note: 7, tags: ['x'.repeat(31)], portfolio: null });
    expect(store.current.trades[1]).toEqual(trade('b'));
  });

  it('starts empty from settings that can’t be read, rather than failing to start', () => {
    expect(new TradeStore(dir, settingsWith('{not json')).current.trades).toEqual([]);
  });

  it('merges changes by trade and keeps them across a restart', async () => {
    const settings = new SettingsStore(dir);
    const store = new TradeStore(dir, settings);
    store.change({ set: [trade('a'), trade('b')], remove: [] });
    store.change({ set: [{ ...trade('a'), qty: 5 }], remove: ['b'] });
    await flushAll();
    expect(JSON.parse(readFileSync(join(dir, 'trades.json'), 'utf8')).version).toBe(2);
    expect(new TradeStore(dir, settings).current.trades).toEqual([{ ...trade('a'), qty: 5 }]);
  });

  it('gives a store its own id, kept across a restart, and a new one to a new store', async () => {
    const settings = new SettingsStore(dir);
    const first = new TradeStore(dir, settings);
    first.change({ set: [trade('a')], remove: [] });
    await flushAll();
    expect(new TradeStore(dir, settings).current.store).toBe(first.current.store);
    const other = mkdtempSync(join(tmpdir(), 'tickr-trades-'));
    expect(new TradeStore(other, new SettingsStore(other)).current.store).not.toBe(first.current.store);
    rmSync(other, { recursive: true, force: true });
  });

  it('gives a file saved before stores had ids one, and keeps its trades', async () => {
    writeFileSync(join(dir, 'trades.json'), JSON.stringify({ version: 3, trades: [trade('a')] }));
    const store = new TradeStore(dir, new SettingsStore(dir));
    expect(store.current.store).toBeTruthy();
    expect(store.current.trades).toHaveLength(1);
    await flushAll();
    expect(JSON.parse(readFileSync(join(dir, 'trades.json'), 'utf8')).store).toBe(store.current.store);
  });

  it('refuses a change it couldn\u2019t save, so the device keeps its copy', async () => {
    const store = new TradeStore(dir, new SettingsStore(dir));
    await store.change({ set: [trade('saved')], remove: [] });
    chmodSync(dir, 0o555);
    await expect(store.change({ set: [trade('refused')], remove: [] })).rejects.toThrow();
    chmodSync(dir, 0o755);
    await store.change({ set: [trade('refused')], remove: [] });
    expect(new TradeStore(dir, new SettingsStore(dir)).current.trades.map((t) => t.id).sort()).toEqual(['refused', 'saved']);
  });
});
