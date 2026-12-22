// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { Drawing, TwoPoint } from '../chart/drawings';
import { editFib } from './fibSettings';

const fib: TwoPoint = { id: 'f', kind: 'fib', t1: 0, p1: 200, t2: 1, p2: 100 };
const PRICES = [
  { label: '#1 price', value: '200.00' },
  { label: '#2 price', value: '100.00' },
];

const dialog = () => document.querySelector<HTMLDialogElement>('.fib-dialog')!;
const named = <T extends HTMLElement>(name: string) => dialog().querySelector<T>(`[name="${name}"]`)!;
const levels = () => [...dialog().querySelectorAll('.fib-level')].map((row) => [...row.querySelectorAll('input')]);

function finish(value: string) {
  dialog().returnValue = value;
  dialog().dispatchEvent(new Event('close'));
}

describe('the fib retracement settings dialog', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.dispatchEvent(new Event('close'));
    };
  });

  it('opens on the drawing’s current settings', () => {
    void editFib(fib, PRICES, false, '#2563eb');
    expect(levels()).toHaveLength(24);
    expect(levels().filter(([on]) => on.checked).map(([, value]) => value.value)).toEqual(['0', '0.236', '0.382', '0.5', '0.618', '0.786', '1']);
    expect(named<HTMLInputElement>('trend').checked).toBe(true);
    expect(named<HTMLInputElement>('log').disabled).toBe(true);
    expect([...dialog().querySelectorAll<HTMLInputElement>('.fib-prices input')].map((i) => i.value)).toEqual(['200.00', '100.00']);
  });

  it('returns the edited levels and options on OK', async () => {
    const result = editFib(fib, PRICES, true, '#2563eb');
    const [on, value, color] = levels()[7];
    on.checked = true;
    value.value = '0,886';
    color.value = '#ff00aa';
    levels()[1][0].checked = false;
    levels()[23][1].value = 'not a number';
    named<HTMLInputElement>('right').checked = true;
    named<HTMLInputElement>('background').checked = false;
    named<HTMLSelectElement>('text').value = 'percent';
    named<HTMLSelectElement>('width').value = '2';
    named<HTMLInputElement>('log').checked = true;
    dialog().querySelectorAll<HTMLInputElement>('.fib-prices input')[1].value = '1,050.5';
    finish('ok');
    const edit = (await result)!;
    expect(edit.prices).toEqual([NaN, 1050.5]);
    expect(edit.style.width).toBe(2);
    expect(edit.style.fib).toMatchObject({ right: true, left: false, fill: 0, text: 'percent', log: true, trend: true });
    expect(edit.style.fib!.levels).toHaveLength(23);
    expect(edit.style.fib!.levels![7]).toEqual({ value: 0.886, color: '#ff00aa', on: true });
    expect(edit.style.fib!.levels![1].on).toBe(false);
    expect(document.querySelector('.fib-dialog')).toBeNull();
  });

  it('can make every line black or white with the theme', async () => {
    const result = editFib(fib, PRICES, false, '#2563eb');
    expect(named<HTMLInputElement>('themed').disabled).toBe(true);
    named<HTMLInputElement>('one').click();
    named<HTMLInputElement>('themed').click();
    expect(named<HTMLInputElement>('oneColor').disabled).toBe(true);
    finish('ok');
    const style = (await result)!.style;
    expect(style.fib!.oneColor).toBe('theme');
    void editFib({ ...fib, style }, PRICES, false, '#2563eb');
    expect(named<HTMLInputElement>('themed').checked).toBe(true);
  });

  it('returns nothing on OK when nothing was changed', async () => {
    const result = editFib(fib, PRICES, false, '#2563eb');
    finish('ok');
    expect(await result).toBeNull();
  });

  it('offers each tool the options it has and leaves the rest as they were', async () => {
    const fan: Drawing = { id: 'fan', kind: 'fibfan', points: [0, 200, 1, 100] };
    const result = editFib(fan, PRICES, false, '#2563eb');
    expect(dialog().querySelector('h3')!.textContent).toBe('Fib speed resistance fan');
    const usable = (name: string) => !named(name).closest('[hidden]');
    expect(['color', 'one', 'text', 'size', 'dash'].map(usable)).toEqual([true, true, true, true, true]);
    expect(['trend', 'left', 'fill', 'reverse', 'prices', 'align', 'log'].map(usable)).toEqual([false, false, false, false, false, false, false]);
    expect(levels().filter(([on]) => on.checked).map(([, value]) => value.value)).toEqual(['0.25', '0.382', '0.5', '0.618', '0.75', '1']);
    named<HTMLInputElement>('color').value = '#112233';
    finish('ok');
    expect((await result)!.style).toMatchObject({ color: '#112233', fib: { fill: 0, trend: true } });
  });

  it('returns nothing on Cancel', async () => {
    const result = editFib(fib, PRICES, false, '#2563eb');
    dialog().querySelector<HTMLButtonElement>('[data-cancel]')!.click();
    expect(await result).toBeNull();
  });
});
