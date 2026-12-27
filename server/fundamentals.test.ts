import { describe, expect, it } from 'vitest';
import { type Fact } from './facts.ts';
import { extract, FundamentalsService } from './fundamentals.ts';

const revenue: Fact[] = [
  { start: '2024-09-29', end: '2025-09-27', val: 400, filed: '2025-10-30', form: '10-K' },
  { start: '2024-09-29', end: '2025-06-28', val: 300, filed: '2025-08-01', form: '10-Q' },
  { start: '2025-03-30', end: '2025-06-28', val: 95, filed: '2025-08-01', form: '10-Q' },
  { start: '2025-09-28', end: '2026-03-28', val: 230, filed: '2026-05-01', form: '10-Q' },
  { start: '2024-09-29', end: '2025-03-29', val: 205, filed: '2025-05-01', form: '10-Q' },
  { start: '2025-09-28', end: '2026-06-27', val: 345, filed: '2026-07-31', form: '10-Q' },
  { start: '2026-03-29', end: '2026-06-27', val: 115, filed: '2026-07-31', form: '10-Q' },
];
const fromGaap = (gaap: Record<string, { units: Record<string, Fact[]> }>) =>
  extract('NASDAQ:TEST', { facts: { 'us-gaap': gaap } }, { cik: '1' });

describe('SEC figures', () => {
  it('adds the year-to-date since the annual report, less the same stretch a year earlier', () => {
    expect(fromGaap({ Revenues: { units: { USD: revenue } } }).ttm.revenue).toBe(400 + 345 - 300);
    expect(fromGaap({ Revenues: { units: { USD: revenue.slice(0, 1) } } }).ttm.revenue).toBe(400);
  });

  it('works out the fourth quarter from the year and its first nine months', () => {
    const q = fromGaap({ Revenues: { units: { USD: revenue } } }).quarters;
    expect(q.find((p) => p.end === '2025-09-27')?.revenue).toBe(100);
    expect(q.find((p) => p.end === '2026-06-27')?.revenue).toBe(115);
  });

  it('keeps the latest filing of each period and the concept with the newest figures', () => {
    const facts = {
      Revenues: { units: { USD: [{ start: '2019-01-01', end: '2019-12-31', val: 1, filed: '2020-02-01' }] } },
      RevenueFromContractWithCustomerExcludingAssessedTax: {
        units: {
          USD: [
            { start: '2024-09-29', end: '2025-09-27', val: 390, filed: '2025-10-30' },
            { start: '2024-09-29', end: '2025-09-27', val: 400, filed: '2026-10-30' },
          ],
        },
      },
    };
    expect(fromGaap(facts).years.map((y) => y.revenue)).toEqual([400]);
  });

  it('lists fiscal years, not the twelve months to each quarter that some quarterly reports add', () => {
    const rolling = { start: '2025-03-30', end: '2026-03-28', val: 425, filed: '2026-05-01', form: '10-Q' };
    expect(fromGaap({ NetIncomeLoss: { units: { USD: [...revenue, rolling] } } }).years.map((y) => y.end)).toEqual(['2025-09-27']);
  });

  it('keeps what the filings had said by each filing day, once per change, untouched by a later restatement', () => {
    const restated = [...revenue, { start: '2024-09-29', end: '2025-09-27', val: 410, filed: '2026-11-01', form: '10-K' }];
    const known = fromGaap({ Revenues: { units: { USD: restated } } }).known;
    expect(known.map((k) => [k.filed, k.revenue])).toEqual([
      ['2025-05-01', null],
      ['2025-10-30', 400],
      ['2026-05-01', 400 + 230 - 205],
      ['2026-07-31', 400 + 345 - 300],
      ['2026-11-01', 410 + 345 - 300],
    ]);
  });

  it('counts shares from the balance sheet, or the diluted average, when the cover page reports them only by class', () => {
    const diluted = { WeightedAverageNumberOfDilutedSharesOutstanding: { units: { shares: [{ start: '2026-07-01', end: '2026-09-30', val: 25 }] } } };
    expect(fromGaap(diluted).shares).toBe(25);
    expect(fromGaap({ ...diluted, CommonStockSharesOutstanding: { units: { shares: [{ end: '2026-09-30', val: 24 }] } } }).shares).toBe(24);
  });

  it('extracts what the panel shows, summing share classes', () => {
    const f = extract(
      'NASDAQ:TEST',
      {
        facts: {
          'us-gaap': { Revenues: { units: { USD: revenue } }, Assets: { units: { USD: [{ end: '2026-06-27', val: 900 }] } } },
          dei: { EntityCommonStockSharesOutstanding: { units: { shares: [{ end: '2026-07-17', val: 10 }, { end: '2026-07-17', val: 5 }] } } },
        },
      },
      {
        cik: '0000000042',
        name: 'Test Inc.',
        sicDescription: 'Testing',
        filings: { recent: { form: ['4', '10-Q'], filingDate: ['2026-08-01', '2026-07-31'], accessionNumber: ['a', '0000000042-26-000001'], primaryDocument: ['x', 'q3.htm'] } },
      },
    );
    expect(f).toMatchObject({ cik: 42, name: 'Test Inc.', shares: 15, balance: { assets: 900, asOf: '2026-06-27' }, ttm: { revenue: 445 } });
    expect(f.filings).toEqual([{ form: '10-Q', date: '2026-07-31', url: 'https://www.sec.gov/Archives/edgar/data/42/000000004226000001/q3.htm' }]);
  });

  it('names itself to SEC, caches what it fetched, and sums up a watchlist of it', async () => {
    const asked: string[] = [];
    const send = (async (url: string, init?: RequestInit) => {
      asked.push(`${url} ${(init?.headers as Record<string, string>)['User-Agent']}`);
      if (url.endsWith('company_tickers.json')) {
        return Response.json({ 0: { cik_str: 42, ticker: 'BRK-B' } });
      }
      if (url.includes('submissions')) {
        return Response.json({ cik: '0000000042', name: 'Berkshire' });
      }
      return Response.json({ facts: {} });
    }) as typeof fetch;
    const service = new FundamentalsService('mailto:me@example.com', send);
    expect((await service.get('NYSE:BRK.B'))?.name).toBe('Berkshire');
    await service.get('NYSE:BRK.B');
    expect(asked).toHaveLength(3);
    expect(asked[0]).toContain('me@example.com');
    expect(await service.get('NYSE:NOPE')).toBeNull();
    expect(await service.summaries(['NYSE:BRK.B', 'NYSE:NOPE'])).toEqual({});
  });
});

describe('earnings releases', () => {
  it('takes 8-Ks under item 2.02 and pairs each with the quarter it reports', () => {
    const sub = {
      cik: '1',
      filings: {
        recent: {
          form: ['8-K', '8-K', '10-Q', '8-K'],
          filingDate: ['2026-07-30', '2026-06-01', '2026-07-31', '2026-04-30'],
          accessionNumber: ['a', 'b', 'c', 'd'],
          primaryDocument: ['a.htm', 'b.htm', 'c.htm', 'd.htm'],
          items: ['2.02,9.01', '5.07', '', '2.02'],
          acceptanceDateTime: ['2026-07-30T20:30:28.000Z', '2026-06-01T20:00:00.000Z', '2026-07-31T20:00:00.000Z', '2026-04-30T20:30:00.000Z'],
        },
      },
    };
    const q2 = { start: '2025-12-28', end: '2026-03-28', val: 110, filed: '2026-05-01', form: '10-Q' };
    const facts = { facts: { 'us-gaap': { Revenues: { units: { USD: [...revenue, q2] } } } } };
    const { earnings } = extract('NASDAQ:X', facts, sub);
    expect(earnings.map((e) => new Date(e.t).toISOString().slice(0, 10))).toEqual(['2026-04-30', '2026-07-30']);
    expect(earnings.map((e) => e.quarter?.end)).toEqual(['2026-03-28', '2026-06-27']);
    expect(earnings[1].quarter?.revenue).toBe(115);
  });

  it('gives a quarter’s figures to its results, not to what was filed ahead of them or long after', () => {
    const times = ['2026-07-02T13:04:26.000Z', '2026-07-22T20:41:42.000Z', '2026-10-02T13:04:00.000Z'];
    const same = (v: string) => times.map(() => v);
    const recent = {
      form: same('8-K'),
      filingDate: times.map((t) => t.slice(0, 10)),
      accessionNumber: same('a'),
      primaryDocument: same('a.htm'),
      items: same('2.02'),
      acceptanceDateTime: times,
    };
    const facts = { facts: { 'us-gaap': { Revenues: { units: { USD: revenue } } } } };
    const { earnings } = extract('NASDAQ:X', facts, { cik: '1', filings: { recent } });
    expect(earnings.map((e) => [e.quarter?.end ?? null, !!e.early])).toEqual([
      [null, true],
      ['2026-06-27', false],
      [null, false],
    ]);
  });
});
