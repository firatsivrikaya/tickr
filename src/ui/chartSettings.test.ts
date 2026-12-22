// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultLook } from '../chart/look';
import { darkTheme } from '../chart/theme';
import { editChartSettings, type ChartOptions } from './chartSettings';

const options = (): ChartOptions => ({
  look: defaultLook(),
  countdown: true,
  events: true,
  holdingLine: true,
  tradeMarks: true,
  liquidations: true,
  touchOffset: false,
  timeZone: 'exchange',
  typeface: 'inter',
  cryptoSource: 'auto',
});

const dialog = () => document.querySelector<HTMLDialogElement>('.chart-settings')!;
const find = <T extends HTMLElement>(selector: string) => dialog().querySelector<T>(selector)!;
const color = (name: string) => find<HTMLInputElement>(`[data-color=${name}]`);

function pick(input: HTMLInputElement | HTMLSelectElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function finish(value: string) {
  dialog().returnValue = value;
  dialog().dispatchEvent(new Event('close'));
}

describe('chart settings', () => {
  const apply = vi.fn<(o: ChartOptions) => void>();
  const openKeys = vi.fn();
  const last = () => apply.mock.lastCall![0];

  beforeEach(() => {
    apply.mockClear();
    document.body.innerHTML = '';
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.dispatchEvent(new Event('close'));
    };
  });

  it('shows a picked color on the chart at once, for the theme in use only', () => {
    void editChartSettings(options(), 'dark', false, apply, openKeys);
    expect(color('bodyUp').value).toBe(darkTheme.up);
    pick(color('bodyUp'), '#3366ff');
    expect(last().look.colors).toEqual({ dark: { bodyUp: '#3366ff' }, light: {} });
    expect(color('wickUp').value).toBe('#3366ff');
  });

  it('keeps the changes on OK and puts everything back on Cancel', async () => {
    const before = options();
    const kept = editChartSettings(before, 'dark', false, apply, openKeys);
    find<HTMLInputElement>('[name=vertGrid]').click();
    pick(find<HTMLSelectElement>('[name=timeZone]'), 'utc');
    finish('ok');
    await kept;
    expect(last()).toMatchObject({ timeZone: 'utc', look: { vertGrid: false } });
    const dropped = editChartSettings(before, 'dark', false, apply, openKeys);
    find<HTMLInputElement>('[name=countdown]').click();
    expect(last().countdown).toBe(false);
    find('[data-cancel]').click();
    await dropped;
    expect(last()).toEqual(options());
    expect(dialog()).toBeNull();
  });

  it('resets the look but leaves the other theme and the other settings alone', () => {
    const custom = options();
    custom.look = { ...defaultLook(), horzGrid: false, colors: { dark: { background: '#101820' }, light: { bodyUp: '#000000' } } };
    custom.timeZone = 'local';
    void editChartSettings(custom, 'dark', false, apply, openKeys);
    find('[data-reset]').click();
    expect(last()).toEqual({ ...custom, look: { ...defaultLook(), colors: { dark: {}, light: { bodyUp: '#000000' } } } });
    expect(color('background').value).toBe(darkTheme.background);
  });

  it('offers drawing above the finger only on touch screens', () => {
    void editChartSettings(options(), 'dark', false, apply, openKeys);
    expect(find('[name=touchOffset]')).toBeNull();
    finish('ok');
    void editChartSettings(options(), 'dark', true, apply, openKeys);
    expect(find('[name=touchOffset]')).not.toBeNull();
  });
});
