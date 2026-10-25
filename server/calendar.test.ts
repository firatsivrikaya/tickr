import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { beaEvents, blsEvents, EconomicCalendar, fomcEvents, parseIcs } from './calendar.ts';

const BLS =
  'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;TZID=US-Eastern:20261110T083000\r\nSUMMARY:Consumer Price Index for Octob\r\n er 2026\r\nEND:VEVENT\r\n' +
  'BEGIN:VEVENT\r\nDTSTART;TZID=US-Eastern:20260710T083000\r\nSUMMARY:Employment Situation for June 2026\r\nEND:VEVENT\r\n' +
  'BEGIN:VEVENT\r\nDTSTART;TZID=US-Eastern:20261111T100000\r\nSUMMARY:Union Membership (Annual)\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
const BEA =
  'BEGIN:VEVENT\nSUMMARY:Gross Domestic Product\\, 3rd Quarter 2026 (Advance Estimate)\nDTSTART:20261029T123000Z\nEND:VEVENT\n' +
  'BEGIN:VEVENT\nSUMMARY:GDP (Third Estimate)\\, Industries\nDTSTART;VALUE=DATE-TIME:20261222T133000Z\nEND:VEVENT\n' +
  'BEGIN:VEVENT\nSUMMARY:Gross Domestic Product by State and Personal Income by State\nDTSTART:20261223T150000Z\nEND:VEVENT\n' +
  'BEGIN:VEVENT\nSUMMARY:Personal Income and Outlays\\, September 2026\nDTSTART:20261029T123000Z\nEND:VEVENT\n';
const FOMC =
  '<h4><a id="1">2026 FOMC Meetings</a></h4>' +
  '<div class="fomc-meeting__month col-xs-5"><strong>October</strong></div><div class="fomc-meeting__date col-xs-4">27-28</div>' +
  '<div class="fomc-meeting__month col-xs-5"><strong>Dec</strong></div><div class="fomc-meeting__date col-xs-4">8-9*</div>' +
  '<h4><a id="2">2025 FOMC Meetings</a></h4>' +
  '<div class="fomc-meeting__month col-xs-5"><strong>April/May</strong></div><div class="fomc-meeting__date col-xs-4">30-1</div>' +
  '<div class="fomc-meeting__month col-xs-5"><strong>December</strong></div><div class="fomc-meeting__date col-xs-4">9-10*</div>';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const dataDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'tickr-calendar-'));
  dirs.push(d);
  return d;
};

describe('economic calendar', () => {
  it('reads iCalendar events, folded lines joined, in UTC or New York time', () => {
    expect(parseIcs(BLS)).toEqual([
      { t: Date.UTC(2026, 10, 10, 13, 30), summary: 'Consumer Price Index for October 2026' },
      { t: Date.UTC(2026, 6, 10, 12, 30), summary: 'Employment Situation for June 2026' },
      { t: Date.UTC(2026, 10, 11, 15), summary: 'Union Membership (Annual)' },
    ]);
  });

  it('keeps the releases that move markets, by name and weight', () => {
    expect(blsEvents(BLS).map((e) => [e.title, e.importance])).toEqual([['CPI', 3], ['Jobs report (NFP)', 3]]);
    expect(beaEvents(BEA).map((e) => e.title)).toEqual(['GDP (advance)', 'GDP (third)', 'PCE inflation and spending']);
  });

  it("takes each FOMC decision at 2 pm New York time on the meeting's last day", () => {
    expect(fomcEvents(FOMC).map((e) => [new Date(e.t).toISOString(), e.title])).toEqual([
      ['2026-10-28T18:00:00.000Z', 'FOMC rate decision'],
      ['2025-05-01T18:00:00.000Z', 'FOMC rate decision'],
      ['2025-12-10T19:00:00.000Z', 'FOMC rate decision and projections'],
    ]);
  });

  it('asks BLS only with a contact, and keeps what a failing source last gave', async () => {
    const agents: string[] = [];
    let blsUp = true;
    const fetchFn = (async (url: string, init?: RequestInit) => {
      agents.push(`${new URL(url).host} ${(init?.headers as Record<string, string>)['User-Agent']}`);
      if (url.includes('bls.gov')) {
        return blsUp ? new Response(BLS) : new Response('denied', { status: 403 });
      }
      return new Response(url.includes('bea.gov') ? BEA : FOMC);
    }) as typeof fetch;
    let now = 0;
    const dir = dataDir();
    const calendar = new EconomicCalendar(dir, 'test@example.com', fetchFn, () => now);
    expect((await calendar.list()).filter((e) => e.source === 'BLS')).toHaveLength(2);
    expect(agents).toContain('www.bls.gov tickr/1.0 (test@example.com)');
    blsUp = false;
    now = 13 * 60 * 60_000;
    expect((await calendar.list()).filter((e) => e.source === 'BLS')).toHaveLength(2);

    agents.length = 0;
    const anonymous = new EconomicCalendar(dataDir(), undefined, fetchFn);
    expect((await anonymous.list()).some((e) => e.source === 'BLS')).toBe(false);
    expect(agents.some((a) => a.startsWith('www.bls.gov'))).toBe(false);
    expect(anonymous.hasLabourData).toBe(false);
  });
});
