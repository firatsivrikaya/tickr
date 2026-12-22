import { FIB_SIZES, FIB_SLOTS, FIB_THEME_COLOR, fibName, fibOf, fibTool, typedPrices, type Drawing, type DrawingStyle, type FibLevel, type FibOption } from '../chart/drawings';

export interface FibEdit {
  prices: number[];
  style: DrawingStyle;
}

export interface FibPrice {
  label: string;
  value: string;
}

const option = (value: string, label: string) => `<option value="${value}">${label}</option>`;
const check = (name: string, label: string) => `<label class="fib-check"><input type="checkbox" name="${name}" />${label}</label>`;

const part = (option: FibOption, html: string) => `<span class="fib-part" data-for="${option}">${html}</span>`;

const BODY =
  `<h3></h3><div class="fib-body">` +
  `<div class="fib-line">${part('trend', check('trend', 'Trend line'))}${part('extend', check('left', 'Extend left') + check('right', 'Extend right'))}</div>` +
  `<div class="prompt-field" data-for="color">Base color<input type="color" name="color" aria-label="Base color" /></div>` +
  `<div class="prompt-field">Levels line<span class="fib-pair">` +
  `<select name="width" aria-label="Width">${option('default', 'Default')}${[1, 2, 3, 4].map((w) => option(String(w), String(w))).join('')}</select>` +
  `<select name="dash" aria-label="Line">${option('solid', 'Solid')}${option('dashed', 'Dashed')}${option('dotted', 'Dotted')}</select></span></div>` +
  `<div class="fib-levels"></div>` +
  `<div class="prompt-field">${check('one', 'Use one color')}${check('themed', 'Black or white, with the theme')}<input type="color" name="oneColor" aria-label="The one color" /></div>` +
  `<div class="prompt-field" data-for="fill">${check('background', 'Background')}<input type="range" name="fill" min="1" max="100" aria-label="Background opacity" /></div>` +
  `<div class="fib-line">${part('reverse', check('reverse', 'Reverse'))}${part('prices', check('prices', 'Prices'))}</div>` +
  `<div class="prompt-field">${check('levels', 'Levels')}<select name="text" aria-label="Level text">${option('value', 'Values')}${option('percent', 'Percents')}</select></div>` +
  `<div class="prompt-field" data-for="place">Labels<span class="fib-pair">` +
  `<select name="align" aria-label="Across">${option('left', 'Left')}${option('center', 'Center')}${option('right', 'Right')}</select>` +
  `<select name="rise" aria-label="Up and down">${option('top', 'Top')}${option('middle', 'Middle')}${option('bottom', 'Bottom')}</select></span></div>` +
  `<div class="prompt-field">Font size<select name="size">${FIB_SIZES.map((s) => option(String(s), String(s))).join('')}</select></div>` +
  `<div class="fib-line" data-for="log">${check('log', 'Fib levels based on log scale')}</div>` +
  `<div class="fib-prices"></div></div>` +
  `<div class="prompt-actions"><button class="btn" type="button" data-cancel>Cancel</button><button class="btn primary" value="ok">Save</button></div>`;

const number = (text: string) => Number(text.trim().replace(',', '.'));

function levelRow(level: FibLevel | undefined, k: number) {
  const row = document.createElement('div');
  row.className = 'fib-level';
  row.innerHTML =
    `<input type="checkbox" aria-label="Show level ${k + 1}" />` +
    `<input type="text" inputmode="decimal" autocomplete="off" spellcheck="false" aria-label="Level ${k + 1}" />` +
    `<input type="color" aria-label="Level ${k + 1} color" />`;
  const [on, value, color] = row.querySelectorAll('input');
  on.checked = !!level?.on;
  value.value = level ? fibName(level.value) : '';
  color.value = level?.color ?? '#8a93a3';
  return row;
}

function readLevels(rows: HTMLElement[]): FibLevel[] {
  const levels: FibLevel[] = [];
  for (const row of rows) {
    const [on, value, color] = row.querySelectorAll('input');
    const ratio = number(value.value);
    if (value.value.trim() !== '' && Number.isFinite(ratio)) {
      levels.push({ value: ratio, color: color.value, on: on.checked });
    }
  }
  return levels;
}

export function editFib(d: Drawing, prices: FibPrice[], logScale: boolean, color: string): Promise<FibEdit | null> {
  const fib = fibOf(d);
  const { title, options } = fibTool(d.kind)!;
  const dialog = document.createElement('dialog');
  dialog.className = 'search prompt fib-dialog';
  dialog.setAttribute('aria-label', `${title} settings`);
  const form = document.createElement('form');
  form.method = 'dialog';
  form.innerHTML = BODY;
  form.querySelector('h3')!.textContent = title;
  for (const el of form.querySelectorAll<HTMLElement>('[data-for]')) {
    el.hidden = !options.includes(el.dataset.for as FibOption);
  }
  dialog.append(form);
  const field = <T extends HTMLInputElement | HTMLSelectElement>(name: string) => form.elements.namedItem(name) as T;
  const box = (name: string) => field<HTMLInputElement>(name);

  const rows = Array.from({ length: FIB_SLOTS }, (_, k) => levelRow(fib.levels[k], k));
  form.querySelector('.fib-levels')!.append(...rows);
  const priceInputs = prices.map((p) => {
    const row = document.createElement('label');
    row.className = 'prompt-field';
    const input = document.createElement('input');
    Object.assign(input, { type: 'text', inputMode: 'decimal', autocomplete: 'off', spellcheck: false, value: p.value });
    row.append(p.label, input);
    return { row, input };
  });
  form.querySelector('.fib-prices')!.append(...priceInputs.map((p) => p.row));

  box('color').value = color;
  box('trend').checked = fib.trend;
  box('left').checked = fib.left;
  box('right').checked = fib.right;
  field('width').value = d.style?.width === undefined ? 'default' : String(d.style.width);
  field('dash').value = d.style?.dash ?? 'solid';
  const themed = fib.oneColor === FIB_THEME_COLOR;
  box('one').checked = !!fib.oneColor;
  box('themed').checked = themed;
  box('oneColor').value = (themed ? undefined : fib.oneColor) ?? fib.levels[0]?.color ?? '#8a93a3';
  const syncOne = () => {
    box('themed').disabled = !box('one').checked;
    box('oneColor').disabled = !box('one').checked || box('themed').checked;
  };
  box('one').addEventListener('change', syncOne);
  box('themed').addEventListener('change', syncOne);
  syncOne();
  box('background').checked = fib.fill > 0;
  box('fill').value = String(Math.round((fib.fill || 0.08) * 100));
  box('reverse').checked = fib.reverse;
  box('prices').checked = fib.prices;
  box('levels').checked = fib.text !== 'none';
  field('text').value = fib.text === 'none' ? 'value' : fib.text;
  field('align').value = fib.align;
  field('rise').value = fib.rise;
  field('size').value = String(fib.size);
  box('log').checked = fib.log;
  box('log').disabled = !logScale && !fib.log;

  const read = (): FibEdit => {
    const width = field('width').value;
    const style: DrawingStyle = {
      dash: field<HTMLSelectElement>('dash').value as DrawingStyle['dash'],
      fib: {
        levels: readLevels(rows),
        trend: box('trend').checked,
        left: box('left').checked,
        right: box('right').checked,
        fill: box('background').checked ? Number(box('fill').value) / 100 : 0,
        oneColor: !box('one').checked ? undefined : box('themed').checked ? FIB_THEME_COLOR : box('oneColor').value,
        reverse: box('reverse').checked,
        prices: box('prices').checked,
        text: box('levels').checked ? (field('text').value as 'value' | 'percent') : 'none',
        align: field('align').value as 'left' | 'center' | 'right',
        rise: field('rise').value as 'top' | 'middle' | 'bottom',
        size: Number(field('size').value),
        log: box('log').checked,
      },
    };
    if (width !== 'default') {
      style.width = Number(width);
    }
    if (box('color').value !== color) {
      style.color = box('color').value;
    }
    return { prices: typedPrices(prices.map((p) => p.value), priceInputs.map((p) => p.input.value)), style };
  };
  const opened = JSON.stringify(read());

  form.querySelector('[data-cancel]')!.addEventListener('click', () => dialog.close());
  [...form.querySelectorAll('input')].find((input) => !input.closest('[hidden]'))!.autofocus = true;
  document.body.append(dialog);
  dialog.returnValue = '';
  dialog.showModal();

  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        if (dialog.returnValue !== 'ok') {
          resolve(null);
          return;
        }
        const edit = read();
        resolve(JSON.stringify(edit) === opened ? null : edit);
      },
      { once: true },
    );
  });
}
