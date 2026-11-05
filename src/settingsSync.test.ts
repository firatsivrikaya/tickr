import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applySettingsChange, parseSettingsChange, settingsSince, type SettingsCopy } from '../shared/settings';
import { KEYS } from './keys';
import { write } from './storage';

let streamHandler: ((data: { version: number }) => void) | null = null;
vi.mock('./data/serverStream', () => ({
  serverStream: { wantSettings: () => {}, on: (_: string, h: (data: { version: number }) => void) => (streamHandler = h) },
}));

const { SettingsSync } = await import('./settingsSync');

class MemoryStorage implements Storage {
  readonly map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}

// The server's settings API in memory, on the same shared logic (server/settings.test.ts covers the HTTP side).
const store = {
  copy: { version: 0, entries: {} } as SettingsCopy,
  get version() {
    return this.copy.version;
  },
  get current() {
    return this.copy;
  },
};
let up = true;

beforeEach(() => {
  store.copy = { version: 0, entries: {} };
  up = true;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!up) {
      throw new TypeError('offline');
    }
    if (init?.method === 'PUT') {
      const change = parseSettingsChange(JSON.parse(String(init.body)));
      const next = change && applySettingsChange(store.copy, change);
      if (!next) {
        return Response.json(store.copy, { status: change ? 409 : 400 });
      }
      store.copy = next;
      return Response.json({ version: next.version });
    }
    return Response.json(settingsSince(store.copy, new URL(url, 'http://x').searchParams.get('since')));
  });
  vi.stubGlobal('document', { hidden: false, addEventListener: () => {} });
  storageEvents.length = 0;
  vi.stubGlobal('window', { addEventListener: (type: string, f: (e: { key: string | null }) => void) => type === 'storage' && storageEvents.push(f) });
});

// What another tab of the same browser writing a setting tells this one.
const storageEvents: ((e: { key: string | null }) => void)[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function device(entries: Record<string, string> = {}) {
  const storage = new MemoryStorage();
  for (const [k, v] of Object.entries(entries)) {
    storage.setItem(k, v);
  }
  const reload = vi.fn();
  const prompt = vi.fn();
  const unsaved = vi.fn();
  const sync = new SettingsSync(storage, { pending: prompt, unsaved }, reload);
  return { storage, reload, prompt, unsaved, sync, get: (k: string) => storage.getItem(k) };
}

describe('settings sync', () => {
  it('gives a new device the setup that is already there, rather than replacing it with its defaults', async () => {
    const desktop = device({ 'tickr:settings:v2': 'desktop', 'tickr:layouts:v1': '[1]', 'tickr:alerts:v1': '[a]' });
    await desktop.sync.start();
    expect(desktop.reload).not.toHaveBeenCalled();
    expect(store.current.entries).toEqual({ 'tickr:settings:v2': 'desktop', 'tickr:layouts:v1': '[1]' });

    const phone = device({ 'tickr:settings:v2': 'phone defaults', 'tickr:flags:v1': '{}' });
    await phone.sync.start();
    expect(phone.reload).toHaveBeenCalledOnce();
    expect(phone.get('tickr:settings:v2')).toBe('desktop');
    expect(phone.get('tickr:layouts:v1')).toBe('[1]');
    expect(store.current.entries['tickr:flags:v1']).toBe('{}');

    const again = new SettingsSync(phone.storage, { pending: phone.prompt }, phone.reload);
    await again.start();
    expect(phone.reload).toHaveBeenCalledOnce();
  });

  it("carries one device's changes and removals to the other, merging edits made on both", async () => {
    const desktop = device({ 'tickr:settings:v2': 's1', 'tickr:drawings:v1:BINANCE:BTCUSDT': 'd1', 'tickr:layouts:v1': 'l1' });
    await desktop.sync.start();
    const phone = device();
    await phone.sync.start();
    expect(phone.get('tickr:drawings:v1:BINANCE:BTCUSDT')).toBe('d1');

    phone.storage.setItem('tickr:settings:v2', 's2');
    phone.storage.removeItem('tickr:drawings:v1:BINANCE:BTCUSDT');
    desktop.storage.setItem('tickr:layouts:v1', 'l2');
    await new SettingsSync(phone.storage, { pending: phone.prompt }, phone.reload).applyAndReload();
    await desktop.sync.applyAndReload();

    expect(desktop.get('tickr:settings:v2')).toBe('s2');
    expect(desktop.get('tickr:drawings:v1:BINANCE:BTCUSDT')).toBeNull();
    expect(desktop.get('tickr:layouts:v1')).toBe('l2');
    expect(desktop.reload).toHaveBeenCalledOnce();
    expect(store.current.entries).toEqual({ 'tickr:settings:v2': 's2', 'tickr:layouts:v1': 'l2' });
  });

  it("merges a setting changed on both devices, so an open page's save doesn't undo another device's change", async () => {
    const chart = (sma50: object) =>
      JSON.stringify({ theme: 'dark', panes: [{ indicators: [{ uid: 'a', id: 'sma', ...sma50 }, { uid: 'b', id: 'sma' }] }] });
    const desktop = device({ 'tickr:settings:v2': chart({}) });
    await desktop.sync.start();
    const phone = device();
    await phone.sync.start();

    phone.storage.setItem('tickr:settings:v2', chart({ styles: [{ color: '#ff6d00' }] }));
    await phone.sync.save();
    desktop.storage.setItem('tickr:settings:v2', chart({ hidden: true }));
    await desktop.sync.save();

    const both = chart({ hidden: true, styles: [{ color: '#ff6d00' }] });
    expect(store.current.entries['tickr:settings:v2']).toBe(both);
    expect(desktop.prompt).toHaveBeenCalledOnce();
    // Saving again before reloading still merges onto the copy the page started from.
    desktop.storage.setItem('tickr:settings:v2', JSON.stringify({ ...JSON.parse(chart({ hidden: true })), theme: 'light' }));
    await desktop.sync.save();
    expect(JSON.parse(store.current.entries['tickr:settings:v2'])).toEqual({ ...JSON.parse(both), theme: 'light' });

    await phone.sync.applyAndReload();
    expect(phone.get('tickr:settings:v2')).toBe(store.current.entries['tickr:settings:v2']);
  });

  it('asks before reloading a page in use, and reloads one in the background on its own', async () => {
    const desktop = device({ 'tickr:settings:v2': 's1' });
    await desktop.sync.start();
    const phone = device();
    await phone.sync.start();
    const phoneHandler = streamHandler!;

    desktop.storage.setItem('tickr:settings:v2', 's2');
    await desktop.sync.applyAndReload();
    phoneHandler({ version: store.version });
    await vi.waitFor(() => expect(phone.prompt).toHaveBeenCalledOnce());
    expect(phone.get('tickr:settings:v2')).toBe('s1');

    await phone.sync.applyAndReload();
    expect(phone.get('tickr:settings:v2')).toBe('s2');

    vi.stubGlobal('document', { hidden: true, addEventListener: () => {} });
    desktop.storage.setItem('tickr:settings:v2', 's3');
    await desktop.sync.applyAndReload();
    const reloads = phone.reload.mock.calls.length;
    phoneHandler({ version: store.version });
    await vi.waitFor(() => expect(phone.reload.mock.calls.length).toBe(reloads + 1));
    expect(phone.get('tickr:settings:v2')).toBe('s3');
  });

  it('asks a tab in use to reload when another tab of the browser changes a setting, and reloads one in the background', async () => {
    const tab = device({ 'tickr:settings:v2': 's1' });
    await tab.sync.start();
    storageEvents.forEach((f) => f({ key: 'tickr-sync' }));
    expect(tab.prompt).not.toHaveBeenCalled();
    storageEvents.forEach((f) => f({ key: KEYS.chart }));
    expect(tab.prompt).toHaveBeenCalledOnce();
    storageEvents.forEach((f) => f({ key: 'tickr:settings:v2' }));
    expect(tab.prompt).toHaveBeenCalledOnce();
    vi.stubGlobal('document', { hidden: true, addEventListener: () => {} });
    const reloads = tab.reload.mock.calls.length;
    storageEvents.forEach((f) => f({ key: 'tickr:settings:v2' }));
    expect(tab.reload.mock.calls.length).toBe(reloads + 1);
  });

  it("with auto-save off, keeps this device's changes until it saves, while taking what others save", async () => {
    const desktop = device({ 'tickr:settings:v2': 's1', 'tickr:layouts:v1': 'l1' });
    await desktop.sync.start();
    const phone = device();
    await phone.sync.start();
    phone.sync.setAutosave(false);
    expect(phone.unsaved).toHaveBeenLastCalledWith(0);

    phone.storage.setItem('tickr:settings:v2', 'mine');
    desktop.storage.setItem('tickr:layouts:v1', 'l2');
    await desktop.sync.applyAndReload();
    await phone.sync.applyAndReload();
    expect(phone.get('tickr:layouts:v1')).toBe('l2');
    expect(phone.get('tickr:settings:v2')).toBe('mine');
    expect(store.current.entries['tickr:settings:v2']).toBe('s1');

    phone.sync.setAutosave(false);
    expect(phone.unsaved).toHaveBeenLastCalledWith(1);
    await phone.sync.save();
    expect(store.current.entries).toEqual({ 'tickr:settings:v2': 'mine', 'tickr:layouts:v1': 'l2' });
    expect(phone.unsaved).toHaveBeenLastCalledWith(0);
    expect(new SettingsSync(phone.storage, { pending: () => {} }).autosave).toBe(false);
  });

  it('restores a server that lost its settings from this device, rather than deleting them here', async () => {
    const phone = device({ 'tickr:watchlists:v1': 'lists', 'tickr:drawings:v1': 'drawings' });
    await phone.sync.start();
    await phone.sync.save();
    phone.storage.setItem('tickr:settings:v2', 'more');
    await phone.sync.save();
    expect(store.version).toBeGreaterThan(0);

    store.copy = { version: 0, entries: {} };
    await phone.sync.applyAndReload();

    expect(phone.get('tickr:watchlists:v1')).toBe('lists');
    expect(phone.get('tickr:drawings:v1')).toBe('drawings');
    expect(phone.reload).not.toHaveBeenCalled();
    expect(store.current.entries).toEqual({
      'tickr:watchlists:v1': 'lists',
      'tickr:drawings:v1': 'drawings',
      'tickr:settings:v2': 'more',
    });
  });

  it('sends what was built, and nothing of how this device is looking at it', async () => {
    vi.useFakeTimers();
    const phone = device({ 'tickr:settings:v2': 's1' });
    await phone.sync.start();
    const sent = store.version;
    vi.stubGlobal('localStorage', { getItem: (k: string) => phone.get(k), setItem: (k: string, v: string) => phone.storage.setItem(k, v) });

    write(KEYS.chart, { panes: [{ symbol: 'BINANCE:ETHUSDT' }] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.version).toBe(sent);
    expect(store.current.entries[KEYS.chart]).toBeUndefined();

    write(KEYS.layouts, [1]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.current.entries).toEqual({ 'tickr:settings:v2': 's1', 'tickr:layouts:v1': '[1]' });
  });

  it('gives no device what the server holds of how another was looking at things, and clears it on the next send', async () => {
    store.copy = { version: 3, entries: { 'tickr:settings:v2': 's', 'tickr:portfolio:collapsed': 'true' } };
    const laptop = device();
    laptop.sync.setAutosave(false);
    await laptop.sync.start();
    expect(laptop.get('tickr:settings:v2')).toBe('s');
    expect(laptop.get('tickr:portfolio:collapsed')).toBeNull();
    expect(store.current.entries['tickr:portfolio:collapsed']).toBe('true');

    await laptop.sync.save();
    expect(store.current.entries).toEqual({ 'tickr:settings:v2': 's' });

    const phone = device();
    await phone.sync.start();
    expect(phone.get('tickr:portfolio:collapsed')).toBeNull();
    expect(store.current.entries).toEqual({ 'tickr:settings:v2': 's' });
  });

  it('leaves everything as it is without the server', async () => {
    up = false;
    const lonely = device({ 'tickr:settings:v2': 's' });
    await lonely.sync.start();
    expect(lonely.reload).not.toHaveBeenCalled();
    expect(lonely.get('tickr:settings:v2')).toBe('s');
    expect(lonely.get('tickr-sync')).toBeNull();
  });
});
