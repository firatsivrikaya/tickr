export type Cell = string | number | undefined | { value: number; as: 'money' | 'percent' | 'date' };

export interface Sheet {
  name: string;
  // The first row is the header. Column widths are in characters.
  widths: number[];
  rows: Cell[][];
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const HEADER = 1;
const STYLE = { money: 2, percent: 3, date: 4 };
const MAX_ROWS = 1_048_576;
// Excel counts days from 1899-12-30.
const EPOCH_DAYS = 25_569;
const DAY = 86_400_000;

const STYLES =
  `<styleSheet xmlns="${MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/></numFmts>` +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  [4, 10, 164].map((id) => `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join('') +
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

// XML 1.0 has no way to write most control characters, even escaped.
const text = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const column = (i: number): string => (i < 26 ? '' : column(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

function cellXml(cell: Cell, at: string, header: boolean) {
  if (typeof cell === 'string') {
    return cell && `<c r="${at}"${header ? ` s="${HEADER}"` : ''} t="inlineStr"><is><t xml:space="preserve">${text(cell)}</t></is></c>`;
  }
  const value = typeof cell === 'object' ? cell.value : cell;
  if (value === undefined || !Number.isFinite(value)) {
    return '';
  }
  if (typeof cell !== 'object') {
    return `<c r="${at}"><v>${value}</v></c>`;
  }
  return `<c r="${at}" s="${STYLE[cell.as]}"><v>${cell.as === 'date' ? value / DAY + EPOCH_DAYS : value}</v></c>`;
}

function sheetXml({ widths, rows }: Sheet) {
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  const body = rows
    .slice(0, MAX_ROWS)
    .map((row, r) => `<row r="${r + 1}">${row.map((cell, c) => cellXml(cell, `${column(c)}${r + 1}`, r === 0)).join('')}</row>`);
  return (
    `${XML}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${cols}</cols><sheetData>${body.join('')}</sheetData></worksheet>`
  );
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return c;
});

function crc32(data: Uint8Array) {
  let c = 0xffffffff;
  for (const b of data) {
    c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const deflate = async (data: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());

const fields = (list: [size: 2 | 4, value: number][]) => {
  const out = new DataView(new ArrayBuffer(list.reduce((s, [size]) => s + size, 0)));
  let at = 0;
  for (const [size, value] of list) {
    if (size === 2) {
      out.setUint16(at, value, true);
    } else {
      out.setUint32(at, value, true);
    }
    at += size;
  }
  return new Uint8Array(out.buffer);
};

async function zip(files: [name: string, content: string][]) {
  const encoder = new TextEncoder();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const directory: Uint8Array<ArrayBuffer>[] = [];
  const sizeOf = (list: Uint8Array[]) => list.reduce((s, p) => s + p.length, 0);
  for (const [path, content] of files) {
    const name = encoder.encode(path);
    const data = encoder.encode(content);
    const packed = await deflate(data);
    // Version 2.0, UTF-8 names, deflated, dated 1980-01-01, the format's first day.
    const shared: [2 | 4, number][] = [
      [2, 20], [2, 0x800], [2, 8], [2, 0], [2, 0x21], [4, crc32(data)], [4, packed.length], [4, data.length], [2, name.length], [2, 0],
    ];
    const offset = sizeOf(parts);
    parts.push(fields([[4, 0x04034b50], ...shared]), name, packed);
    directory.push(fields([[4, 0x02014b50], [2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), name);
  }
  const end = fields([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, sizeOf(directory)], [4, sizeOf(parts)], [2, 0]]);
  return new Blob([...parts, ...directory, end], { type: `${TYPE}.sheet` });
}

export function workbook(sheets: Sheet[]) {
  const ids = sheets.map((_, i) => i + 1);
  const part = (path: string, type: string) => `<Override PartName="/${path}" ContentType="${TYPE}.${type}+xml"/>`;
  return zip([
    [
      '[Content_Types].xml',
      `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>${part('xl/workbook.xml', 'sheet.main')}${part('xl/styles.xml', 'styles')}` +
        `${ids.map((i) => part(`xl/worksheets/sheet${i}.xml`, 'worksheet')).join('')}</Types>`,
    ],
    [
      '_rels/.rels',
      `${XML}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      'xl/workbook.xml',
      `${XML}<workbook xmlns="${MAIN}" xmlns:r="${RELS}"><sheets>` +
        `${sheets.map((s, i) => `<sheet name="${text(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `${XML}<Relationships xmlns="${PACKAGE}/relationships">` +
        `${ids.map((i) => `<Relationship Id="rId${i}" Type="${RELS}/worksheet" Target="worksheets/sheet${i}.xml"/>`).join('')}` +
        `<Relationship Id="rId${sheets.length + 1}" Type="${RELS}/styles" Target="styles.xml"/></Relationships>`,
    ],
    ['xl/styles.xml', XML + STYLES],
    ...sheets.map((s, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ]);
}
