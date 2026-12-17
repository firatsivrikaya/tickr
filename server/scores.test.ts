import { describe, expect, it } from 'vitest';
import type { Facts } from './fundamentals.ts';
import { scoresOf } from './scores.ts';

const ENDS = ['2023-12-31', '2024-12-31', '2025-12-31'];
const held = (...vals: number[]) => ({ units: { USD: vals.map((val, i) => ({ end: ENDS[i], val, form: '10-K' })) } });
const during = (unit: string, ...vals: number[]) => ({
  units: { [unit]: vals.map((val, i) => ({ start: `${ENDS[i].slice(0, 4)}-01-01`, end: ENDS[i], val, form: '10-K' })) },
});
const MANUFACTURER = 3571;

const company: Facts = {
  Assets: held(1000, 1000, 1000),
  AssetsCurrent: held(400, 400, 500),
  LiabilitiesCurrent: held(200, 200, 200),
  Liabilities: held(500, 500, 400),
  RetainedEarningsAccumulatedDeficit: held(100, 200, 300),
  LongTermDebtNoncurrent: held(200, 200, 100),
  AccountsReceivableNetCurrent: held(100, 100, 100),
  PropertyPlantAndEquipmentNet: held(300, 300, 300),
  Revenues: during('USD', 1000, 1000, 1000),
  GrossProfit: during('USD', 400, 400, 500),
  OperatingIncomeLoss: during('USD', 100, 100, 200),
  NetIncomeLoss: during('USD', 80, 80, 150),
  NetCashProvidedByUsedInOperatingActivities: during('USD', 100, 100, 250),
  Depreciation: during('USD', 50, 50, 50),
  SellingGeneralAndAdministrativeExpense: during('USD', 200, 200, 200),
  WeightedAverageNumberOfSharesOutstandingBasic: during('shares', 100, 100, 100),
};

describe('company health scores', () => {
  it('works out Altman’s Z but for the term that moves with the price', () => {
    const { z } = scoresOf(company, MANUFACTURER)!;
    expect(z!.rest).toBeCloseTo(1.2 * 0.3 + 1.4 * 0.3 + 3.3 * 0.2 + 1);
    expect(z!.liabilities).toBe(400);
  });

  it('takes liabilities as assets less equity when a filing gives no total', () => {
    const { Liabilities: _, ...rest } = company;
    expect(scoresOf({ ...rest, StockholdersEquity: held(500, 500, 650) }, MANUFACTURER)!.z!.liabilities).toBe(350);
  });

  it('runs Piotroski’s nine tests on the last two annual reports', () => {
    const { year, f } = scoresOf(company, MANUFACTURER)!;
    expect(year).toBe('2025-12-31');
    expect(f!.map((t) => t.pass)).toEqual([true, true, true, true, true, true, true, true, false]);
  });

  it('works out Beneish’s M from its eight indexes', () => {
    const m = -4.84 + 0.92 * 1 + 0.528 * (0.4 / 0.5) + 0.404 * (0.2 / 0.3) + 0.892 * 1 + 0.115 * 1 - 0.172 * 1 + 4.679 * -0.1 - 0.327 * (0.3 / 0.4);
    expect(scoresOf(company, MANUFACTURER)!.m).toBeCloseTo(m);
  });

  it('never compares two years under names that count different things', () => {
    const { LongTermDebtNoncurrent: _, ...rest } = company;
    const renamed = { ...rest, LongTermDebtNoncurrent: { units: { USD: [{ end: ENDS[1], val: 200 }] } }, LongTermDebt: { units: { USD: [{ end: ENDS[2], val: 150 }] } } };
    expect(scoresOf(renamed, MANUFACTURER)!.f![4].pass).toBeNull();
  });

  it('leaves a score out when a figure it needs is missing, and all of them for banks and insurers', () => {
    const { AccountsReceivableNetCurrent: _, ...rest } = company;
    expect(scoresOf(rest, MANUFACTURER)!.m).toBeNull();
    expect(scoresOf({}, MANUFACTURER)).toEqual({ year: null, z: null, f: null, m: null });
    expect(scoresOf(company, 6021)).toBeNull();
  });
});
