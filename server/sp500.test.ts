import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { WireAsset } from '../shared/stocks.ts';
import type { Holding } from './funds.ts';
import { matchMembers, Sp500 } from './sp500.ts';

const held = (name: string, isin: string, value = 1, title = name): Holding => ({ name, title, isin, value, balance: 1, stock: true });
const asset = (s: string, n: string): WireAsset => ({ s, n, x: 'NYSE' });
const ASSETS = [
  asset('GOOG', 'Alphabet Inc. Class C Capital Stock'),
  asset('GOOGL', 'Alphabet Inc. Class A Common Stock'),
  asset('DHI', 'D.R. Horton Inc.'),
  asset('GE', 'GE Aerospace'),
  asset('CRH', 'CRH Public Limited Company'),
  asset('GEW.WS', 'General Electric Warrants'),
];

describe('the S&P 500 by sector', () => {
  it('finds each company’s ticker, by its legal name too, and tells share classes apart', () => {
    const sectors = new Map([
      ['Communication services', [held('Alphabet Inc', 'A'), held('Alphabet Inc', 'C')]],
      ['Industrials', [held('General Electric Co', 'G'), held('CRH PLC', 'R'), held('Bought Up Inc', 'B')]],
      ['Consumer discretionary', [held('DR Horton Inc', 'D')]],
    ]);
    const whole = [
      held('Alphabet Inc', 'C', 40, 'ALPHABET INC-C'),
      held('Alphabet Inc', 'A', 50, 'ALPHABET INC-A'),
      held('General Electric Co', 'G', 8, 'GENERAL ELECTRIC'),
      held('CRH PLC', 'R', 2),
      held('Bought Up Inc', 'B', 1),
      held('DR Horton Inc', 'D', 3),
    ];
    const found = matchMembers(sectors, whole, ASSETS, new Map([['GE', 'GENERAL ELECTRIC CO']]));
    expect(found.map((m) => [m.s, m.sector, m.value])).toEqual([
      ['GOOGL', 'Communication services', 50],
      ['GOOG', 'Communication services', 40],
      ['GE', 'Industrials', 8],
      ['CRH', 'Industrials', 2],
      ['DHI', 'Consumer discretionary', 3],
    ]);
  });

  it('sizes by worth today, measures from the day asked for, and keeps its members on disk', async () => {
    const now = Date.parse('2026-12-23T20:00:00Z');
    const report = vi.fn(async (ticker: string) =>
      ({ url: '', report: { name: '', asOf: '2026-09-30', netAssets: 1, holdings: ticker === 'VOO' || ticker === 'XLI' ? [held('General Electric Co', 'G', 100)] : [] } }));
    const closesOn = vi.fn(async (_: string[], day: string) => new Map([['GE', day === '2026-09-30' ? 200 : 250]]));
    const bar = (t: string, c: number) => ({ t, o: c, h: c, l: c, c, v: 1 });
    const stocks = {
      assetList: async () => ASSETS,
      marketSnapshots: async () => ({
        GE: { latestTrade: { p: 300, t: '2026-12-23T19:00:00Z' }, dailyBar: bar('2026-12-23T05:00:00Z', 300), prevDailyBar: bar('2026-12-22T05:00:00Z', 240) },
      }),
      closesOn,
      delayedMinutes: 15,
    };
    const dir = mkdtempSync(join(tmpdir(), 'tickr-sp500-'));
    const service = new Sp500(dir, { report }, { companies: async () => new Map([['GE', { cik: 1, name: 'GENERAL ELECTRIC CO' }]]) }, () => stocks, () => now);
    const [day, week] = await Promise.all([service.get('1D'), service.get('1W')]);
    expect(day.rows).toEqual([{ s: 'GE', x: 'NYSE', n: 'GE Aerospace', sector: 'Industrials', size: 150, p: 300, ch: 25 }]);
    expect(week.rows[0].ch).toBeCloseTo(20);
    expect(closesOn.mock.calls.map(([, d]) => d).sort()).toEqual(['2026-09-30', '2026-09-30', '2026-12-16']);
    expect(report).toHaveBeenCalledTimes(12);
    expect(() => new Sp500(dir, { report }, { companies: async () => new Map() }, () => null).get('1D')).toThrow('not connected');
  });
});
