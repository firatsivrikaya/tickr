export interface OptionSide {
  bid: number;
  ask: number;
  last?: number;
  lastAt?: number;
  volume: number;
  openInterest?: number;
  iv?: number;
  delta?: number;
  gamma?: number;
  theta?: number;
  vega?: number;
  computed?: true;
}

export interface OptionRow {
  strike: number;
  call?: OptionSide;
  put?: OptionSide;
}

export interface OptionChain {
  expiries: string[];
  expiry: string | null;
  rows: OptionRow[];
  session: string | null;
  openInterestDay: string | null;
}

export interface OutlookPoint {
  expiry: string;
  iv: number;
  computed?: true;
}

export interface StrikeTotals {
  strike: number;
  callVolume: number;
  putVolume: number;
  callInterest: number;
  putInterest: number;
}

export interface OptionOutlook {
  points: OutlookPoint[];
  strikes: StrikeTotals[];
  session: string | null;
  openInterestDay: string | null;
}

export const HORIZONS = [0, 7, 14, 30, 60, 90, 180, 270, 365, 10_000];
