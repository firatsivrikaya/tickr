export const TENORS = ['1M', '1.5M', '2M', '3M', '4M', '6M', '1Y', '2Y', '3Y', '5Y', '7Y', '10Y', '20Y', '30Y'] as const;

export interface YieldCurve {
  on: string;
  day: string;
  yields: (number | null)[];
}
