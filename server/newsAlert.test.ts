import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AlertEvent } from '../shared/alerts.ts';
import { describeNewsAlert, hasWord, parseNewsAlert, type NewsAlert } from '../shared/newsAlert.ts';
import type { WireNews } from '../shared/stocks.ts';
import { newsTicker } from '../src/data/symbols.ts';
import { createNewsAlertApi, isFilingTime, NewsAlertService, readFilings, type NewsAlertOptions } from './newsAlert.ts';

const MINUTE = 60_000;
const START = Date.parse('2026-12-23T21:00:00Z');
const rule = (r: Partial<NewsAlert> = {}): NewsAlert => ({ list: '', name: 'Watchlists and holdings', earnings: true, news: true, active: true, created: 1, ...r });

const entry = (company: number, at: number, { items = ['2.02', '9.01'], form = '8-K' } = {}) =>
  `<entry>\n<title>${form} - SOME CO (${String(company).padStart(10, '0')}) (Filer)</title>\n` +
  `<link rel="alternate" type="text/html" href="https://www.sec.gov/Archives/edgar/data/${company}/${at}-index.htm"/>\n` +
  `<summary type="html">\n &lt;b&gt;Filed:&lt;/b&gt; 2026-12-23${items.map((i) => `\n&lt;br&gt;Item ${i}: Something`).join('')}\n</summary>\n` +
  `<updated>${new Date(at).toISOString()}</updated>\n<category scheme="https://www.sec.gov/" label="form type" term="${form}"/>\n` +
  `<id>urn:tag:sec.gov,2008:accession-number=000${company}-26-${at}</id>\n</entry>`;
const feed = (...entries: string[]) => `<feed><updated>2026-12-23T17:27:01-05:00</updated>${entries.join('\n')}</feed>`;
const story = (id: number, t: number, symbols: string[], headline: string): WireNews => ({ id, t, symbols, headline, summary: '', source: 'Wire', url: `https://news.example/${id}` });

const COMPANIES: Record<string, number> = { 'NASDAQ:NVDA': 1045810, 'NASDAQ:GOOG': 1652044, 'NASDAQ:GOOGL': 1652044 };

function setup(saved: NewsAlert | null = rule(), extra: Partial<NewsAlertOptions> = {}, dir = mkdtempSync(join(tmpdir(), 'tickr-news-alert-'))) {
  const at = { now: START };
  const events: AlertEvent[] = [];
  const filings = vi.fn(async (_start: number) => feed());
  const news = vi.fn(async (_tickers: string[], _since: number): Promise<WireNews[]> => []);
  if (saved) {
    writeFileSync(join(dir, 'news-alert.json'), JSON.stringify(saved));
  }
  const s = new NewsAlertService({
    dataDir: dir,
    lists: () => [{ id: 'a', symbols: ['NASDAQ:NVDA', 'BINANCE:BTCUSDT'] }, { id: 'b', symbols: ['NASDAQ:GOOG', 'NASDAQ:GOOGL', 'INDEX:SPX'] }],
    holdings: () => ['NYSE:KO'],
    filings,
    companyOf: async (symbol) => COMPANIES[symbol] ?? null,
    news,
    price: async () => 100,
    onEvent: (e) => events.push(e),
    now: () => at.now,
    ...extra,
  });
  const pass = async (minutes = 1) => {
    at.now += minutes * MINUTE;
    await s.tick();
    return events.splice(0).map((e) => e.text);
  };
  return { s, at, events, filings, news, pass, dir };
}

describe('the earnings and news alert', () => {
  it('reads the reports SEC lists, and knows results from other news', () => {
    const [a, b, ...rest] = readFilings(feed(entry(1, START), entry(2, START, { items: ['5.02'] }), entry(3, START, { form: '8-K/A' }), '<entry>odd</entry>'));
    expect(a).toEqual({ id: `0001-26-${START}`, company: 1, time: START, url: `https://www.sec.gov/Archives/edgar/data/1/${START}-index.htm`, isEarnings: true });
    expect(b.isEarnings).toBe(false);
    expect(rest).toEqual([]);
  });

  it('tells of a report once, naming every share class', async () => {
    const { filings, pass, events, at, s } = setup();
    expect(await pass()).toEqual([]);
    filings.mockImplementation(async () => feed(entry(1652044, START + 2 * MINUTE), entry(1045810, START + 90_000, { items: ['8.01'] }), entry(77, START + 90_000)));
    at.now += 2 * MINUTE;
    await s.tick();
    expect(events).toEqual([
      expect.objectContaining({ alertId: 'news', symbol: 'NASDAQ:GOOG', text: 'GOOG, GOOGL reported earnings', price: 100, message: expect.stringContaining('https://www.sec.gov/') }),
    ]);
    events.length = 0;
    expect(await pass()).toEqual([]);
  });

  it('leaves out what was there before it was made, and says when a late one was filed', async () => {
    const { filings, pass, dir } = setup();
    filings.mockImplementation(async () => feed(entry(1045810, START - MINUTE)));
    expect(await pass()).toEqual([]);
    const later = setup(null, {}, dir);
    later.at.now = START + 14 * 60 * MINUTE;
    later.filings.mockImplementation(async (start) => (start ? feed() : feed(entry(1045810, START + 5 * MINUTE))));
    expect(await later.pass()).toEqual(['NVDA reported earnings, filed Dec 23, 4:05 PM in New York']);
  });

  it('reads on until it meets what it has seen', async () => {
    const { filings, pass } = setup();
    await pass();
    filings.mockClear();
    filings.mockImplementation(async (start) => feed(entry(start === 200 ? 1045810 : 5, start === 300 ? START - 60 * MINUTE : START + 2 * MINUTE + 1)));
    expect(await pass(3)).toEqual(['NVDA reported earnings']);
    expect(filings.mock.calls.map(([start]) => start)).toEqual([0, 100, 200, 300]);
  });

  it('asks SEC only while it takes filings', async () => {
    expect(isFilingTime(Date.parse('2026-12-23T11:01:00Z'))).toBe(true);
    expect(isFilingTime(Date.parse('2026-12-23T10:59:00Z'))).toBe(false);
    expect(isFilingTime(Date.parse('2026-12-24T03:20:00Z'))).toBe(false);
    expect(isFilingTime(Date.parse('2026-12-26T15:00:00Z'))).toBe(false);
    const { filings, pass } = setup();
    await pass(3 * 24 * 60);
    await pass();
    expect(filings).toHaveBeenCalledTimes(1);
  });

  it('tells of a story once, whichever of its symbols are watched', async () => {
    const { news, pass, events, s, at } = setup();
    news.mockImplementation(async () => [
      story(2, START + 40_000, ['NVDA', 'GOOG'], 'Two sign a deal'),
      story(1, START + 30_000, ['BTCUSD'], 'Bitcoin rises'),
      story(3, START - MINUTE, ['NVDA'], 'From before'),
      story(4, START + 40_000, ['NVDA', ...'ABCDEFGH'], 'Ten stocks to watch'),
      story(5, START + 40_000, ['AAPL'], 'Not watched'),
    ]);
    at.now += MINUTE;
    await s.tick();
    expect(events.map((e) => [e.symbol, e.text])).toEqual([
      ['BINANCE:BTCUSDT', 'BTCUSDT: Bitcoin rises'],
      ['NASDAQ:NVDA', 'NVDA, GOOG: Two sign a deal'],
    ]);
    expect(events[0].message).toBe('Wire · https://news.example/1');
    events.length = 0;
    expect(await pass()).toEqual([]);
    expect(news.mock.calls[0][0]).toEqual(['NVDA', 'BTCUSD', 'GOOG', 'GOOGL', 'KO']);
  });

  it('keeps to the words asked for and to its list', async () => {
    const { news, pass, s } = setup(rule({ earnings: false, words: 'buyback, C++' }));
    news.mockImplementation(async () => [story(1, START + 1, ['NVDA'], 'A Buyback, at last'), story(2, START + 1, ['NVDA'], 'Buybacks elsewhere'), story(3, START + 1, ['GOOG'], 'Now in C++')]);
    expect(await pass()).toEqual(['NVDA: A Buyback, at last', 'GOOG: Now in C++']);
    s.save(rule({ list: 'b', earnings: false }));
    await pass();
    expect(news.mock.lastCall![0]).toEqual(['GOOG', 'GOOGL']);
    s.save(rule({ list: 'gone', earnings: false }));
    await pass();
    expect(news.mock.lastCall![0]).toEqual(['GOOG', 'GOOGL']);
  });

  it('goes on with one source when the other fails, and says it wasn’t checked', async () => {
    const { news, filings, pass, s } = setup();
    filings.mockRejectedValue(new Error('down'));
    news.mockImplementation(async () => [story(1, START + 1, ['NVDA'], 'Still told')]);
    expect(await pass()).toEqual(['NVDA: Still told']);
    expect(s.checks()).toEqual([{ id: 'news', kind: 'news', subject: 'Watchlists and holdings', checked: null }]);
    filings.mockResolvedValue(feed(entry(1045810, START + 1)));
    expect(await pass()).toEqual(['NVDA reported earnings']);
    expect(s.checks()[0].checked).toBe(START + 2 * MINUTE);
  });

  it('starts afresh when it is switched on again', async () => {
    const { news, pass, s, at } = setup(rule({ active: false }));
    await pass(30);
    expect(news).not.toHaveBeenCalled();
    news.mockImplementation(async () => [story(1, at.now - MINUTE, ['NVDA'], 'While it was off')]);
    s.save(rule());
    expect(await pass()).toEqual([]);
  });

  it('describes and checks a rule', () => {
    expect(describeNewsAlert(rule({ words: 'buyback, guidance' }))).toBe('Earnings reports and news with “buyback” or “guidance”');
    expect(describeNewsAlert(rule({ earnings: false }))).toBe('Any news');
    expect(parseNewsAlert(rule({ words: ' ' }))).toEqual(rule());
    expect(parseNewsAlert(rule({ earnings: false, news: false }))).toBeNull();
    expect(parseNewsAlert({ ...rule(), list: 3 })).toBeNull();
    expect(hasWord('Über-guidance raised', ['guidance'])).toBe(true);
    expect(['NASDAQ:AAPL', 'BINANCE:ETHUSDT.P', 'BINANCE:ETHBTC', 'INDEX:SPX'].map(newsTicker)).toEqual(['AAPL', 'ETHUSD', null, null]);
  });

  let server: Server | null = null;
  afterEach(() => server?.close());

  it('is read, saved and deleted over HTTP', async () => {
    const handle = createNewsAlertApi(setup(null).s);
    server = createServer((req, res) => void handle(req, res).then((done) => done || res.writeHead(418).end()));
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/news-alert`;
    const put = (body: unknown) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(await (await fetch(url)).json()).toBeNull();
    expect(await (await put(rule())).json()).toEqual(rule());
    expect((await put({})).status).toBe(400);
    expect(await (await fetch(url)).json()).toEqual(rule());
    expect(await (await fetch(url, { method: 'DELETE' })).json()).toBeNull();
    expect((await fetch(url, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${url}/x`)).status).toBe(418);
  });
});
