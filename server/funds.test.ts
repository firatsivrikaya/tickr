import { describe, expect, it } from 'vitest';
import { companyKey, FundService, lastFourQuarters, parseReport, summarize } from './funds.ts';

const holding = (name: string, balance: number, value: number, cat = 'EC', units = 'NS') =>
  `<invstOrSec><name>${name}</name><balance>${balance}</balance><units>${units}</units><valUSD>${value}</valUSD><assetCat>${cat}</assetCat></invstOrSec>`;

const REPORT =
  '<genInfo><seriesName>Test 100 ETF</seriesName><repPdDate>2026-08-31</repPdDate></genInfo><fundInfo><netAssets>1000</netAssets></fundInfo>' +
  holding('Procter &amp; Gamble Co/The', 2, 300) +
  holding('Alphabet Inc.', 1, 150) +
  holding('Alphabet Inc.', 1, 150) +
  holding('Berkshire Hathaway Inc', 1, 200) +
  holding('Invesco Private Prime Fund', 100, 100, 'STIV') +
  holding('Unknown Co', 1, 100);

describe('fund holdings from N-PORT', () => {
  it('reads the report, its entities decoded and only shares of common stock counted as stocks', () => {
    const r = parseReport(REPORT);
    expect(r).toMatchObject({ name: 'Test 100 ETF', asOf: '2026-08-31', netAssets: 1000 });
    expect(r.holdings[0]).toMatchObject({ name: 'Procter & Gamble Co/The', balance: 2, value: 300, stock: true });
    expect(r.holdings[4].stock).toBe(false);
  });

  it('matches a fund’s names for companies to SEC’s', () => {
    expect(companyKey('Procter & Gamble Co/The')).toBe(companyKey('PROCTER & GAMBLE Co'));
    expect(companyKey('QUALCOMM Inc.')).toBe(companyKey('QUALCOMM INC/DE'));
    expect(companyKey('TJX Cos Inc/The')).toBe(companyKey('TJX COMPANIES INC /DE/'));
    expect(companyKey('ASML Holding N.V.')).toBe('ASML');
    expect(companyKey('Apple Inc.')).not.toBe(companyKey('Applied Materials, Inc.'));
  });

  it('prices the stocks it can over their earnings, and leaves out an EPS of another share class', () => {
    const eps = new Map([
      [companyKey('Procter & Gamble Co'), 6],
      [companyKey('Alphabet Inc'), 7.5],
      [companyKey('Berkshire Hathaway Inc'), 400],
    ]);
    const fund = summarize('ARCA:TEST', 'https://example.com', parseReport(REPORT), eps);
    expect(fund.pe).toBeCloseTo(600 / 27, 12);
    expect(fund.covered).toBeCloseTo(0.6, 12);
    expect(fund.count).toBe(5);
    expect(fund.top.slice(0, 2)).toEqual([
      { name: 'Procter & Gamble Co/The', weight: 0.3 },
      { name: 'Alphabet Inc.', weight: 0.3 },
    ]);
  });
});

describe('the fund service', () => {
  it('asks SEC for its filing list with a count SEC takes, and reads the newest report', async () => {
    const send = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('company_tickers_mf.json')) {
        return Response.json({ data: [[1, 'S1', 'C1', 'TEST']] });
      }
      if (url.pathname === '/cgi-bin/browse-edgar') {
        const taken = ['10', '20', '30', '40', '50', '60', '70', '80', '90', '100', '500'].includes(url.searchParams.get('count') ?? '');
        const filing = (n: number) => `<filing-href>https://www.sec.gov/Archives/edgar/data/1/${n}/${n}-index.htm</filing-href>`;
        return taken ? new Response(filing(2) + filing(1)) : new Response('Invalid count', { status: 400 });
      }
      if (url.pathname.startsWith('/api/xbrl/frames/')) {
        return Response.json({ data: [] });
      }
      return url.pathname === '/Archives/edgar/data/1/2/primary_doc.xml' ? new Response(REPORT) : new Response('', { status: 404 });
    }) as typeof fetch;
    const fund = await new FundService(undefined, send).get('ARCA:TEST');
    expect(fund?.count).toBe(5);
  });
});

describe('earnings over the last four quarters', () => {
  const now = Date.parse('2026-11-05');
  const q = (start: string, end: string, val: number) => ({ start, end, val });

  it('works out a fourth quarter filed only inside its year', () => {
    const facts = [q('2025-09-28', '2025-12-27', 2.84), q('2025-12-28', '2026-03-28', 2.01), q('2026-03-29', '2026-06-27', 2.02), q('2025-09-28', '2026-09-26', 8.98)];
    expect(lastFourQuarters(facts, now)).toBeCloseTo(8.98, 10);
  });

  it('sums filed quarters, and has nothing for a company with a gap or no recent quarter', () => {
    const four = [q('2025-10-01', '2025-12-31', 1), q('2026-01-01', '2026-03-31', 2), q('2026-04-01', '2026-06-30', 3), q('2026-07-01', '2026-09-30', 4)];
    expect(lastFourQuarters(four, now)).toBe(10);
    expect(lastFourQuarters([four[0], four[1], four[3]], now)).toBeNull();
    expect(lastFourQuarters(four, Date.parse('2027-06-01'))).toBeNull();
  });
});
