import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import type { AlertEvent } from '../shared/alerts.ts';
import type { Splits } from '../shared/portfolio.ts';
import { describePortfolioAlert, parsePortfolioAlert, type PortfolioAlert } from '../shared/portfolioAlert.ts';
import type { Trade, TradeCopy } from '../shared/trades.ts';
import { alpacaSplits, createPortfolioAlertApi, PortfolioAlertService } from './portfolioAlert.ts';
import type { PriceListener, PriceSource } from './prices.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// A Friday, 10 am in New York.
const NOW = Date.parse('2026-11-06T15:00:00Z');

const tempDir = () => mkdtempSync(join(tmpdir(), 'tickr-portfolio-alert-'));

const rule = (over: Partial<PortfolioAlert> = {}): PortfolioAlert => ({ lossOver: 500, moveOver: null, active: true, created: 1, ...over });

const buy = (symbol: string, qty: number, price: number, time = NOW - 3 * DAY, id = `${symbol}-${time}`): Trade => ({ id, symbol, side: 'buy', qty, price, time });

class FakeSource implements PriceSource {
  symbols: string[] = [];
  readonly emit: PriceListener;
  constructor(emit: PriceListener) {
    this.emit = emit;
  }
  setSymbols(ids: string[]) {
    this.symbols = ids;
  }
  close() {}
}

class FakeTrades {
  current: TradeCopy;
  private readonly listeners = new Set<(copy: TradeCopy) => void>();
  constructor(trades: Trade[]) {
    this.current = { store: 's', version: 1, trades };
  }
  subscribe(listener: (copy: TradeCopy) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  set(trades: Trade[]) {
    this.current = { ...this.current, version: this.current.version + 1, trades };
    for (const l of this.listeners) {
      l(this.current);
    }
  }
}

function setup(trades: Trade[], saved?: PortfolioAlert, splits: ((symbols: string[]) => Promise<Splits>) | null = null) {
  const dir = tempDir();
  if (saved) {
    writeFileSync(join(dir, 'portfolio-alert.json'), JSON.stringify(saved));
  }
  const sources: Record<string, FakeSource> = {};
  const events: AlertEvent[] = [];
  const store = new FakeTrades(trades);
  const s = new PortfolioAlertService({
    dataDir: dir,
    sources: {
      crypto: (onPrice) => (sources.crypto = new FakeSource(onPrice)),
      us: (onPrice) => (sources.us = new FakeSource(onPrice)),
    },
    trades: store,
    splits,
    onEvent: (e) => events.push(e),
  });
  const quote = (symbol: string, price: number, change: number, time?: number) =>
    sources[symbol.startsWith('BINANCE:') ? 'crypto' : 'us'].emit(symbol, price, { price, change, time });
  return { s, sources, events, store, quote, dir };
}

describe('portfolio alerts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("fires once when the day's loss reaches the amount, and again only after it has eased back under 80% of it", () => {
    const { s, events, quote } = setup([buy('NASDAQ:AAPL', 100, 150)]);
    s.save(rule({ lossOver: 500, message: 'Bad day' }));
    quote('NASDAQ:AAPL', 200, -4, NOW);
    expect(events).toEqual([]);
    quote('NASDAQ:AAPL', 200, -5, NOW);
    expect(events).toEqual([
      { alertId: 'portfolio', symbol: '', text: 'Portfolio down $500 today (−2.4%)', price: 20_000, time: NOW, message: 'Bad day' },
    ]);
    quote('NASDAQ:AAPL', 199, -6, NOW);
    quote('NASDAQ:AAPL', 200.5, -4.5, NOW);
    quote('NASDAQ:AAPL', 200, -5, NOW);
    expect(events).toHaveLength(1);
    quote('NASDAQ:AAPL', 202, -3, NOW);
    quote('NASDAQ:AAPL', 200, -5, NOW);
    expect(events).toHaveLength(2);
  });

  it('counts the trades of a deleted portfolio in the first one, so a sale there closes what is held', () => {
    const trade = buy('NASDAQ:AAPL', 200, 150);
    const { s, events, quote, store } = setup([]);
    s.save(rule({ lossOver: 500 }));
    store.set([trade, { ...trade, id: 'sold', side: 'sell', qty: 100, time: trade.time + 1, portfolio: 'gone' }]);
    quote('NASDAQ:AAPL', 200, -5, NOW);
    expect(events.map((e) => e.text)).toEqual(['Portfolio down $500 today (−2.4%)']);
  });

  it('fires at once for a rule saved while the loss already stands past its amount, with the text as the message', () => {
    const { s, events, quote } = setup([buy('NASDAQ:AAPL', 100, 150)]);
    s.save(rule({ lossOver: 10_000 }));
    quote('NASDAQ:AAPL', 200, -12, NOW);
    expect(events).toEqual([]);
    s.save(rule({ lossOver: 1000 }));
    expect(events.map((e) => [e.text, e.message])).toEqual([['Portfolio down $1,200 today (−5.7%)', 'Portfolio down $1,200 today (−5.7%)']]);
  });

  it('only records where things stand after a start, and says nothing until a condition starts to hold afresh', () => {
    const { events, quote } = setup([buy('NASDAQ:AAPL', 100, 150), buy('BINANCE:BTCUSDT', 1, 50_000)], rule({ lossOver: 500 }));
    quote('NASDAQ:AAPL', 200, -5, NOW);
    quote('BINANCE:BTCUSDT', 48_000, -2000);
    quote('NASDAQ:AAPL', 200, -6, NOW);
    expect(events).toEqual([]);
    quote('BINANCE:BTCUSDT', 49_900, -100);
    expect(events).toEqual([]);
    quote('NASDAQ:AAPL', 200, -1, NOW);
    quote('BINANCE:BTCUSDT', 49_000, -1000);
    expect(events.map((e) => e.text)).toEqual(['Portfolio down $1,100 today (−1.6%)']);
  });

  it('waits for the held symbols to answer before judging a new rule, but no longer than the settle time', () => {
    const { s, events, quote } = setup([buy('NASDAQ:AAPL', 100, 150), buy('NASDAQ:NVDA', 10, 100)]);
    s.save(rule({ lossOver: 500 }));
    quote('NASDAQ:AAPL', 200, -6, NOW);
    expect(events).toEqual([]);
    vi.advanceTimersByTime(30_000);
    expect(events.map((e) => e.text)).toEqual(['Portfolio down $600 today (−2.8%)']);
  });

  it('reports a holding that moves past the percentage, down or up', () => {
    const { s, events, quote } = setup([buy('NASDAQ:NVDA', 10, 100), buy('NASDAQ:AAPL', 100, 150)]);
    s.save(rule({ lossOver: null, moveOver: 5 }));
    quote('NASDAQ:AAPL', 200, -1, NOW);
    quote('NASDAQ:NVDA', 188, -8, NOW);
    expect(events).toEqual([]);
    quote('NASDAQ:NVDA', 180, -16, NOW);
    expect(events).toEqual([
      { alertId: 'portfolio', symbol: 'NASDAQ:NVDA', text: 'NVDA −8.2% today (−$160)', price: 180, time: NOW, message: 'NVDA −8.2% today (−$160)' },
    ]);
    quote('NASDAQ:NVDA', 178, -18, NOW);
    expect(events).toHaveLength(1);
    quote('NASDAQ:NVDA', 196, 0, NOW);
    quote('NASDAQ:NVDA', 216, 20, NOW);
    expect(events.map((e) => [e.symbol, e.text, e.price])).toEqual([
      ['NASDAQ:NVDA', 'NVDA −8.2% today (−$160)', 180],
      ['NASDAQ:NVDA', 'NVDA +10.2% today (+$200)', 216],
    ]);
  });

  it('counts shares bought today from their purchase price', () => {
    const { s, events, quote } = setup([buy('NASDAQ:AAPL', 10, 100, NOW - HOUR)]);
    s.save(rule({ lossOver: 150 }));
    quote('NASDAQ:AAPL', 90, -20, NOW);
    expect(events).toEqual([]);
    quote('NASDAQ:AAPL', 80, -30, NOW);
    expect(events.map((e) => e.text)).toEqual(['Portfolio down $200 today (−20.0%)']);
  });

  it("counts a crypto quote, which has no session, over the ticker's 24 hours", () => {
    const { s, events, quote } = setup([buy('BINANCE:BTCUSDT', 1, 50_000, NOW - 3 * DAY), buy('BINANCE:ETHUSDT', 10, 3000, NOW - 2 * HOUR)]);
    s.save(rule({ lossOver: 1500 }));
    quote('BINANCE:ETHUSDT', 2950, -300);
    quote('BINANCE:BTCUSDT', 48_000, -2000);
    expect(events.map((e) => [e.text, e.price])).toEqual([['Portfolio down $2,500 today (−3.1%)', 77_500]]);
  });

  it('counts a holding in today’s shares once the splits are known', async () => {
    const splits = async (symbols: string[]): Promise<Splits> => new Map(symbols.map((s) => [s, s === 'NASDAQ:NVDA' ? [{ date: '2024-06-10', ratio: 10 }] : []]));
    const { s, events, quote } = setup([buy('NASDAQ:NVDA', 10, 1000, Date.parse('2024-01-05T15:00:00Z'))], undefined, splits);
    s.save(rule({ lossOver: 500 }));
    quote('NASDAQ:NVDA', 90, -10, NOW);
    expect(events).toEqual([]);
    await s.start();
    expect(events.map((e) => [e.text, e.price])).toEqual([['Portfolio down $1,000 today (−10.0%)', 9000]]);
    s.close();
  });

  it('watches the held symbols in their markets only while a rule exists, and follows the trades', () => {
    const { s, sources, store } = setup([buy('NASDAQ:AAPL', 1, 1), buy('BINANCE:BTCUSDT', 1, 1)]);
    expect(sources.us.symbols).toEqual([]);
    s.save(rule({ active: false }));
    expect(sources.us.symbols).toEqual(['NASDAQ:AAPL']);
    expect(sources.crypto.symbols).toEqual(['BINANCE:BTCUSDT']);
    store.set([buy('BINANCE:BTCUSDT', 1, 1), buy('NASDAQ:MSFT', 2, 2)]);
    expect(sources.us.symbols).toEqual(['NASDAQ:MSFT']);
    s.remove();
    expect(sources.us.symbols).toEqual([]);
    expect(sources.crypto.symbols).toEqual([]);
  });

  it('does nothing while the rule is paused', () => {
    const { s, events, quote } = setup([buy('NASDAQ:AAPL', 100, 150)]);
    s.save(rule({ lossOver: 500, active: false }));
    quote('NASDAQ:AAPL', 200, -6, NOW);
    expect(events).toEqual([]);
    s.save(rule({ lossOver: 500, active: true }));
    expect(events).toHaveLength(1);
  });

  it('keeps the rule across a restart and sets an unreadable one aside', () => {
    const { s, dir } = setup([], rule({ lossOver: 250, moveOver: 3 }));
    expect(s.current()).toEqual(rule({ lossOver: 250, moveOver: 3 }));
    writeFileSync(join(dir, 'portfolio-alert.json'), JSON.stringify({ lossOver: -1 }));
    const next = setup([], undefined);
    writeFileSync(join(next.dir, 'portfolio-alert.json'), JSON.stringify({ lossOver: -1 }));
    const broken = new PortfolioAlertService({ dataDir: next.dir, sources: {}, trades: new FakeTrades([]), splits: null, onEvent: () => {} });
    expect(broken.current()).toBeNull();
    expect(readdirSync(next.dir).some((f) => f.startsWith('portfolio-alert.json.invalid-'))).toBe(true);
  });

  it('maps Alpaca’s split records onto the symbols asked for', async () => {
    const client = {
      actionsMany: async (tickers: string[]) =>
        tickers.map((t) =>
          t === 'NVDA'
            ? ({ status: 'fulfilled', value: { dividends: [], splits: [{ d: '2024-06-10', from: 1, to: 10 }] } } as const)
            : ({ status: 'rejected', reason: new Error('nope') } as const),
        ),
    };
    const splits = await alpacaSplits(client as never)(['NASDAQ:NVDA', 'NASDAQ:AAPL']);
    expect([...splits]).toEqual([['NASDAQ:NVDA', [{ date: '2024-06-10', ratio: 10 }]]]);
  });
});

describe('portfolio alert rules', () => {
  it('accepts a rule with at least one threshold above zero', () => {
    expect(parsePortfolioAlert(rule())).toEqual(rule());
    expect(parsePortfolioAlert(rule({ lossOver: null, moveOver: 2.5, message: 'Ouch' }))).toEqual(rule({ lossOver: null, moveOver: 2.5, message: 'Ouch' }));
    expect(parsePortfolioAlert(rule({ message: '' }))).toEqual(rule());
    expect(parsePortfolioAlert(rule({ lossOver: null, moveOver: null }))).toBeNull();
    expect(parsePortfolioAlert(rule({ lossOver: -5 }))).toBeNull();
    expect(parsePortfolioAlert(rule({ lossOver: 0 }))).toBeNull();
    expect(parsePortfolioAlert(rule({ moveOver: Infinity }))).toBeNull();
    expect(parsePortfolioAlert(rule({ lossOver: '500' as never }))).toBeNull();
    expect(parsePortfolioAlert(rule({ lossOver: undefined as never }))).toBeNull();
    expect(parsePortfolioAlert(rule({ active: 1 as never }))).toBeNull();
    expect(parsePortfolioAlert(rule({ message: 'x'.repeat(501) }))).toBeNull();
    expect(parsePortfolioAlert(null)).toBeNull();
    expect(parsePortfolioAlert([])).toBeNull();
  });

  it('describes the rule as the panel shows it', () => {
    expect(describePortfolioAlert(rule({ lossOver: 500, moveOver: 5 }))).toBe('Day loss over $500 · any holding ±5%');
    expect(describePortfolioAlert(rule({ lossOver: 1250.4, moveOver: null }))).toBe('Day loss over $1,250');
    expect(describePortfolioAlert(rule({ lossOver: null, moveOver: 7.5 }))).toBe('any holding ±7.5%');
  });
});

describe('portfolio alert API', () => {
  let server: Server | null = null;
  afterEach(() => server?.close());

  async function start() {
    const { s } = setup([]);
    const handle = createPortfolioAlertApi(s);
    server = createServer((req, res) => {
      void handle(req, res).then((handled) => {
        if (!handled) {
          res.writeHead(418).end();
        }
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/portfolio-alert`;
  }

  const put = (url: string, body: unknown) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('answers the rule or null, saves a valid one, refuses an invalid one and deletes', async () => {
    const url = await start();
    expect(await (await fetch(url)).json()).toBeNull();
    const saved = await put(url, rule({ moveOver: 4 }));
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual(rule({ moveOver: 4 }));
    expect(await (await fetch(url)).json()).toEqual(rule({ moveOver: 4 }));
    expect((await put(url, rule({ lossOver: null, moveOver: null }))).status).toBe(400);
    expect((await fetch(url, { method: 'PUT', body: '{' })).status).toBe(400);
    expect(await (await fetch(url)).json()).toEqual(rule({ moveOver: 4 }));
    expect((await fetch(url, { method: 'DELETE' })).status).toBe(200);
    expect(await (await fetch(url)).json()).toBeNull();
    expect((await fetch(url, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${url}/x`)).status).toBe(418);
  });
});
