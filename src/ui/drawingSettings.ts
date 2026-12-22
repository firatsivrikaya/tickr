import type { Chart } from '../chart/Chart';
import {
  colorOf,
  drawingPrices,
  fibTool,
  isNote,
  isPosition,
  LABEL_H,
  LABEL_V,
  labelable,
  LINE_ENDS,
  LINE_STATS,
  lineEnds,
  setDrawingPrices,
  styleable,
  typedPrices,
  type DashStyle,
  type DrawingKind,
  type DrawingStyle,
  type LineEnd,
} from '../chart/drawings';
import { pricePrecision } from '../chart/format';
import { editFib } from './fibSettings';
import { promptDialog, promptFields, type PromptField } from './prompt';

export interface DrawingEditor {
  chart: Chart;
  dialog: HTMLDialogElement;
  remember(kind: DrawingKind, style: DrawingStyle): void;
}

const WIDTHS = ['1', '2', '3', '4'];
const DASHES: readonly DashStyle[] = ['solid', 'dashed', 'dotted'];

export async function editDrawing({ chart, dialog, remember }: DrawingEditor, id: string) {
  const d = chart.getDrawing(id);
  if (!d) {
    return;
  }
  const prices = drawingPrices(d);
  if (fibTool(d.kind)) {
    const shown = prices.map(({ label, price }) => ({ label, value: price.toFixed(pricePrecision(price)) }));
    const edit = await editFib(d, shown, chart.scaleMode === 'log', colorOf(chart.colors, d));
    if (edit) {
      chart.updateDrawing(id, (x) => {
        setDrawingPrices(x, edit.prices);
        return { ...x, style: { ...x.style, ...edit.style } };
      });
      remember(d.kind, { ...edit.style, fib: { ...edit.style.fib, log: false } });
    }
    return;
  }
  const fields: PromptField[] = prices.map(({ label, price }) => ({ label, value: price.toFixed(pricePrecision(price)), inputMode: 'decimal' }));
  if (labelable(d.kind)) {
    fields.push(
      { label: 'Text', value: d.label ?? '' },
      { label: 'Horizontal', value: d.labelH ?? 'center', options: LABEL_H },
      { label: 'Vertical', value: d.labelV ?? 'top', options: LABEL_V },
    );
  }
  const styled = fields.length;
  const color = colorOf(chart.colors, d);
  const width = d.style?.width === undefined ? 'default' : String(d.style.width);
  const dash = d.style?.dash ?? 'solid';
  if (styleable(d.kind)) {
    fields.push({ label: 'Color', value: color, color: true });
    fields.push({ label: isNote(d) ? 'Size' : 'Width', value: width, options: d.style?.width === undefined ? ['default', ...WIDTHS] : WIDTHS });
    if (!isNote(d)) {
      fields.push({ label: 'Line', value: dash, options: DASHES });
    }
  }
  const ends = lineEnds(d);
  const stats = LINE_STATS.filter((s) => d.style?.stats?.includes(s)).join();
  if (ends) {
    fields.push(
      { label: '#1 end', value: ends[0], options: LINE_ENDS },
      { label: '#2 end', value: ends[1], options: LINE_ENDS },
      { label: 'Stats', value: stats, checks: LINE_STATS },
    );
  }
  if (fields.length === 0) {
    return;
  }
  const values = await promptFields(dialog, 'Settings', fields);
  if (values) {
    const typed = typedPrices(fields.slice(0, prices.length).map((f) => f.value), values.slice(0, prices.length));
    const chosen = new Map(fields.slice(styled).map((f, i) => [f.label, values[styled + i]]));
    const patch: DrawingStyle = {};
    const picked = chosen.get('Color');
    if (picked && picked !== color) {
      patch.color = picked;
    }
    const wide = chosen.get('Width') ?? chosen.get('Size');
    if (wide && wide !== width) {
      patch.width = Number(wide);
    }
    const line = DASHES.find((a) => a === chosen.get('Line'));
    if (line && line !== dash) {
      patch.dash = line;
    }
    if (ends) {
      const picked = [chosen.get('#1 end'), chosen.get('#2 end')] as [LineEnd, LineEnd];
      if (picked.join() !== ends.join()) {
        patch.ends = picked;
      }
      const shown = chosen.get('Stats')!;
      if (shown !== stats) {
        patch.stats = LINE_STATS.filter((s) => shown.split(',').includes(s));
      }
    }
    const restyled = Object.keys(patch).length > 0;
    chart.updateDrawing(id, (x) => {
      setDrawingPrices(x, typed);
      if (labelable(x.kind)) {
        const [text, h, vAlign] = values.slice(prices.length);
        x.label = text || undefined;
        x.labelH = LABEL_H.find((a) => a === h && a !== 'center');
        x.labelV = LABEL_V.find((a) => a === vAlign && a !== 'top');
      }
      return restyled ? { ...x, style: { ...x.style, ...patch } } : x;
    });
    if (restyled) {
      remember(d.kind, patch);
    }
  }
}

export async function sizePosition({ chart, dialog }: DrawingEditor, id: string) {
  const d = chart.getDrawing(id);
  if (!d || !isPosition(d)) {
    return;
  }
  const account = await promptDialog(dialog, 'Account size (0 to clear)', d.account ? String(d.account) : '', 'Next');
  if (account === null) {
    return;
  }
  const risk = await promptDialog(dialog, 'Risk per trade (%)', String(d.risk ?? 1), 'Apply');
  if (risk === null) {
    return;
  }
  const number = (text: string | null) => {
    const n = Number(text?.replace(/[,%\s]/g, ''));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  chart.updateDrawing(id, (x) => (isPosition(x) ? { ...x, account: number(account), risk: number(risk) } : x));
}
