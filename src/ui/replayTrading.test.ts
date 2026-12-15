// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newAccount, onPrice, placeOrder, type OrderInput } from '../../shared/paper';
import type { Candle } from '../data/types';
import { ReplayTrading, fillAlong } from './replayTrading';

const bar = (time: number, open: number, high: number, low: number, close: number): Candle => ({ time, open, high, low, close, volume: 1 });
const SYMBOL = 'REPLAY:X';

describe('orders along a replayed bar', () => {
  const setup = (...orders: Partial<OrderInput>[]) => {
    const acct = newAccount();
    let id = 0;
    for (const o of orders) {
      placeOrder(acct, { symbol: SYMBOL, side: 'buy', type: 'limit', qty: 1, ...o }, `o${id++}`, 0, () => 100);
      onPrice(acct, SYMBOL, 100, 0, () => `m${id++}`);
    }
    return { acct, fills: (b: Candle) => fillAlong(acct, b, () => `f${id++}`).map((f) => [f.side, f.price]) };
  };

  it('fill at their own price, in the order the bar’s path reaches them', () => {
    // 100 → 103 → 94 → 96: the stop at 102 comes first, then the limits from the top down.
    const { fills } = setup({ price: 95 }, { price: 98 }, { type: 'stop', price: 102 });
    expect(fills(bar(1, 100, 103, 94, 96))).toEqual([['buy', 102], ['buy', 98], ['buy', 95]]);
  });

  it('fill at the open when the bar gaps past them', () => {
    expect(setup({ price: 95 }).fills(bar(1, 90, 92, 89, 91))).toEqual([['buy', 90]]);
  });

  it('let one bar enter and then take one exit, which cancels the other', () => {
    const { acct, fills } = setup({ price: 98, takeProfit: 101, stopLoss: 96 });
    // 100 → 97 → 102 → 101.5 never reaches the stop; the target closes the trade.
    expect(fills(bar(1, 100, 102, 97, 101.5))).toEqual([['buy', 98], ['sell', 101]]);
    expect(acct.orders).toEqual([]);
    expect(acct.cash).toBe(100_003);
  });
});

describe('trading in a replay', () => {
  afterEach(() => vi.unstubAllGlobals());

  function setup() {
    const el = document.createElement('div');
    let last = bar(0, 99, 101, 98, 100);
    const chart = { lastCandle: () => last, setTradeLines: vi.fn(), setTradeMarks: vi.fn() };
    const toast = vi.fn();
    const trading = new ReplayTrading(el, chart, toast);
    trading.start();
    const set = (name: string, value: string) => {
      const field = el.querySelector<HTMLInputElement>(`[name=${name}]`)!;
      field.value = value;
      field.dispatchEvent(new Event('change'));
    };
    const press = (selector: string) => el.querySelector<HTMLElement>(selector)!.click();
    const play = (b: Candle) => trading.bar((last = b));
    const says = (selector: string) => el.querySelector(selector)!.textContent;
    return { chart, toast, trading, set, press, play, says };
  }

  it('buys at the price shown, follows the profit bar by bar, and closes', () => {
    const { chart, toast, trading, set, press, play, says } = setup();
    set('qty', '2');
    press('[data-side=buy]');
    expect(says('.rp-position')).toContain('Long 2 at 100');
    play(bar(1, 100, 106, 99, 105));
    expect(says('.rp-position')).toContain('Open +10.00');
    press('[data-act=close]');
    expect(says('.rp-position')).toBe('No positionRealized +10.00');
    expect(chart.setTradeMarks.mock.lastCall![0]).toMatchObject([{ side: 'buy', time: 0 }, { side: 'sell', time: 1 }]);
    trading.stop();
    expect(toast).toHaveBeenCalledWith('Replay result: +10.00', expect.stringContaining('2 fills'));
  });

  it('moves a resting order, refuses a bad one, and says nothing after a replay without trades', () => {
    const { chart, toast, trading, set, press, play, says } = setup();
    set('type', 'limit');
    set('price', '90');
    press('[data-side=buy]');
    trading.move(chart.setTradeLines.mock.lastCall![0][0].id, 95);
    play(bar(1, 100, 101, 94, 96));
    expect(says('.rp-position')).toContain('Long 1 at 95');
    set('qty', '99999');
    press('[data-side=buy]');
    expect(says('.rp-error')).toBe('Not enough buying power for this order.');
    trading.stop();
    toast.mockClear();
    trading.start();
    trading.stop();
    expect(toast).not.toHaveBeenCalled();
  });

  it('never asks the server for anything', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { press, play, trading } = setup();
    press('[data-side=sell]');
    play(bar(1, 100, 101, 94, 96));
    trading.stop();
    expect(fetch).not.toHaveBeenCalled();
  });
});
