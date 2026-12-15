// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { fullName, indicatorById, registerIndicator, unregisterIndicator, type IndicatorInstance, type Input } from '../indicators/registry';
import { compile } from '../pine';
import { BUNDLED_SCRIPTS } from '../pine/bundled';
import { sourceOptions, withSource } from './sourceInput';
import { IndicatorSettings, inputSections, inputsHtml, originOf, toHex } from './indicatorSettings';

describe('toHex', () => {
  it('normalizes the color formats used by indicator defaults', () => {
    expect(toHex('#AbC')).toBe('#aabbcc');
    expect(toHex('#26B67F')).toBe('#26b67f');
    expect(toHex('#00E676ff')).toBe('#00e676');
    expect(toHex('rgba(91, 141, 239, 0.45)')).toBe('#5b8def');
    expect(toHex('rgb(0,0,0)')).toBe('#000000');
  });
});

const input = (key: string, more: Partial<Input> = {}): Input => ({ key, label: key, value: 1, ...more });

describe('input layout', () => {
  it('gathers a group under its heading where it first appears, and inline ids of one group on a row', () => {
    const sections = inputSections([
      input('loose'),
      input('a', { group: 'One', inline: 'x' }),
      input('b', { group: 'Two', inline: 'x' }),
      input('c', { group: 'One', inline: 'x' }),
      input('d', { group: 'One' }),
      input('e'),
      input('f', { inline: 'y' }),
    ]);
    expect(sections.map((s) => [s.group, s.rows.map((row) => row.map((i) => i.key))])).toEqual([
      ['', [['loose']]],
      ['One', [['a', 'c'], ['d']]],
      ['Two', [['b']]],
      ['', [['e'], ['f']]],
    ]);
  });

  it('draws a heading a group, one help mark a row with the row’s last tooltip, and a swatch with opacity for a colour', () => {
    const body = document.createElement('div');
    body.innerHTML = inputsHtml(
      [
        input('len', { group: 'Engine', inline: 'r', tooltip: 'first' }),
        input('mult', { group: 'Engine', inline: 'r', tooltip: 'first\n\nsecond' }),
        input('bull', { group: 'Engine', color: true, value: 0x2962ff80 }),
        input('on', { toggle: true }),
      ],
      { len: 7, mult: 2, bull: 0x2962ff80, on: 1 },
    );
    expect([...body.querySelectorAll('.is-group')].map((h) => h.textContent)).toEqual(['Engine']);
    const rows = [...body.querySelectorAll('.is-row')];
    expect(rows).toHaveLength(3);
    expect(rows[0].querySelectorAll('.is-inline .is-cell input[type=number]')).toHaveLength(2);
    expect([...body.querySelectorAll<HTMLElement>('.is-tip')].map((t) => t.dataset.tip)).toEqual(['first\n\nsecond']);
    expect(body.querySelector<HTMLInputElement>('input[type=color][data-color=bull]')!.value).toBe('#2962ff');
    expect(body.querySelector<HTMLInputElement>('input[type=number][data-color=bull]')!.value).toBe('50');
    expect(body.querySelector<HTMLInputElement>('input[type=checkbox][data-param=on]')!.checked).toBe(true);
  });

  it('keeps the plain list for inputs without a layout', () => {
    const body = document.createElement('div');
    body.innerHTML = inputsHtml([input('len'), input('mult')], { len: 7, mult: 2 });
    expect(body.querySelectorAll('.is-row, .is-group, .is-tip')).toHaveLength(0);
    expect(body.querySelectorAll(':scope > .is-field')).toHaveLength(2);
  });
});

describe('a script’s settings', () => {
  const SOURCE = `//@version=5
indicator("Dialog", overlay = true)
bull = input.color(color.new(color.lime, 0), "Bull", group = "Colours", inline = "c", tooltip = "Rising")
bear = input.color(#f7525f, "Bear", group = "Colours", inline = "c")
plotshape(close > open, "Long", shape.triangleup, location.belowbar, bull)
plot(close, "Trend", color = bull, linewidth = 2)`;
  let dialog: HTMLDialogElement;
  let applied: IndicatorInstance[];
  const inst: IndicatorInstance = { uid: 'u1', id: 'dialog-test', params: {} };
  const edit = (el: HTMLInputElement, change: (el: HTMLInputElement) => void) => {
    change(el);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const tab = (name: string) => dialog.querySelector<HTMLElement>(`[data-tab=${name}]`)!.click();

  beforeEach(() => {
    const compiled = compile(SOURCE);
    if (!compiled.ok) {
      throw new Error(compiled.errors[0].message);
    }
    unregisterIndicator(inst.id);
    registerIndicator(compiled.script.def(inst.id));
    document.body.innerHTML =
      '<dialog><h3 class="is-title"></h3><p class="is-origin"></p><div class="is-tabs"><button data-tab="inputs"></button><button data-tab="style"></button></div>' +
      '<div class="is-body"></div><p class="is-tipbox" hidden></p>' +
      '<button data-act="defaults"></button><button data-act="cancel"></button><button data-act="ok"></button></dialog>';
    dialog = document.querySelector('dialog')!;
    dialog.showModal = () => {};
    dialog.close = () => {};
    applied = [];
    new IndicatorSettings(dialog, (i) => applied.push(i)).open(inst);
  });

  it('saves an edited colour and its opacity as the input’s number', () => {
    const [hex, opacity] = dialog.querySelectorAll<HTMLInputElement>('[data-color=Bull]');
    expect([hex.value, opacity.value]).toEqual(['#00e676', '100']);
    edit(hex, (el) => (el.value = '#2962ff'));
    expect(applied.at(-1)!.params).toEqual({ Bull: 0x2962ffff });
    edit(opacity, (el) => (el.value = '50'));
    expect(applied.at(-1)!.params).toEqual({ Bull: 0x2962ff80 });
  });

  it('shows a plot in the colour and width the script gives it, following an edited colour input', () => {
    tab('style');
    const row = () => dialog.querySelector('.is-style')!;
    expect(row().querySelector<HTMLInputElement>('input[type=color]')!.value).toBe('#00e676');
    expect(row().querySelector<HTMLSelectElement>('select')!.value).toBe('2');
    tab('inputs');
    edit(dialog.querySelector<HTMLInputElement>('[data-color=Bull]')!, (el) => (el.value = '#2962ff'));
    tab('style');
    expect(row().querySelector<HTMLInputElement>('input[type=color]')!.value).toBe('#2962ff');
  });

  it('lists a shape plot under Style with a switch, not among the inputs', () => {
    expect(dialog.querySelector('[data-param=_s_Long]')).toBeNull();
    tab('style');
    const shape = dialog.querySelector<HTMLInputElement>('[data-param=_s_Long]')!;
    expect(shape.checked).toBe(true);
    edit(shape, (el) => (el.checked = false));
    expect(applied.at(-1)!.params).toEqual({ _s_Long: 0 });
  });

  it('shows a row’s help text while its mark is hovered', () => {
    const tip = dialog.querySelector<HTMLElement>('.is-tipbox')!;
    const mark = dialog.querySelector<HTMLElement>('.is-tip')!;
    mark.dispatchEvent(new Event('pointerover', { bubbles: true }));
    expect([tip.hidden, tip.textContent]).toEqual([false, 'Rising']);
    mark.dispatchEvent(new Event('pointerout', { bubbles: true }));
    expect(tip.hidden).toBe(true);
  });
});

describe('where an indicator comes from', () => {
  it('credits a bundled script by its author', () => {
    const gli = BUNDLED_SCRIPTS.find((b) => b.id === 'global-liquidity')!;
    const result = compile(gli.source);
    if (!result.ok) {
      throw new Error('compile');
    }
    const def = { ...result.script.def('script:global-liquidity'), author: gli.author };
    expect(originOf(def)).toBe('By QuantitativeAlpha');
  });

  it('names a built-in and a script of your own', () => {
    expect(originOf(indicatorById('rsi')!)).toBe('Built into tickr');
    expect(fullName(indicatorById('rsi')!, { length: 14 })).toBe('Relative Strength Index (RSI) 14');
    const result = compile("//@version=6\nindicator('Mine')\nplot(close)");
    if (!result.ok) {
      throw new Error('compile');
    }
    expect(originOf(result.script.def('script:abc'))).toBe('Your script');
  });

  it("gives a script's full name and every input on hover, though its legend shows only four", () => {
    const result = compile("//@version=6\nindicator('Five Lengths', shorttitle = 'FL')\na = input.int(1)\nb = input.int(2)\nc = input.int(3)\nd = input.int(4)\ne = input.int(5)\nplot(close * a * b * c * d * e)");
    if (!result.ok) {
      throw new Error('compile');
    }
    const def = result.script.def('script:five');
    expect(def.label({})).toBe('FL 1 2 3 4 …');
    expect(fullName(def, {})).toBe('Five Lengths (FL 1 2 3 4 5)');
  });
});

describe('choosing what an indicator reads', () => {
  const rsi: IndicatorInstance = { uid: 'r', id: 'rsi', params: {} };
  const ema: IndicatorInstance = { uid: 'e', id: 'ema', params: { source: 2 } };
  const bb: IndicatorInstance = { uid: 'b', id: 'bb', params: {}, sources: { source: { uid: 'e', line: 0 } } };
  const list = [rsi, ema, bb];

  it('offers other indicators’ lines, but none that read this one', () => {
    const select = document.createElement('select');
    const values = (inst: IndicatorInstance) => {
      select.innerHTML = sourceOptions(indicatorById(inst.id)!.inputs.find((i) => i.source)!, 0, inst, list);
      return [...select.options].map((o) => o.value).filter((v) => v.includes(':'));
    };
    expect(values(ema)).toEqual(['r:0', 'r:1']);
    expect(values(rsi)).toEqual(['e:0', 'b:0', 'b:1', 'b:2']);
    expect(values(bb)).toEqual(['r:0', 'r:1', 'e:0']);
    expect(select.value).toBe('e:0');
  });

  it('goes from price to a line and back', () => {
    const read = withSource(ema, 'source', 'r:1');
    expect(read).toMatchObject({ params: { source: 0 }, sources: { source: { uid: 'r', line: 1 } } });
    expect(withSource(read, 'source', '3')).toEqual({ ...ema, params: { source: 3 }, sources: undefined });
  });
});
