export interface OptionSide {
  bid: number;
  ask: number;
  // The latest trade and its time; a thinly traded contract's can be weeks old.
  last?: number;
  lastAt?: number;
  // Contracts traded in the session the chain is for; zero when the contract last traded before it.
  volume: number;
  openInterest?: number;
  iv?: number;
  delta?: number;
  gamma?: number;
  theta?: number;
  vega?: number;
  // The volatility and greeks are tickr's own, from the quote, where the source has none.
  computed?: true;
}

export interface OptionRow {
  strike: number;
  call?: OptionSide;
  put?: OptionSide;
}

export interface OptionChain {
  // Every expiration listed, soonest first, as YYYY-MM-DD. Empty for a stock without options.
  expiries: string[];
  expiry: string | null;
  rows: OptionRow[];
  // The session the volumes are from, and the day open interest was last counted.
  session: string | null;
  openInterestDay: string | null;
}

export interface OutlookPoint {
  expiry: string;
  // Implied volatility at the strike nearest the price, the mean of the call's and the put's.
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

// How far ahead to look, in calendar days. Zero is the nearest expiration alone.
export const HORIZONS = [0, 7, 14, 30, 60, 90, 180, 270, 365, 10_000];
