// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Candle, Ticker } from '../data/types';
import { inKnownPortfolios, inTodaysShares, type Portfolio, type Trade } from '../portfolio';
import { KEYS } from '../keys';
import { PortfolioPanel } from './portfolioPanel';

const NOW = Date.UTC(2026, 9, 30, 18);
const DAY = 86_400_000;
const AAPL = 'NASDAQ:AAPL';
const NVDA = 'NASDAQ:NVDA';

const buy = (id: string, symbol: string, qty: number, price: number, daysAgo: number, fee?: number): Trade => ({
  id,
  symbol,
  side: 'buy',
  qty,
  price,
  time: NOW - daysAgo * DAY,
  ...(fee ? { fee } : {}),
});
const sell = (id: string, symbol: string, qty: number, price: number, daysAgo: number): Trade => ({
  ...buy(id, symbol, qty, price, daysAgo),
  side: 'sell',
});

const flat = (time: number, close: number): Candle => ({ time, open: close, high: close, low: close, close, volume: 1 });

interface Options {
  splits?: Map<string, { date: string; ratio: number }[]>;
  symbol?: string;
  portfolios?: Portfolio[];
  bars?: (symbol: string, interval: string) => Promise<Candle[]>;
}

function open(start: Trade[], { splits = new Map(), symbol = AAPL, portfolios = [], bars }: Options = {}) {
  const root = document.createElement('div');
  document.body.append(root);
  const state = { trades: start, portfolios, answer: null as string | null, saved: [] as Trade[][], selected: [] as string[] };
  let tick: (t: Ticker) => void = () => {};
  const panel = new PortfolioPanel(root, {
    trades: () => state.trades,
    shares: (t) => inTodaysShares(inKnownPortfolios(t, state.portfolios), splits),
    portfolios: () => state.portfolios,
    savePortfolios: (next) => (state.portfolios = next),
    prompt: async () => state.answer,
    save: (next) => {
      state.trades = next;
      state.saved.push(next);
    },
    symbol: () => symbol,
    chartPrice: () => undefined,
    watch: (_s, onTick) => {
      tick = onTick;
      return () => {};
    },
    search: async () => [],
    bars: bars ?? (async () => []),
    onAlert: () => {},
    onSelect: (s) => state.selected.push(s),
  });
  const settle = async () => {
    await new Promise((r) => requestAnimationFrame(r));
    await new Promise((r) => setTimeout(r));
    await new Promise((r) => requestAnimationFrame(r));
  };
  const $ = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const figure = (name: string) => $(`[data-figure=${name}] strong`).textContent;
  const row = (s: string) => $(`[data-list=holdings] li[data-symbol="${s}"]`).textContent;
  const type = (name: string, value: string) => {
    const input = $<HTMLInputElement>(`[name=${name}]`);
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const price = async (s: string, p: number, change = 0) => {
    tick({ symbol: s, price: p, change, changePct: 0, time: NOW });
    await settle();
  };
  const submit = () => $('.pt-submit').click();
  const pick = (id: string) => $<HTMLElement>(`[data-list=trades] li[data-trade="${id}"]`).click();
  const note = () => $('.pt-cost').textContent;
  return { root, panel, state, settle, $, figure, row, type, price, submit, pick, note };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  localStorage.clear();
  document.body.replaceChildren(...document.querySelectorAll('.toasts'));
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k as never] : () => ({ addColorStop() {} })), set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the portfolio’s figures', () => {
  it('shows nothing to add up with no trades', async () => {
    const { panel, settle, $ } = open([]);
    panel.update();
    await settle();
    expect($('.pt-account').hidden).toBe(true);
  });

  it('adds holdings up at live prices', async () => {
    const { panel, settle, price, figure, row } = open([buy('a', AAPL, 10, 100, 30), buy('b', NVDA, 5, 200, 30)]);
    panel.update();
    await settle();
    await price(AAPL, 120, 2);
    await price(NVDA, 180, -1);
    expect(figure('value')).toBe('$2,100.00');
    expect(figure('gain')).toBe('+$100.00');
    expect(figure('day')).toBe('+$15.00');
    expect(row(AAPL)).toContain('$1,200.00');
    expect(row(AAPL)).toContain('+$200.00');
    expect(row(NVDA)).toContain('−$100.00');
  });

  it('keeps the figures and each holding’s row while prices move, so a scrolled list stays where it is', async () => {
    const { panel, settle, price, $, row } = open([buy('a', AAPL, 10, 100, 30), buy('b', NVDA, 5, 200, 30)]);
    panel.update();
    await settle();
    await price(AAPL, 120);
    const nodes = () => [...$('.pt-account').querySelectorAll('*'), ...$('[data-section=holdings]').querySelectorAll('.pf-gain-view *, li, li *')];
    const before = nodes();
    await price(AAPL, 110);
    expect(row(AAPL)).toContain('+$100.00');
    expect(nodes().every((n, i) => n === before[i])).toBe(true);
  });

  it('counts a sale as realised against the oldest shares, and the rest as open', async () => {
    const trades = [buy('a', AAPL, 10, 100, 30), buy('b', AAPL, 10, 200, 20), sell('c', AAPL, 10, 300, 10)];
    const { panel, settle, price, figure } = open(trades);
    panel.update();
    await settle();
    await price(AAPL, 250);
    expect(figure('realised')).toBe('+$2,000.00');
    expect(figure('gain')).toBe('+$500.00');
    expect(figure('value')).toBe('$2,500.00');
  });

  it('counts shares bought today from what was paid, not from yesterday’s close', async () => {
    const trades = [buy('a', AAPL, 10, 100, 30), { ...buy('b', AAPL, 5, 118, 0), time: NOW - 60_000 }];
    const { panel, settle, price, figure } = open(trades);
    panel.update();
    await settle();
    await price(AAPL, 120, 2);
    expect(figure('day')).toBe('+$30.00');
  });

  it('values a holding from before a split in today’s shares', async () => {
    const splits = new Map([[AAPL, [{ date: '2026-08-31', ratio: 4 }]]]);
    const { panel, settle, price, figure, row } = open([buy('a', AAPL, 10, 400, 90)], { splits });
    panel.update();
    await settle();
    await price(AAPL, 110);
    expect(row(AAPL)).toContain('40 @ 100.00');
    expect(figure('value')).toBe('$4,400.00');
    expect(figure('gain')).toBe('+$400.00');
  });

  it('leaves fees out of open gain, and says what they came to', async () => {
    const { panel, settle, price, figure, $ } = open([buy('a', AAPL, 10, 100, 30, 10)]);
    panel.update();
    await settle();
    await price(AAPL, 100);
    expect(figure('gain')).toBe('$0.00');
    expect($('[data-figure=realised]').textContent).toContain('$10.00');
  });
});

describe('recording a trade', () => {
  it('saves what was typed and clears the form', async () => {
    const { panel, settle, type, submit, state, $ } = open([]);
    panel.update();
    await settle();
    type('qty', '2.5');
    type('price', '100');
    type('fee', '1.5');
    submit();
    expect(state.saved).toHaveLength(1);
    expect(state.trades[0]).toMatchObject({ symbol: AAPL, side: 'buy', qty: 2.5, price: 100, fee: 1.5, time: NOW });
    await settle();
    expect($<HTMLInputElement>('[name=qty]').value).toBe('');
  });

  it('starts the price at the current one when its box is entered, to edit rather than retype', async () => {
    const { panel, settle, price, type, submit, state, $ } = open([]);
    panel.update();
    await settle();
    await price(AAPL, 271.35);
    const box = $<HTMLInputElement>('[name=price]');
    box.focus();
    expect(box.value).toBe('271.35');
    type('price', '271.3');
    box.blur();
    box.focus();
    expect(box.value).toBe('271.3');
    type('qty', '1');
    submit();
    expect(state.trades[0]).toMatchObject({ price: 271.3 });
  });

  it('won’t take a quantity that isn’t a number', async () => {
    const { panel, settle, type, note, $ } = open([]);
    panel.update();
    await settle();
    type('qty', 'abc');
    type('price', '100');
    expect($<HTMLButtonElement>('.pt-submit').disabled).toBe(true);
    expect(note()).toBe('The quantity isn’t a number.');
  });

  it('refuses to sell more than was held then', async () => {
    const { panel, settle, type, submit, state, note, $ } = open([buy('a', AAPL, 10, 100, 30)]);
    panel.update();
    await settle();
    $('[data-side=sell]').click();
    type('qty', '11');
    type('price', '120');
    expect(note()).toBe('You held 10 then, so you can’t sell more than that.');
    expect($<HTMLButtonElement>('.pt-submit').disabled).toBe(true);
    submit();
    expect(state.saved).toHaveLength(0);
    type('qty', '10');
    expect($<HTMLButtonElement>('.pt-submit').disabled).toBe(false);
    expect(note()).toContain('+$200.00 realised');
  });

  it('won’t let an edit leave a later sale short', async () => {
    const { panel, settle, type, pick, note, $ } = open([buy('a', AAPL, 10, 100, 30), sell('b', AAPL, 8, 120, 10)]);
    panel.update();
    await settle();
    pick('a');
    await settle();
    type('qty', '5');
    expect(note()).toContain('short of shares');
    expect($<HTMLButtonElement>('.pt-submit').disabled).toBe(true);
  });

  it('previews a purchase before a split in today’s shares', async () => {
    const splits = new Map([[AAPL, [{ date: '2026-10-29', ratio: 2 }]]]);
    const { panel, settle, type, note, $ } = open([buy('a', AAPL, 10, 50, 5)], { splits });
    panel.update();
    await settle();
    type('qty', '5');
    type('price', '200');
    $('.pt-fields .date-field').click();
    $('.pt-fields [data-day="2026-10-27"]').click();
    await settle();
    expect(note()).toContain('then 30 @');
  });

  it('previews a purchase that doesn\u2019t leave a holding, on a ledger already short', async () => {
    const { panel, settle, type, note } = open([sell('s', AAPL, 10, 100, 10)]);
    panel.update();
    await settle();
    type('qty', '5');
    type('price', '100');
    expect(note()).toContain('Cost $500.00');
  });

  it('refuses a pair that isn’t priced in dollars', async () => {
    const { panel, settle, type, note, $ } = open([], { symbol: 'BINANCE:BTCTRY' });
    panel.update();
    await settle();
    type('qty', '1');
    type('price', '100');
    expect(note()).toContain('priced in TRY');
    expect($<HTMLButtonElement>('.pt-submit').disabled).toBe(true);
  });

  it('edits a trade in place, keeping its id and time', async () => {
    const { panel, settle, type, submit, pick, state } = open([buy('a', AAPL, 10, 100, 30)]);
    panel.update();
    await settle();
    pick('a');
    await settle();
    type('qty', '12');
    submit();
    expect(state.trades).toEqual([{ ...buy('a', AAPL, 12, 100, 30) }]);
  });
});

describe('deleting', () => {
  it('asks once before a trade goes', async () => {
    const { panel, settle, pick, state, $ } = open([buy('a', AAPL, 10, 100, 30)]);
    panel.update();
    await settle();
    pick('a');
    await settle();
    $('[data-act=delete]').click();
    await settle();
    expect(state.trades).toHaveLength(1);
    expect($('[data-act=delete]').textContent).toBe('Tap again to delete');
    $('[data-act=delete]').click();
    expect(state.trades).toHaveLength(0);
  });

  it('won’t delete a purchase a later sale needs', async () => {
    const { panel, settle, pick, $ } = open([buy('a', AAPL, 10, 100, 30), sell('b', AAPL, 8, 120, 10)]);
    panel.update();
    await settle();
    pick('a');
    await settle();
    expect($('[data-act=delete]').textContent).toBe('Sold later, so it can’t go');
    expect($<HTMLButtonElement>('[data-act=delete]').disabled).toBe(true);
  });

  it('deletes all of a symbol’s trades only, after asking', async () => {
    const { panel, settle, state, $ } = open([buy('a', AAPL, 10, 100, 30), buy('b', AAPL, 1, 100, 20), buy('c', NVDA, 1, 100, 20)]);
    panel.update();
    await settle();
    expect($('[data-act=remove]').textContent).toContain('all 2 AAPL');
    $('[data-act=remove]').click();
    await settle();
    expect(state.trades).toHaveLength(3);
    $('[data-act=remove]').click();
    expect(state.trades.map((t) => t.id)).toEqual(['c']);
  });
});

describe('the gain view', () => {
  const hourly = (now: number, close: (i: number) => number) => {
    const out: Candle[] = [];
    for (let i = 200; i >= 0; i--) {
      out.push(flat(Math.floor(now / 3_600_000) * 3_600_000 - i * 3_600_000, close(i)));
    }
    return out;
  };

  it('moves through All, Day, Week and Qty, and is remembered', async () => {
    const trades = [buy('a', AAPL, 10, 100, 30)];
    const { panel, settle, price, row, $ } = open(trades);
    panel.update();
    await settle();
    await price(AAPL, 120, 2);
    const view = () => $('[data-act=gain-view]');
    expect(view().textContent).toContain('All');
    expect(row(AAPL)).toContain('+$200.00');
    view().click();
    await settle();
    expect(view().textContent).toContain('Day');
    expect(row(AAPL)).toContain('+$20.00');
    view().click();
    await settle();
    expect(view().textContent).toContain('Week');
    view().click();
    await settle();
    expect(view().textContent).toContain('Qty');
    expect(row(AAPL)).toContain('10 × 120.00');
    const again = open(trades);
    again.panel.update();
    await again.settle();
    expect(again.$('[data-act=gain-view]').textContent).toContain('Qty');
  });

  it('asks for the week’s hourly prices of what is held, not of everything once traded', async () => {
    const asked: string[] = [];
    const bars = async (symbol: string, interval: string) => {
      asked.push(`${symbol} ${interval}`);
      return [];
    };
    const { panel, settle, $ } = open([buy('a', AAPL, 10, 100, 30), buy('b', NVDA, 1, 100, 30), sell('c', NVDA, 1, 110, 20)], { bars });
    panel.update();
    await settle();
    while (!$('[data-act=gain-view]').textContent!.includes('Week')) {
      $('[data-act=gain-view]').click();
      await settle();
    }
    expect(asked.filter((a) => a.endsWith(' 1h'))).toEqual([`${AAPL} 1h`]);
  });

  it('shows the week’s change from the same hourly prices as the 1W chart', async () => {
    localStorage.setItem('tickr:portfolio:gain-view', '"week"');
    const bars = async (_s: string, interval: string) => (interval === '1h' ? hourly(NOW, (i) => (i > 168 ? 100 : 110)) : []);
    const { panel, settle, price, row } = open([buy('a', AAPL, 10, 90, 30)], { bars });
    panel.update();
    await settle();
    await price(AAPL, 120);
    await settle();
    await settle();
    expect(row(AAPL)).toContain('+$200.00');
  });

  it('shows a dash, not a wrong number, when a week’s prices can’t be had', async () => {
    localStorage.setItem('tickr:portfolio:gain-view', '"week"');
    const bars = async () => {
      throw new Error('down');
    };
    const { panel, settle, price, row } = open([buy('a', AAPL, 10, 90, 30)], { bars });
    panel.update();
    await settle();
    await price(AAPL, 120);
    await settle();
    expect(row(AAPL)).toContain('—');
  });
});

describe('the statement', () => {
  const ledger = [buy('a', AAPL, 10, 100, 400, 1), buy('b', AAPL, 10, 200, 100, 2), { ...sell('c', AAPL, 15, 300, 50), fee: 3 }];

  const shown = async (trades: Trade[] = ledger) => {
    const opened = open(trades);
    opened.panel.update();
    await opened.settle();
    opened.$('[data-toggle=statement]').click();
    await opened.settle();
    return opened;
  };

  it('is folded until asked for, and absent with no trades', async () => {
    const { panel, settle, $ } = open(ledger);
    panel.update();
    await settle();
    expect($('[data-section=statement]').classList.contains('collapsed')).toBe(true);
    const empty = open([]);
    empty.panel.update();
    await empty.settle();
    expect(empty.$('[data-section=statement]').hidden).toBe(true);
  });

  it('opens on the latest year, with what the sales made, the fees and the net', async () => {
    const { $ } = await shown();
    expect($<HTMLSelectElement>('.pf-statement-period').value).toBe('2026');
    expect($('.pf-statement').textContent).toContain('+$2,500.00');
    expect($('.pf-statement').textContent).toContain('Fees$5.00');
    expect($('.pf-statement').textContent).toContain('+$2,495.00');
    expect($('[data-list=statement]').textContent).toContain('+$2,500.00');
    expect($('[data-list=statement] li[data-trade=c]').title).toBe('Cost $2,000.00');
  });

  it('moves to another period, and remembers it', async () => {
    const { $, settle } = await shown();
    const pick = $<HTMLSelectElement>('.pf-statement-period');
    pick.value = '2025';
    pick.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect($('.pf-statement').textContent).toContain('Realised$0.00');
    expect($('.pf-statement').textContent).toContain('Fees$1.00');
    expect($('[data-list=statement]').querySelectorAll('li')).toHaveLength(1);
    const again = await shown();
    expect(again.$<HTMLSelectElement>('.pf-statement-period').value).toBe('2025');
  });

  it('counts a sale in today’s shares against what they cost before a split', async () => {
    const splits = new Map([[AAPL, [{ date: '2026-09-01', ratio: 2 }]]]);
    const trades = [buy('a', AAPL, 10, 200, 100), sell('b', AAPL, 10, 150, 30)];
    const { panel, settle, $ } = open(trades, { splits });
    panel.update();
    await settle();
    $('[data-toggle=statement]').click();
    panel.update();
    await settle();
    expect($('[data-list=statement]').textContent).toContain('10 × 150.00');
    expect($('[data-list=statement] li[data-trade=b]').title).toBe('Cost $1,000.00');
  });

  it('downloads what it shows as a CSV', async () => {
    const urls: Blob[] = [];
    URL.createObjectURL = (b: Blob) => (urls.push(b), 'blob:x');
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = () => {};
    const { $ } = await shown();
    $('[data-act=statement-csv]').click();
    const [head, ...rows] = (await urls[0].text()).trim().split('\r\n');
    expect(head).toBe('Date,Symbol,Side,Quantity,Price,Amount,Cost,Gain,Fee');
    expect(rows[0]).toMatch(/^2026-09-10,AAPL,sell,15,300,4500\.00,2000\.00,2500\.00,3\.00$/);
    expect(rows[1]).toMatch(/,AAPL,buy,10,200,2000\.00,,,2\.00$/);
  });

  it('opens a line’s trade for editing', async () => {
    const { $, settle } = await shown();
    $('[data-list=statement] li[data-trade=c]').click();
    await settle();
    expect($<HTMLInputElement>('[name=qty]').value).toBe('15');
  });
});

describe('holdings', () => {
  it('escapes what comes from a stored trade', async () => {
    const { panel, settle, root } = open([buy('a', 'NASDAQ:"><img src=x>', 1, 1, 30)]);
    panel.update();
    await settle();
    expect(root.querySelector('img')).toBeNull();
  });

  it('opens the chart on a second tap', async () => {
    const { panel, settle, state, $ } = open([buy('a', AAPL, 10, 100, 30)]);
    panel.update();
    await settle();
    $(`li[data-symbol="${AAPL}"]`).click();
    await settle();
    $(`li[data-symbol="${AAPL}"]`).click();
    expect(state.selected).toEqual([AAPL]);
  });

  it('remembers the chart’s range and folded sections', async () => {
    const trades = [buy('a', AAPL, 10, 100, 30)];
    const { panel, settle, $ } = open(trades);
    panel.update();
    await settle();
    $('[data-range="1M"]').click();
    $('[data-toggle=form]').click();
    await settle();
    const again = open(trades);
    again.panel.update();
    await again.settle();
    expect(again.$('[data-range="1M"]').classList.contains('active')).toBe(true);
    expect(again.$('[data-section=form]').classList.contains('collapsed')).toBe(true);
  });
});

describe('several portfolios', () => {
  const GROWTH = { id: 'g', name: 'Growth' };
  const inGrowth = (t: Trade): Trade => ({ ...t, portfolio: 'g' });
  const menu = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('.ctx-menu button')].find((b) => b.textContent!.startsWith(label))!;
  const choose = async (p: ReturnType<typeof open>, label: string) => {
    p.$('[data-act=portfolios]').click();
    menu(label).click();
    await p.settle();
  };
  const undo = () => [...document.querySelectorAll<HTMLButtonElement>('.toast.undo button')].at(-1)!.click();

  it('shows one portfolio or all together, and remembers which', async () => {
    const p = open([buy('a', AAPL, 10, 100, 30), inGrowth(buy('b', AAPL, 5, 100, 30)), inGrowth(buy('c', NVDA, 1, 200, 30))], { portfolios: [GROWTH] });
    p.panel.update();
    await p.settle();
    await p.price(AAPL, 120);
    expect(p.$('.pf-pick').textContent).toBe('All portfolios');
    expect(p.figure('value')).toBe('$2,000.00');
    await choose(p, 'Growth');
    expect(p.figure('value')).toBe('$800.00');
    expect(p.row(AAPL)).toContain('$600.00');
    await choose(p, 'My portfolio');
    expect(p.figure('value')).toBe('$1,200.00');
    expect(JSON.parse(localStorage.getItem(KEYS.portfolioShown)!)).toBe('');
  });

  it('counts each portfolio’s sales against what that portfolio bought, so all together are the sum of each', async () => {
    const p = open([buy('a', AAPL, 10, 100, 30), inGrowth(buy('b', AAPL, 10, 150, 20)), inGrowth(sell('c', AAPL, 10, 160, 10))], { portfolios: [GROWTH] });
    p.panel.update();
    await p.settle();
    expect(p.figure('realised')).toBe('+$100.00');
    await choose(p, 'My portfolio');
    expect(p.figure('realised')).toBe('$0.00');
  });

  it('creates one, shows it, and records into it', async () => {
    const p = open([buy('a', AAPL, 10, 100, 30)]);
    p.panel.update();
    await p.settle();
    expect(p.$('.pf-place').hidden).toBe(true);
    p.state.answer = 'Growth';
    await choose(p, 'New portfolio');
    const [made] = p.state.portfolios;
    expect(made.name).toBe('Growth');
    expect(p.$('.pf-pick').textContent).toBe('Growth');
    p.type('qty', '2');
    p.type('price', '50');
    p.submit();
    expect(p.state.trades).toMatchObject([{ id: 'a' }, { qty: 2, portfolio: made.id }]);
    expect(p.state.trades[0]).not.toHaveProperty('portfolio');
  });

  it('renames the first portfolio too, and never offers to delete it', async () => {
    const p = open([buy('a', AAPL, 10, 100, 30)]);
    p.panel.update();
    await p.settle();
    p.state.answer = 'Midas';
    await choose(p, 'Rename');
    expect(p.$('.pf-pick').textContent).toBe('Midas');
    p.$('[data-act=portfolios]').click();
    expect(menu('Delete')).toBeUndefined();
  });

  it('keeps every trade when its portfolio is deleted, counts them in the first one, and puts them back on undo', async () => {
    const trades = [buy('a', AAPL, 10, 100, 30), inGrowth(buy('b', NVDA, 5, 100, 30))];
    const p = open(trades, { portfolios: [GROWTH] });
    p.panel.update();
    await choose(p, 'Growth');
    await choose(p, 'Delete');
    expect(p.state.trades).toEqual(trades);
    expect(p.$('.pf-pick').textContent).toBe('My portfolio');
    expect(p.row(NVDA)).toContain('$500.00');
    expect([...document.querySelectorAll('.toast.undo')].at(-1)!.textContent).toContain('Its trade is in My portfolio');
    undo();
    await p.settle();
    expect(p.$('.pf-pick').textContent).toBe('Growth');
    expect(p.figure('value')).toBe('$500.00');
  });

  it('moves a trade from its form, and says nothing of its portfolio when that isn’t what changed', async () => {
    const p = open([buy('a', AAPL, 10, 100, 30)], { portfolios: [GROWTH] });
    p.panel.update();
    await p.settle();
    p.pick('a');
    await p.settle();
    p.type('qty', '11');
    p.submit();
    expect(p.state.trades[0]).not.toHaveProperty('portfolio');
    await p.settle();
    p.pick('a');
    await p.settle();
    const select = p.$<HTMLSelectElement>('[name=portfolio]');
    select.value = 'g';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    p.submit();
    expect(p.state.trades).toMatchObject([{ id: 'a', qty: 11, portfolio: 'g' }]);
  });

  it('keeps the portfolio another device moved a trade to while its form was open', async () => {
    const p = open([buy('a', AAPL, 10, 100, 30)], { portfolios: [GROWTH] });
    p.panel.update();
    await p.settle();
    p.pick('a');
    await p.settle();
    p.state.trades = [inGrowth(p.state.trades[0])];
    p.type('qty', '11');
    p.submit();
    expect(p.state.trades).toMatchObject([{ qty: 11, portfolio: 'g' }]);
  });

  it('won’t move a purchase away from the sale that closed it, but moves the whole symbol, with undo', async () => {
    const p = open([buy('a', AAPL, 10, 100, 30), sell('s', AAPL, 4, 120, 10), buy('n', NVDA, 1, 100, 5)], { portfolios: [GROWTH] });
    p.panel.update();
    await p.settle();
    p.pick('a');
    await p.settle();
    const select = p.$<HTMLSelectElement>('[name=portfolio]');
    select.value = 'g';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(p.$<HTMLButtonElement>('.pt-submit').disabled).toBe(true);
    p.$('[data-act=cancel]').click();
    await p.settle();
    p.$('[data-act=move]').click();
    menu('Growth').click();
    expect(p.state.trades.map((t) => t.portfolio)).toEqual(['g', 'g', undefined]);
    undo();
    expect(p.state.trades.map((t) => t.portfolio)).toEqual(['', '', undefined]);
  });

  it('says when a purchase moved elsewhere leaves a sale short, keeps both trades, and opens the sale', async () => {
    const p = open([inGrowth(buy('a', AAPL, 10, 100, 30)), sell('s', AAPL, 4, 120, 10)], { portfolios: [GROWTH] });
    p.panel.update();
    await p.settle();
    const short = p.$('.pf-short');
    expect(short.hidden).toBe(false);
    expect(short.textContent).toContain('My portfolio held less than the 4 AAPL sold');
    expect(p.$('[data-section=trades] .pt-count').textContent).toBe('2');
    expect(p.row(AAPL)).toContain('10 @');
    short.click();
    await p.settle();
    const select = p.$<HTMLSelectElement>('[name=portfolio]');
    select.value = 'g';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    p.submit();
    await p.settle();
    expect(short.hidden).toBe(true);
    expect(p.row(AAPL)).toContain('6 @');
  });

  it('deletes a symbol’s trades only in the portfolio shown', async () => {
    const p = open([buy('a', AAPL, 10, 100, 30), inGrowth(buy('b', AAPL, 5, 100, 30))], { portfolios: [GROWTH] });
    p.panel.update();
    await choose(p, 'Growth');
    p.$('[data-act=remove]').click();
    p.$('[data-act=remove]').click();
    expect(p.state.trades.map((t) => t.id)).toEqual(['a']);
  });
});

describe('the lists a price leaves alone', () => {
  const trades = [buy('a', AAPL, 10, 100, 40), { ...buy('b', NVDA, 5, 50, 20), portfolio: 'p' }, sell('c', AAPL, 4, 150, 10)];
  const rows = (root: HTMLElement) => root.querySelector('[data-list=trades]')!.textContent!;

  it('stay as they are when a price arrives, while the figures move', async () => {
    const { panel, settle, price, root, figure } = open(trades);
    panel.update();
    await settle();
    const [list, before] = [root.querySelector('[data-list=trades]')!, figure('value')];
    const first = list.firstElementChild;
    await price(AAPL, 200);
    expect(figure('value')).not.toBe(before);
    expect(list.firstElementChild).toBe(first);
  });

  it('follow a renamed portfolio, a changed trade and a split found later', async () => {
    const splits = new Map<string, { date: string; ratio: number }[]>();
    const { panel, settle, state, root } = open(trades, { splits, portfolios: [{ id: 'p', name: 'Growth' }] });
    panel.update();
    await settle();
    expect(rows(root)).toContain('Growth');
    expect(rows(root)).toContain('+$200.00');
    state.portfolios = [{ id: 'p', name: 'Pension' }];
    panel.update();
    await settle();
    expect(rows(root)).toContain('Pension');
    state.trades = state.trades.map((t) => (t.id === 'c' ? { ...t, price: 160 } : t));
    panel.update();
    await settle();
    expect(rows(root)).toContain('+$240.00');
    splits.set(AAPL, [{ date: '2026-10-01', ratio: 2 }]);
    panel.update();
    await settle();
    expect(rows(root)).toContain('+$440.00');
  });
});
