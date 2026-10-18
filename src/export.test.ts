import { describe, expect, it } from 'vitest';
import { fileStem, toCsv } from './export';

describe('toCsv', () => {
  it('joins rows with CRLF and quotes cells that need it', () => {
    expect(toCsv(['a', 'b'], [['1', 'x,y'], ['say "hi"', '']])).toBe('a,b\r\n1,"x,y"\r\n"say ""hi""",\r\n');
  });
});

describe('fileStem', () => {
  it('names files after the symbol, interval and UTC minute', () => {
    expect(fileStem('BTCUSDT', '1h', new Date(Date.UTC(2026, 9, 18, 9, 5)))).toBe('BTCUSDT_1h_20261018-0905');
  });
});
