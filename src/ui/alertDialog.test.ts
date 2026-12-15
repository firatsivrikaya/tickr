// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import page from '../../index.html?raw';
import type { Alert, AlertLine, AlertStudy } from '../alerts';
import { AlertDialog, type AlertChoices, type AlertResult } from './alertDialog';

const AAPL = 'NASDAQ:AAPL';
const rsi: AlertStudy = {
  id: 'rsi',
  params: { length: 14 },
  label: 'RSI 14',
  series: ['RSI'],
  subject: 0,
  target: -1,
  value: 70,
  interval: '1h',
  hours: 'regular',
  onClose: true,
};
const line: AlertLine = { t1: 0, p1: 90, t2: 10, p2: 100, reach: 'ray', drawingId: 'd1', label: 'trend line' };
const choices: AlertChoices = { price: 200, interval: '1h', hours: 'regular', sources: [{ study: rsi }, { line }] };

let el: HTMLDialogElement;
let dialog: AlertDialog;

beforeEach(() => {
  const html = new DOMParser().parseFromString(page, 'text/html');
  el = document.importNode(html.querySelector<HTMLDialogElement>('#alert-dialog')!, true);
  el.showModal = () => el.setAttribute('open', '');
  el.close = () => el.removeAttribute('open');
  document.body.replaceChildren(el);
  dialog = new AlertDialog(el, { choices: () => choices, levelOf: (_s, t) => (t.line ? 150 : NaN) });
});

const field = (name: string) => el.querySelector<HTMLInputElement | HTMLSelectElement>(`[name=${name}]`)!;
const shown = (name: string) => !field(name).closest('label')!.hidden;
function fill(name: string, value: string) {
  field(name).value = value;
  field(name).dispatchEvent(new Event('input', { bubbles: true }));
  field(name).dispatchEvent(new Event('change', { bubbles: true }));
}
const click = (selector: string) => el.querySelector<HTMLElement>(selector)!.click();
const terms = () => [...el.querySelectorAll('.al-term')].map((b) => b.textContent);
const submit = () => el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
const saved = async (result: Promise<AlertResult>) => JSON.parse(JSON.stringify(await result)) as Alert;

describe('the alert dialog', () => {
  it('makes a plain price alert as before, with no extra fields', async () => {
    const result = dialog.open(AAPL, { price: 200 });
    expect(terms()).toEqual([]);
    expect(['source', 'interval', 'when', 'subject'].filter(shown)).toEqual([]);
    fill('condition', 'crossUp');
    fill('price', '210');
    submit();
    const { id, created, ...alert } = await saved(result);
    expect(alert).toEqual({ symbol: AAPL, condition: 'crossUp', price: 210, repeat: false, active: true });
  });

  it('adds an indicator, a drawing and a company figure to a price, each with its own settings', async () => {
    const result = dialog.open(AAPL, { price: 200 });
    fill('condition', 'above');
    click('[data-add]');
    expect(terms()).toEqual(['Price greater than 200.00', 'RSI 14 crossing 70.00 (1h)']);
    fill('condition', 'below');
    fill('value', '30');
    fill('interval', '4h');
    click('[data-add]');
    fill('source', 'line|d1|');
    fill('condition', 'crossUp');
    click('[data-add]');
    fill('source', 'pe||{"shift":0}');
    fill('condition', 'below');
    fill('value', '25');
    expect(terms()).toEqual(['Price greater than 200.00', 'RSI 14 less than 30.00 (4h)', 'Price crossing up trend line', 'P/E less than 25.00 (1h)']);
    expect(el.querySelector('.al-all-note')!.textContent).toContain('once per 1h bar');
    submit();
    const alert = await saved(result);
    expect(alert).toMatchObject({ condition: 'above', price: 200 });
    expect(alert.study).toBeUndefined();
    expect(alert.also).toEqual([
      { condition: 'below', price: 30, study: { ...rsi, interval: '4h', value: 30 } },
      { condition: 'crossUp', price: 150, line },
      {
        condition: 'below',
        price: 25,
        study: { id: 'pe', params: { shift: 0 }, label: 'P/E', series: ['P/E'], subject: 0, target: -1, value: 25, interval: '1h', hours: 'regular', onClose: true },
      },
    ]);
  });

  it('opens a saved one whole, and removing its first condition leaves a plain alert on the other', async () => {
    const existing: Alert = {
      id: 'a',
      symbol: AAPL,
      condition: 'crossUp',
      price: 210,
      repeat: true,
      active: false,
      created: 5,
      fired: 9,
      also: [{ condition: 'above', price: 70, study: { ...rsi, onClose: false } }],
    };
    const untouched = dialog.open(AAPL, {}, existing);
    submit();
    expect(await saved(untouched)).toEqual({ ...existing, active: true, fired: undefined });

    const result = dialog.open(AAPL, {}, existing);
    click('.al-terms li:first-child [data-remove]');
    expect(terms()).toEqual([]);
    expect(shown('subject')).toBe(true);
    submit();
    const alert = await saved(result);
    expect(alert).toMatchObject({ id: 'a', condition: 'above', price: 70, study: { ...rsi, onClose: false } });
    expect(alert.also).toBeUndefined();
  });

  it('asks for a value that is missing before moving on or saving', () => {
    void dialog.open(AAPL, { study: { ...rsi, value: undefined } });
    click('[data-add]');
    expect(terms()).toEqual([]);
    submit();
    expect(dialog.isOpen).toBe(true);
  });
});
