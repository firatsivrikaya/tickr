import { defaultLook, shownColors, type LookColor, type ThemeName } from '../chart/look';
import type { Settings } from '../store';

export const CHART_OPTIONS = [
  'look',
  'countdown',
  'events',
  'holdingLine',
  'tradeMarks',
  'liquidations',
  'touchOffset',
  'timeZone',
  'typeface',
  'cryptoSource',
] as const;
export type ChartOptions = Pick<Settings, (typeof CHART_OPTIONS)[number]>;

const swatch = (color: LookColor, label: string) => `<input type="color" data-color="${color}" aria-label="${label}" title="${label}" />`;
const check = (name: string, label: string) => `<label class="fib-check"><input type="checkbox" name="${name}" />${label}</label>`;
const row = (label: string, controls: string) => `<div class="prompt-field">${label}<span class="cs-controls">${controls}</span></div>`;
const select = (name: string, label: string, options: [string, string][]) =>
  row(label, `<select name="${name}" aria-label="${label}">${options.map(([value, text]) => `<option value="${value}">${text}</option>`).join('')}</select>`);
const pair = (label: string, up: LookColor, down: LookColor) => row(label, swatch(up, `${label}, rising`) + swatch(down, `${label}, falling`));

const body = (touch: boolean) =>
  '<h3>Chart settings</h3><div class="fib-body">' +
  `<h4>Candles</h4>${pair('Body', 'bodyUp', 'bodyDown')}${pair('Borders', 'borderUp', 'borderDown')}${pair('Wicks', 'wickUp', 'wickDown')}` +
  `<h4>Canvas</h4>${row('Background', swatch('background', 'Background'))}` +
  `<div class="prompt-field">${check('vertGrid', 'Vertical grid lines')}${swatch('vertGrid', 'Vertical grid lines color')}</div>` +
  `<div class="prompt-field">${check('horzGrid', 'Horizontal grid lines')}${swatch('horzGrid', 'Horizontal grid lines color')}</div>` +
  row(
    'Crosshair',
    '<select name="crosshair" aria-label="Crosshair line"><option value="solid">Solid</option><option value="dashed">Dashed</option>' +
      `<option value="dotted">Dotted</option></select>${swatch('crosshair', 'Crosshair color')}`,
  ) +
  `<h4>Price scale</h4>${check('priceLine', 'Last price line')}${check('symbolLabel', 'Symbol name on the last price')}${check('countdown', 'Countdown to bar close')}` +
  `${check('previousClose', 'Previous day’s close')}${check('highLow', 'High and low on screen')}${touch ? '' : check('plusButton', 'Plus button at the crosshair')}` +
  `<h4>On the chart</h4>${check('events', 'Earnings, dividends and splits')}${check('holdingLine', 'Holding average')}${check('tradeMarks', 'Trade marks')}` +
  `${check('liquidations', 'Liquidations on perpetuals')}` +
  `<h4>General</h4>${select('timeZone', 'Time zone', [['exchange', 'Exchange'], ['local', 'Local'], ['utc', 'UTC']])}` +
  select('typeface', 'Font', [['inter', 'Inter'], ['system', 'System font']]) +
  select('cryptoSource', 'Crypto data', [['auto', 'Auto'], ['binance', 'Binance'], ['okx', 'OKX']]) +
  row('US stock data', '<button class="btn" type="button" data-keys>Alpaca keys…</button>') +
  (touch ? check('touchOffset', 'Draw above the finger') : '') +
  '</div><div class="prompt-actions"><button class="btn" type="button" data-reset>Reset look</button><span class="spacer"></span>' +
  '<button class="btn" type="button" data-cancel>Cancel</button><button class="btn primary" value="ok">Save</button></div>';

export function editChartSettings(
  current: ChartOptions,
  theme: ThemeName,
  touch: boolean,
  apply: (options: ChartOptions) => void,
  openKeys: () => void,
): Promise<void> {
  const dialog = document.createElement('dialog');
  dialog.className = 'search prompt chart-settings';
  dialog.setAttribute('aria-label', 'Chart settings');
  const form = document.createElement('form');
  form.method = 'dialog';
  form.innerHTML = body(touch);
  dialog.append(form);

  let draft = structuredClone(current);
  const swatches = [...form.querySelectorAll<HTMLInputElement>('[data-color]')];
  const fields = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name]')];
  const show = () => {
    const colors = shownColors(theme, draft.look);
    for (const input of swatches) {
      input.value = colors[input.dataset.color as LookColor];
    }
    const values: Record<string, unknown> = { ...draft, ...draft.look };
    for (const field of fields) {
      if (field instanceof HTMLInputElement) {
        field.checked = values[field.name] === true;
      } else {
        field.value = String(values[field.name]);
      }
    }
  };
  const change = (next: ChartOptions) => {
    draft = next;
    show();
    apply(draft);
  };

  form.addEventListener('input', (e) => {
    const field = e.target as HTMLInputElement | HTMLSelectElement;
    const { look } = draft;
    const picked = field.dataset.color;
    if (picked) {
      change({ ...draft, look: { ...look, colors: { ...look.colors, [theme]: { ...look.colors[theme], [picked]: field.value } } } });
      return;
    }
    const value = field instanceof HTMLInputElement ? field.checked : field.value;
    change(Object.hasOwn(look, field.name) ? { ...draft, look: { ...look, [field.name]: value } } : { ...draft, [field.name]: value });
  });
  form.querySelector('[data-reset]')!.addEventListener('click', () =>
    change({ ...draft, look: { ...defaultLook(), colors: { ...draft.look.colors, [theme]: {} } } }),
  );
  form.querySelector('[data-keys]')!.addEventListener('click', openKeys);
  form.querySelector('[data-cancel]')!.addEventListener('click', () => dialog.close());
  dialog.addEventListener('keydown', (e) => e.stopPropagation());

  show();
  swatches[0].autofocus = true;
  document.body.append(dialog);
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        if (dialog.returnValue !== 'ok') {
          apply(current);
        }
        resolve();
      },
      { once: true },
    );
  });
}
