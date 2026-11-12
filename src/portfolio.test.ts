import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Candle } from './data/types';
import { changeSince, closeBefore, rangeBase, rangeOpen, feesOf, heldBefore, history, holdingsOf, inTodaysShares, ledgerProblems, loadTrades, lotsOf, putTrade, rangeResult, realisedOf, removeTrade, tradeMarks, valuate, type HistoryPoint, type Trade } from './portfolio';

const DAY = 86_400_000;
const D0 = Date.UTC(2026, 9, 1);
const trade = (id: string, side: Trade['side'], qty: number, price: number, day: number, symbol = 'NASDAQ:AAPL'): Trade => ({
  id,
  symbol,
  side,
  qty,
  price,
  time: D0 + day * DAY + 15 * 3_600_000,
});
const close = (day: number, c: number): Candle => ({ time: D0 + day * DAY, open: c, high: c, low: c, close: c, volume: 0 });

let storage: Map<string, string>;
beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('portfolio', () => {
  it('works out holdings from trades in date order, whatever order they were entered in', () => {
    const trades = [trade('c', 'sell', 15, 200, 5), trade('a', 'buy', 10, 150, 0), trade('b', 'buy', 30, 190, 2)];
    // First in, first out: the sale closes all 10 bought at 150 and 5 of those at 190.
    expect(holdingsOf(trades)).toEqual([{ symbol: 'NASDAQ:AAPL', qty: 25, cost: 190 }]);
    expect(holdingsOf([...trades, trade('d', 'sell', 99, 210, 6)])).toEqual([]);
    expect(holdingsOf([trade('x', 'sell', 1, 10, 0)])).toEqual([]);
    expect(heldBefore(trades, 'NASDAQ:AAPL', D0 + 3 * DAY)).toBe(40);
    expect(heldBefore(trades, 'NASDAQ:AAPL', D0 + 3 * DAY, 'b')).toBe(10);
  });

  it("closes the oldest shares first and books each sale's gain, as a broker does", () => {
    // Bloom Energy as a broker recorded it: two lots on 8 Oct, one on 15 Oct, a sale that day reported at −322.87.
    const be = (id: string, side: Trade['side'], qty: number, price: number, day: number) => trade(id, side, qty, price, day, 'NYSE:BE');
    const trades = [be('a', 'buy', 2, 271.73, 7), be('b', 'buy', 5, 271.4, 7), be('c', 'buy', 7, 224.47, 14), be('d', 'sell', 7, 225.37, 14), be('e', 'buy', 3, 193.8, 22)];
    const [h] = holdingsOf(trades);
    expect(h.qty).toBe(10);
    expect(h.cost).toBeCloseTo(215.27, 2);
    expect(realisedOf(trades).get('d')).toBeCloseTo(-322.87, 2);
    // Fractional leftovers a broker sweeps away close the position rather than lingering as dust.
    const dust = [trade('x', 'buy', 127.165, 25, 0), trade('y', 'sell', 127.164999, 25, 1), trade('z', 'sell', 0.000001, 25, 2)];
    expect(holdingsOf(dust)).toEqual([]);
  });

  it('keeps fees out of the cost and the realised gain, and in the money put in', () => {
    const buy = { ...trade('a', 'buy', 3, 193.8, 0, 'NYSE:BE'), fee: 1.5 };
    const sell = { ...trade('b', 'sell', 3, 200, 1, 'NYSE:BE'), fee: 1.5 };
    expect(holdingsOf([buy])[0].cost).toBeCloseTo(193.8, 6);
    expect(realisedOf([buy, sell]).get('b')).toBeCloseTo(3 * (200 - 193.8), 6);
    expect(feesOf([buy, sell])).toBe(3);
    const [day0, day1] = history([buy, sell], new Map(), D0 + DAY + 1);
    expect(day0.invested).toBeCloseTo(582.9, 6);
    expect(day1.invested).toBeCloseTo(582.9 - 598.5, 6);
  });

  it('edits and deletes trades by id', () => {
    const trades = [trade('a', 'buy', 10, 150, 0)];
    expect(putTrade(trades, { ...trades[0], qty: 12 })).toEqual([{ ...trades[0], qty: 12 }]);
    expect(putTrade(trades, trade('b', 'buy', 1, 1, 1))).toHaveLength(2);
    expect(removeTrade(trades, 'a')).toEqual([]);
  });

  it('turns holdings saved before trades had dates into opening purchases, once', () => {
    storage.set('tickr:portfolio:v1', JSON.stringify([{ symbol: 'NASDAQ:AAPL', qty: 10, cost: 150 }, { symbol: 'X', qty: -1, cost: 1 }]));
    const now = Date.UTC(2026, 9, 25, 9);
    const trades = loadTrades(now);
    expect(trades).toEqual([
      { id: 'open-NASDAQ:AAPL', symbol: 'NASDAQ:AAPL', side: 'buy', qty: 10, price: 150, time: new Date(now).setHours(12, 0, 0, 0) },
    ]);
    storage.set('tickr:portfolio:v1', '[]');
    expect(loadTrades(now)).toEqual(trades);
  });

  it('values holdings at their latest prices', () => {
    const v = valuate(holdingsOf([trade('a', 'buy', 10, 150, 0)]), () => ({ price: 200, change: 2 }));
    expect(v).toMatchObject({ value: 2_000, cost: 1_500, gain: 500, today: 20 });
  });

  it("counts the day's change from the purchase price for shares bought that session", () => {
    // Bloom Energy: 7 held from 15 Oct, 3 more bought on Friday 23 Oct at 193.80; it closed at 193.30, down 24.47.
    const be = (id: string, qty: number, price: number, day: number) => trade(id, 'buy', qty, price, day, 'NYSE:BE');
    const trades = [be('a', 7, 224.47, 14), be('b', 3, 193.8, 22)];
    const friday = Date.UTC(2026, 9, 23, 20);
    const v = valuate(holdingsOf(trades), () => ({ price: 193.3, change: -24.47, time: friday }), lotsOf(trades), friday);
    expect(v.today).toBeCloseTo(7 * -24.47 + 3 * (193.3 - 193.8), 6);
    // Without the lots, every share counts as held since the previous close.
    expect(valuate(holdingsOf(trades), () => ({ price: 193.3, change: -24.47 })).today).toBeCloseTo(10 * -24.47, 6);
  });

  it('charts the value at each day’s close against the money put in', () => {
    const trades = [trade('a', 'buy', 10, 100, 0), trade('b', 'buy', 1, 1_000, 2, 'BINANCE:BTCUSDT'), trade('c', 'sell', 5, 130, 3)];
    const closes = new Map([
      ['NASDAQ:AAPL', [close(0, 110), close(1, 120), close(3, 140)]],
      ['BINANCE:BTCUSDT', [close(2, 1_100), close(3, 900)]],
    ]);
    const points = history(trades, closes, D0 + 4 * DAY + 1);
    expect(points.map((p) => p.value)).toEqual([1_100, 1_200, 1_200 + 1_100, 700 + 900, 700 + 900]);
    expect(points.map((p) => p.invested)).toEqual([1_000, 1_000, 2_000, 2_000 - 650, 1_350]);
    expect(points[0].t).toBe(D0);
    expect(points[2].flows).toEqual([{ symbol: 'BINANCE:BTCUSDT', side: 'buy', amount: 1_000 }]);
    expect(points[3].flows).toEqual([{ symbol: 'NASDAQ:AAPL', side: 'sell', amount: 650 }]);
    expect(points[1].flows).toBeUndefined();
    expect(history([], closes)).toEqual([]);
  });

  it('charts a recent stretch hour by hour, starting from what was already held', () => {
    const HOUR = 3_600_000;
    const now = D0 + 10 * DAY + 3 * HOUR + 1;
    const trades = [trade('a', 'buy', 10, 100, 0), trade('b', 'buy', 5, 120, 9)];
    const hourly = (h: number, c: number): Candle => ({ time: D0 + 10 * DAY + h * HOUR, open: c, high: c, low: c, close: c, volume: 0 });
    const closes = new Map([['NASDAQ:AAPL', [close(9, 118), hourly(0, 121), hourly(2, 125)]]]);
    const points = history(trades, closes, now, HOUR, now - 4 * HOUR);
    expect(points.map((p) => p.t)).toEqual([-1, 0, 1, 2, 3].map((h) => D0 + 10 * DAY + h * HOUR));
    expect(points.map((p) => p.value)).toEqual([15 * 118, 15 * 121, 15 * 121, 15 * 125, 15 * 125]);
    expect(points.map((p) => p.invested)).toEqual([1_600, 1_600, 1_600, 1_600, 1_600]);
    expect(points.every((p) => p.flows === undefined)).toBe(true);
  });

  it('replays the same money into a benchmark, bought and sold at its close on each trade’s day', () => {
    const trades = [trade('a', 'buy', 10, 100, 0), trade('b', 'buy', 5, 120, 2), trade('c', 'sell', 5, 130, 3)];
    const closes = new Map([
      ['NASDAQ:AAPL', [close(0, 110), close(1, 120), close(2, 120), close(3, 140)]],
      ['NASDAQ:QQQ', [close(0, 50), close(1, 55), close(2, 60), close(3, 65)]],
    ]);
    const points = history(trades, closes, D0 + 3 * DAY + 1, DAY, -Infinity, new Map([['NASDAQ:QQQ', 70]]), 'NASDAQ:QQQ');
    expect(points.map((p) => p.benchmark)).toEqual([20 * 50, 20 * 55, 30 * 60, 20 * 70]);
  });

  it('keeps the benchmark’s worth across a recent stretch charted hour by hour', () => {
    const HOUR = 3_600_000;
    const now = D0 + 10 * DAY + 2 * HOUR + 1;
    const hourly = (h: number, c: number): Candle => ({ time: D0 + 10 * DAY + h * HOUR, open: c, high: c, low: c, close: c, volume: 0 });
    const closes = new Map([
      ['NASDAQ:AAPL', [close(0, 100), hourly(0, 121)]],
      ['NASDAQ:QQQ', [close(0, 50), close(9, 58), hourly(0, 60), hourly(2, 62)]],
    ]);
    const points = history([trade('a', 'buy', 10, 100, 0)], closes, now, HOUR, now - 2 * HOUR, new Map(), 'NASDAQ:QQQ');
    expect(points.map((p) => p.benchmark)).toEqual([20 * 60, 20 * 60, 20 * 62]);
  });

  it('gives no benchmark worth when a trade is older than the benchmark’s prices, or none was asked for', () => {
    const trades = [trade('a', 'buy', 10, 100, 0), trade('b', 'buy', 5, 120, 2)];
    const closes = new Map([['NASDAQ:AAPL', [close(0, 110)]], ['NASDAQ:QQQ', [close(1, 55), close(2, 60)]]]);
    expect(history(trades, closes, D0 + 2 * DAY + 1, DAY, -Infinity, new Map(), 'NASDAQ:QQQ').every((p) => p.benchmark === undefined)).toBe(true);
    expect(history(trades, closes, D0 + 2 * DAY + 1).every((p) => !('benchmark' in p))).toBe(true);
  });

  it('marks a symbol\'s trades in time order, with the gain each sale realised', () => {
    const trades: Trade[] = [
      { id: 's', symbol: 'AAA', side: 'sell', qty: 4, price: 150, time: 3_000 },
      { id: 'b', symbol: 'AAA', side: 'buy', qty: 10, price: 100, time: 1_000 },
      { id: 'o', symbol: 'BBB', side: 'buy', qty: 1, price: 5, time: 2_000 },
      { id: 'l', symbol: 'AAA', side: 'sell', qty: 2, price: 90, time: 4_000 },
    ];
    const marks = tradeMarks(trades, 'AAA');
    expect(marks.map((m) => [m.time, m.side])).toEqual([[1_000, 'buy'], [3_000, 'sell'], [4_000, 'sell']]);
    expect(marks[0].lines[0]).toMatch(/^Bought 10 · /);
    expect(marks[0].lines[1]).toBe('$100.00');
    expect(marks[1].lines[1]).toBe('$150.00 · gain +$200.00 (+50.0%)');
    expect(marks[2].lines[1]).toBe('$90.00 · gain −$20.00 (−10.0%)');
  });

  it('ends on the latest prices, so the chart and the figures above it agree', () => {
    const trades: Trade[] = [{ id: 'a', symbol: 'NASDAQ:AAA', side: 'buy', qty: 10, price: 100, time: D0 }];
    const closes = new Map([['NASDAQ:AAA', [100, 110].map((close, i): Candle => ({ time: D0 + i * DAY, open: close, high: close, low: close, close, volume: 1 }))]]);
    const points = history(trades, closes, D0 + 2 * DAY, DAY, -Infinity, new Map([['NASDAQ:AAA', 125]]));
    expect(points[1].value).toBe(1100);
    expect(points.at(-1)!.value).toBe(1250);
  });

  describe('change over a period', () => {
    const lots = [{ qty: 10, price: 100, time: D0 }, { qty: 5, price: 120, time: D0 + 9 * DAY }];
    const closes = [100, 110, 115].map((close, i): Candle => ({ time: D0 + i * 4 * DAY, open: close, high: close, low: close, close, volume: 1 }));

    it('counts shares held from the start against that close, and newer ones from their price', () => {
      expect(changeSince(lots, 130, D0 + 7 * DAY, 110)).toBe(10 * 20 + 5 * 10);
    });

    it('makes the week’s change the same figure as the week’s chart', () => {
      const HOUR = 3_600_000;
      const now = Date.UTC(2026, 9, 30, 15, 20);
      const from = now - 7 * DAY;
      const hourly: Candle[] = [];
      for (let t = from - 40 * HOUR, i = 0; t <= now; t += HOUR, i++) {
        const close = 100 + (i % 17);
        hourly.push({ time: Math.floor(t / HOUR) * HOUR, open: close, high: close, low: close, close, volume: 1 });
      }
      const trades: Trade[] = [
        { id: 'old', symbol: 'X', side: 'buy', qty: 10, price: 90, time: from - 30 * DAY },
        { id: 'new', symbol: 'X', side: 'buy', qty: 5, price: 104, time: from + 2 * DAY },
      ];
      const points = history(trades, new Map([['X', hourly]]), now, HOUR, from - HOUR, new Map([['X', 120]]));
      const base = rangeBase(hourly, [], from, HOUR)!;
      const gain = changeSince(lotsOf(trades).get('X')!, 120, rangeOpen(from, HOUR), base);
      expect(gain).toBeCloseTo(rangeResult(points.filter((p) => p.t >= from - HOUR)).market, 9);
    });

    it('takes the close on or before a moment', () => {
      expect(closeBefore(closes, D0 + 5 * DAY)).toBe(110);
      expect(closeBefore(closes, D0 - DAY)).toBeUndefined();
    });
  });

  describe('a range’s result', () => {
    const point = (value: number, invested: number, flows?: HistoryPoint['flows']): HistoryPoint => ({ t: 0, value, invested, ...(flows ? { flows } : {}) });
    const buy = (amount: number) => [{ symbol: 'NASDAQ:AAA', side: 'buy' as const, amount }];

    it('counts the first day when the range starts from nothing', () => {
      const points = [point(488, 519, buy(519)), point(1000, 1200, buy(681)), point(900, 1200)];
      expect(rangeResult(points)).toEqual({ market: -300, into: 1200, out: 0 });
    });

    it('starts from what was held when the range opens mid-way', () => {
      const points = [point(1000, 1000), point(1100, 1000), point(1400, 1200, buy(200))];
      expect(rangeResult(points)).toEqual({ market: 200, into: 200, out: 0 });
    });
  });

  describe('splits', () => {
    const at = (date: string) => Date.parse(`${date}T12:00:00Z`);
    const buy = (id: string, qty: number, price: number, date: string): Trade => ({ id, symbol: 'NASDAQ:AAPL', side: 'buy', qty, price, time: at(date) });
    const sell = (id: string, qty: number, price: number, date: string): Trade => ({ ...buy(id, qty, price, date), side: 'sell' });
    const fourForOne = new Map([['NASDAQ:AAPL', [{ date: '2020-08-31', ratio: 4 }]]]);

    it('states a holding from before a split in today’s shares, at the same total cost', () => {
      expect(holdingsOf(inTodaysShares([buy('a', 10, 1000, '2020-01-02')], fourForOne))).toEqual([{ symbol: 'NASDAQ:AAPL', qty: 40, cost: 250 }]);
    });

    it('dates a trade by New York’s day, so one logged that evening stays before the split', () => {
      const evening = Date.parse('2020-08-31T02:00:00Z');
      const [t] = inTodaysShares([{ ...buy('a', 1, 200, '2020-08-30'), time: evening }], fourForOne);
      expect(t.qty).toBe(4);
    });

    it('leaves trades on or after the split, and other symbols, as recorded', () => {
      const trades = [buy('a', 1, 200, '2020-08-31'), buy('b', 1, 200, '2021-01-04'), { ...buy('c', 1, 200, '2020-01-02'), symbol: 'NASDAQ:MSFT' }];
      expect(inTodaysShares(trades, fourForOne)).toEqual(trades);
    });

    it('books a sale after a split against the shares it became', () => {
      const trades = [buy('a', 10, 1000, '2020-01-02'), sell('s', 8, 300, '2020-09-15')];
      const adjusted = inTodaysShares(trades, fourForOne);
      expect(realisedOf(adjusted).get('s')).toBeCloseTo(400);
      expect(holdingsOf(adjusted)).toEqual([{ symbol: 'NASDAQ:AAPL', qty: 32, cost: 250 }]);
    });

    it('applies a reverse split and several splits in turn', () => {
      const splits = new Map([['NASDAQ:AAPL', [{ date: '2019-01-02', ratio: 2 }, { date: '2021-01-04', ratio: 0.1 }]]]);
      expect(inTodaysShares([buy('a', 100, 10, '2018-06-01')], splits)[0]).toMatchObject({ qty: 20, price: 50 });
    });

    it('keeps the recorded numbers in a mark, and the gain from today’s shares', () => {
      const trades = [buy('a', 10, 1000, '2020-01-02'), sell('s', 8, 300, '2020-09-15')];
      const [, sold] = tradeMarks(trades, 'NASDAQ:AAPL', inTodaysShares(trades, fourForOne));
      expect(sold.lines[0]).toMatch(/^Sold 8 · /);
      expect(sold.lines[1]).toBe('$300.00 · gain +$400.00 (+20.0%)');
    });
  });

  it('counts a sale of more than was held only on what was held', () => {
    const trades: Trade[] = [
      { id: 'b', symbol: 'NASDAQ:AAA', side: 'buy', qty: 10, price: 100, time: D0 },
      { id: 's', symbol: 'NASDAQ:AAA', side: 'sell', qty: 15, price: 150, time: D0 + DAY },
    ];
    expect(realisedOf(trades).get('s')).toBe(500);
  });

  describe('ledger checks', () => {
    it('finds every sale left short, not just the first', () => {
      const noon = (date: string) => new Date(`${date}T12:00:00`).getTime();
      const sold = (id: string, qty: number, date: string): Trade => ({ id, symbol: 'NASDAQ:AAA', side: 'sell', qty, price: 100, time: noon(date) });
      expect(ledgerProblems([sold('one', 1, '2026-01-05'), sold('two', 1, '2026-02-05')]).map((t) => t.id)).toEqual(['one', 'two']);
    });

    const noon = (date: string) => new Date(`${date}T12:00:00`).getTime();
    const buy = (id: string, qty: number, date: string, time = noon(date)): Trade => ({ id, symbol: 'NASDAQ:AAPL', side: 'buy', qty, price: 100, time });
    const sell = (id: string, qty: number, date: string, time = noon(date)): Trade => ({ ...buy(id, qty, date, time), side: 'sell', price: 150 });

    it('finds no problem in a ledger that holds together', () => {
      expect(ledgerProblems([buy('b', 10, '2026-01-05'), sell('s', 10, '2026-02-05')])).toEqual([]);
    });

    it('finds the sale left short when its purchase moves after it, is cut or goes', () => {
      const sold = sell('s', 10, '2026-02-05');
      expect(ledgerProblems([buy('b', 10, '2026-02-10'), sold])[0]?.id).toBe('s');
      expect(ledgerProblems([buy('b', 4, '2026-01-05'), sold])[0]?.id).toBe('s');
      expect(ledgerProblems([sold])[0]?.id).toBe('s');
    });

    it('finds a later sale left short by a sale dated before it', () => {
      const trades = [buy('b', 10, '2026-01-05'), sell('early', 5, '2026-02-01'), sell('late', 10, '2026-03-01')];
      expect(ledgerProblems(trades)[0]?.id).toBe('late');
    });

    it('counts a purchase on the day of a sale, whatever time each was logged at', () => {
      const bought = buy('b', 10, '2026-01-05', new Date('2026-01-05T15:00:00').getTime());
      const sold = sell('s', 10, '2026-01-05');
      expect(ledgerProblems([bought, sold])).toEqual([]);
      expect(heldBefore([bought], 'NASDAQ:AAPL', sold.time)).toBe(10);
      expect(realisedOf([bought, sold]).get('s')).toBe(500);
    });

    it('leaves first-in-first-out gains alone when a day holds both', () => {
      const trades = [buy('old', 10, '2026-01-05'), sell('s', 5, '2026-02-05'), { ...buy('new', 5, '2026-02-05'), price: 140 }];
      expect(realisedOf(trades).get('s')).toBe(250);
      expect(holdingsOf(trades)).toEqual([{ symbol: 'NASDAQ:AAPL', qty: 10, cost: 120 }]);
    });
  });
});
