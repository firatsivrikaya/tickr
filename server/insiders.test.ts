import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InsiderService, readForm4, tradesOf, type OwnFiling } from './insiders.ts';

const row = (code: string, shares: number, price: number, date = '2026-12-14', title = 'Common Stock') =>
  `<nonDerivativeTransaction><securityTitle><value>${title}</value></securityTitle><transactionDate><value>${date}</value></transactionDate>` +
  `<transactionCoding><transactionCode>${code}</transactionCode></transactionCoding><transactionAmounts><transactionShares><value>${shares}</value></transactionShares>` +
  `<transactionPricePerShare><value>${price}</value><footnoteId id="F1"/></transactionPricePerShare></transactionAmounts></nonDerivativeTransaction>`;

const form = (rows: string, { issuer = 7, owner = 1, planned = '0' } = {}) =>
  `<ownershipDocument><issuer><issuerCik>000000000${issuer}</issuerCik></issuer><reportingOwner><reportingOwnerId><rptOwnerCik>${owner}</rptOwnerCik>` +
  `<rptOwnerName>O&apos;NEIL JANE</rptOwnerName></reportingOwnerId><reportingOwnerRelationship><isDirector>1</isDirector><isOfficer>1</isOfficer>` +
  `<officerTitle>EVP &amp; CFO</officerTitle></reportingOwnerRelationship></reportingOwner><aff10b5One>${planned}</aff10b5One>` +
  `<nonDerivativeTable>${rows}</nonDerivativeTable></ownershipDocument>`;

const filing = (id: string, filed = '2026-12-16', isCorrection = false): OwnFiling => ({ id, filed, isCorrection, url: `https://sec/${id}` });

describe('insider trades', () => {
  it('adds up what was bought or sold in a day, and leaves out pay, taxes and other companies', () => {
    const xml = form(row('S', 100, 10) + row('S', 300, 12) + row('F', 50, 11) + row('A', 900, 0) + row('P', 5, 9) + row('S', 1, 100, '2026-12-14', 'Series A Preferred Stock'), { planned: '1' });
    const [sold, bought, ...rest] = readForm4(xml, 7, filing('a'));
    expect(rest).toEqual([]);
    expect(sold).toMatchObject({ name: "O'Neil Jane", role: 'EVP & CFO', isBuy: false, shares: 400, price: 11.5, isPlanned: true, date: '2026-12-14' });
    expect(bought).toMatchObject({ isBuy: true, shares: 5, price: 9 });
    expect(readForm4(xml, 8, filing('a'))).toEqual([]);
  });

  it('takes a correction in place of what it corrects, and counts in today’s shares', () => {
    const [a, b, c] = [filing('a', '2026-01-10'), filing('b', '2026-01-20', true), filing('c', '2026-01-12')];
    const read = new Map([
      ['a', readForm4(form(row('S', 100, 10, '2026-01-08')), 7, a)],
      ['b', readForm4(form(row('S', 120, 10, '2026-01-08')), 7, b)],
      ['c', readForm4(form(row('S', 30, 40, '2026-01-09'), { owner: 2 }), 7, c)],
    ]);
    const trades = tradesOf([b, a, c], read, '2026-01-01', [{ date: '2026-06-01', ratio: 4 }]);
    expect(trades.map((t) => [t.owner, t.shares, t.price])).toEqual([
      [2, 120, 10],
      [1, 480, 2.5],
    ]);
    expect(tradesOf([a, c], read, '2026-01-09', [])).toHaveLength(1);
  });

  describe('reading them', () => {
    let dir = '';
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'tickr-insiders-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    const list = (ids: string[]) => ({
      filings: { recent: { form: ids.map(() => '4'), accessionNumber: ids, filingDate: ids.map(() => new Date().toISOString().slice(0, 10)), primaryDocument: ids.map(() => 'xslF345X06/form4.xml') } },
    });
    const today = new Date().toISOString().slice(0, 10);
    const sources = { company: async () => 7, splits: async () => [] };

    it('reads each filing once, and keeps it', async () => {
      const send = vi.fn(async (url: string) => (url.includes('submissions') ? Response.json(list(['1-1', '1-2'])) : new Response(form(row('S', 1, 10, today)))));
      const first = await new InsiderService(dir, undefined, sources, send as never).get('NASDAQ:X');
      expect(first).toMatchObject({ left: 0, failed: false });
      expect(first!.trades).toHaveLength(2);
      expect(send.mock.calls.map(([url]) => url)).toContain('https://www.sec.gov/Archives/edgar/data/7/11/form4.xml');
      const asked = send.mock.calls.length;
      await vi.waitFor(async () => expect((await new InsiderService(dir, undefined, sources, send as never).get('NASDAQ:X'))!.trades).toHaveLength(2));
      expect(send.mock.calls.slice(asked).every(([url]) => url.includes('submissions'))).toBe(true);
    });

    it('says when filings could not be read, and leaves the SEC alone for a while', async () => {
      const send = vi.fn(async (url: string) => (url.includes('submissions') ? Response.json(list(['1-1'])) : new Response('', { status: 503 })));
      const service = new InsiderService(dir, undefined, sources, send as never);
      expect(await service.get('NASDAQ:X')).toMatchObject({ trades: [], left: 1, failed: true });
      const asked = send.mock.calls.length;
      await service.get('NASDAQ:X');
      expect(send).toHaveBeenCalledTimes(asked);
    });
  });
});
