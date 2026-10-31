import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TRADES_KEY, type Trade } from '../shared/trades.ts';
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
});
