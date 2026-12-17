import { describe, expect, it } from 'vitest';
import { cotTicker } from './cot.ts';
import { cftcCode, indexFred, indexSource } from './indices.ts';
import { resolvePineSymbol } from './pineSymbol.ts';

describe('Commitments of Traders series', () => {
  it('charts a COT ticker from the CFTC, and gives each futures market its code', () => {
    expect(cotTicker('COT2:088691_F_MMP_L')).toBe('COT2_088691_F_MMP_L');
    expect(resolvePineSymbol('COT2:088691_F_MMP_L')).toBe('INDEX:COT2_088691_F_MMP_L');
    expect(resolvePineSymbol('COT4:13874A_F_OI')).toBeNull();
    expect(resolvePineSymbol('COT:SPX_F_OI')).toBeNull();
    expect(indexFred('INDEX:COT2_088691_F_MMP_L')).toBe('cot:COT2_088691_F_MMP_L');
    expect(indexSource('INDEX:COT2_088691_F_MMP_L')).toBe('CFTC');
    expect(cftcCode('INDEX:GOLD')).toBe('088691');
    expect(cftcCode('INDEX:COT2_088691_F_MMP_L')).toBe('088691');
    expect(cftcCode('INDEX:USDKRW')).toBeNull();
  });
});
