import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { defaultParams } from './indicators/registry';
import { randomCandles, run, script } from './pine/testkit';
import { reportSheets } from './ui/strategySheets';
import { monthlyReturns } from './ui/strategyStats';
import { workbook } from './xlsx';

const text = new TextDecoder();

async function open(blob: Blob) {
  const data = await blob.arrayBuffer();
  const view = new DataView(data);
  const end = data.byteLength - 22;
  const files = new Map<string, string>();
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    const length = view.getUint16(at + 28, true);
    const start = view.getUint32(at + 42, true) + 30 + length;
    const packed = new Blob([data.slice(start, start + view.getUint32(at + 20, true))]);
    const name = text.decode(data.slice(at + 46, at + 46 + length));
    files.set(name, await new Response(packed.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text());
    at += 46 + length;
  }
  return files;
}

const { DOMParser } = new JSDOM().window;
const parse = (files: Map<string, string>, path: string) => {
  const xml = new DOMParser().parseFromString(files.get(path)!, 'application/xml');
  expect(xml.querySelector('parsererror')).toBeNull();
  return xml;
};
const cell = (xml: Document, at: string) => xml.querySelector(`c[r="${at}"]`);

describe('an Excel workbook', () => {
  it('keeps numbers, percentages and dates as values, and any text as it was', async () => {
    const files = await open(
      await workbook([
        { name: 'A & B', widths: [10], rows: [['Head'], ['<b>"&\u0001 é'], [1.5, undefined, { value: 0.25, as: 'percent' }], [{ value: Date.UTC(2026, 0, 1, 12), as: 'date' }, NaN, Infinity]] },
      ]),
    );
    expect(parse(files, 'xl/workbook.xml').querySelector('sheet')!.getAttribute('name')).toBe('A & B');
    const sheet = parse(files, 'xl/worksheets/sheet1.xml');
    expect(cell(sheet, 'A2')!.textContent).toBe('<b>"& é');
    expect(cell(sheet, 'A3')!.textContent).toBe('1.5');
    expect(cell(sheet, 'C3')!.textContent).toBe('0.25');
    // 1 January 2026 is day 46023 in Excel's count.
    expect(cell(sheet, 'A4')!.textContent).toBe('46023.5');
    expect(['B3', 'B4', 'C4'].map((at) => cell(sheet, at))).toEqual([null, null, null]);
  });

  it('lists every trade of a strategy with its running profit', async () => {
    const def = script('//@version=5\nstrategy("s")\nif bar_index % 10 == 1\n    strategy.entry("L", strategy.long, comment = "a<b")\nif bar_index % 10 == 5\n    strategy.close("L")').def('s');
    const report = run(def, randomCandles(95), defaultParams(def)).strategy!;
    const months = monthlyReturns(report.equity, report.metrics.initialCapital, () => 2026 * 12);
    const files = await open(await workbook(reportSheets('Test', report, months)));
    const sheet = parse(files, 'xl/worksheets/sheet4.xml');
    expect(sheet.querySelectorAll('row')).toHaveLength(1 + report.trades.length + report.open.length);
    expect(Number(cell(sheet, `M${1 + report.trades.length}`)!.textContent)).toBeCloseTo(report.metrics.netProfit, 9);
    expect(cell(sheet, 'E2')!.textContent).toBe('a<b');
    expect(cell(sheet, `H${2 + report.trades.length}`)!.textContent).toBe('Open');
    expect(cell(parse(files, 'xl/worksheets/sheet3.xml'), 'A2')!.textContent).toBe('2026-01');
  });
});
