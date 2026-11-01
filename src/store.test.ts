import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadAlerts, loadLayouts, loadSettings, loadTemplates, saveLayouts } from './store';

let storage: Map<string, string>;

beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('window', { innerWidth: 1200, matchMedia: () => ({ matches: false }) });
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
    const edited = { ...loadLayouts()[0], name: 'Renamed', activePane: 2, syncSymbol: true };
    saveLayouts([edited]);
    expect(loadLayouts()).toEqual([edited]);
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

describe('bundled script ids', () => {
  it('move charts, templates and alerts saved under the old author-named ids to the plain ones', () => {
    const st = (id: string) => ({ uid: 'u', id, params: {} });
    storage.set('tickr:layouts:v1', JSON.stringify([{ id: 'l', name: 'L', layout: '1', panes: [{ indicators: [st('script:kivancsupertrend'), st('ema')] }] }]));
    storage.set('tickr:indicator-templates:v1', JSON.stringify([{ id: 't', name: 'T', indicators: [{ id: 'script:wavetrendlazybear', params: {} }] }]));
    storage.set('tickr:alerts:v1', JSON.stringify([{ id: 'a', study: { id: 'script:evergethalftrend' } }, { id: 'b', price: 1 }]));
    expect(loadLayouts()[0].panes[0].indicators.map((i) => i.id)).toEqual(['script:supertrend', 'ema']);
    expect(loadTemplates()[0].indicators[0].id).toBe('script:wavetrend');
    expect(loadAlerts().map((a) => a.study?.id)).toEqual(['script:halftrend', undefined]);
  });
});

describe('settings that this version can\u2019t read', () => {
  it.each([
    ['no watchlists', { watchlists: null }],
    ['a watchlist with no symbols', { watchlists: [{ id: 'x' }] }],
    ['an empty pane', { panes: [null] }],
    ['indicators of the wrong shape', { panes: [{ indicators: {} }] }],
    ['a layout named after an object method', { layout: 'constructor' }],
  ])('still starts with %s', (_, stored) => {
    storage.set('tickr:settings:v2', JSON.stringify(stored));
    const settings = loadSettings();
    expect(settings.watchlists.length).toBeGreaterThan(0);
    expect(settings.panes.length).toBeGreaterThan(0);
  });

  it('drops a scale mode it doesn\u2019t know', () => {
    storage.set('tickr:settings:v2', JSON.stringify({ panes: [{ scaleMode: 'bogus' }] }));
    expect(loadSettings().panes[0].scaleMode).toBe('linear');
  });

  it('reads stored alerts that aren\u2019t a list as none', () => {
    storage.set('tickr:alerts:v1', '{}');
    expect(loadAlerts()).toEqual([]);
  });
});
