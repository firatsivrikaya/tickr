import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadLayouts, loadTemplates, saveLayouts } from './store';

let storage: Map<string, string>;

beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('saved layouts', () => {
  it('fits panes to the layout and fills missing fields', () => {
    storage.set(
      'tickr:layouts:v1',
      JSON.stringify([{ id: 'a', name: 'Majors', layout: '2v', activePane: 5, panes: [{ symbol: 'ETHUSDT', interval: '45m' }] }]),
    );
    const [layout] = loadLayouts();
    expect(layout.layout).toBe('2v');
    expect(layout.panes).toHaveLength(2);
    expect(layout.panes.map((p) => p.symbol)).toEqual(['BINANCE:ETHUSDT', 'BINANCE:ETHUSDT']);
    expect(layout.panes[0].interval).toBe('45m');
    expect(layout.activePane).toBe(1);
    expect([layout.syncSymbol, layout.syncCrosshair]).toEqual([false, true]);
  });

  it('drops malformed entries and falls back for unknown layouts and intervals', () => {
    storage.set(
      'tickr:layouts:v1',
      JSON.stringify([null, { id: 'x' }, { id: 'b', name: 'B', layout: 'nope', panes: [{ interval: 'bogus' }, {}] }]),
    );
    const layouts = loadLayouts();
    expect(layouts.map((l) => l.id)).toEqual(['b']);
    expect(layouts[0].layout).toBe('1');
    expect(layouts[0].panes).toHaveLength(1);
    expect(layouts[0].panes[0].interval).toBe('1h');
  });

  it('survives a save and reload', () => {
    storage.set('tickr:layouts:v1', JSON.stringify([{ id: 'c', name: 'C', layout: '4', panes: [{}] }]));
    saveLayouts(loadLayouts());
    expect(loadLayouts()[0].panes).toHaveLength(4);
  });

  it('returns nothing when storage is unreadable', () => {
    storage.set('tickr:layouts:v1', '{not json');
    expect(loadLayouts()).toEqual([]);
  });
});

describe('indicator templates', () => {
  it('keeps only well-formed templates', () => {
    storage.set(
      'tickr:indicator-templates:v1',
      JSON.stringify([{ id: 't', name: 'Trend', indicators: [{ id: 'ema', params: { length: 21 } }] }, { id: 'bad' }]),
    );
    expect(loadTemplates()).toEqual([{ id: 't', name: 'Trend', indicators: [{ id: 'ema', params: { length: 21 } }] }]);
  });
});
