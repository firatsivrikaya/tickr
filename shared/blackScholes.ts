export const YEAR = 365 * 86_400_000;
const MAX_VOLATILITY = 10;

export interface Greeks {
  iv: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

const density = (x: number) => Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);

// Abramowitz and Stegun 26.2.17, within 7.5e-8.
export function cumulative(x: number): number {
  if (x < 0) {
    return 1 - cumulative(-x);
  }
  const t = 1 / (1 + 0.2316419 * x);
  return 1 - density(x) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
}

export function optionPrice(call: boolean, spot: number, strike: number, years: number, iv: number) {
  const spread = iv * Math.sqrt(years);
  const d1 = Math.log(spot / strike) / spread + spread / 2;
  const value = spot * cumulative(d1) - strike * cumulative(d1 - spread);
  return call ? value : value - spot + strike;
}

export function impliedGreeks(call: boolean, spot: number, strike: number, ms: number, paid: number): Greeks | null {
  const years = ms / YEAR;
  const intrinsic = Math.max(0, call ? spot - strike : strike - spot);
  if (!(years > 0) || paid <= intrinsic || paid >= optionPrice(call, spot, strike, years, MAX_VOLATILITY)) {
    return null;
  }
  let low = 1e-4;
  let high = MAX_VOLATILITY;
  while (high - low > 1e-6) {
    const middle = (low + high) / 2;
    if (optionPrice(call, spot, strike, years, middle) < paid) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return greeksAt(call, spot, strike, years, (low + high) / 2);
}

export function greeksAt(call: boolean, spot: number, strike: number, years: number, iv: number): Greeks {
  const spread = iv * Math.sqrt(years);
  const d1 = Math.log(spot / strike) / spread + spread / 2;
  const at = density(d1);
  return {
    iv,
    delta: cumulative(d1) - (call ? 0 : 1),
    gamma: at / (spot * spread),
    theta: -(spot * at * iv) / (2 * Math.sqrt(years)) / 365,
    vega: (spot * at * Math.sqrt(years)) / 100,
  };
}
