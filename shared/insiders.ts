/** What one person bought or sold on the open market in a day, from one Form 4. */
export interface InsiderTrade {
  /** YYYY-MM-DD, as is `filed`. */
  date: string;
  filed: string;
  owner: number;
  name: string;
  role: string;
  isBuy: boolean;
  shares: number;
  /** The average of the day. */
  price: number;
  /** Arranged ahead of time, under SEC's rule 10b5-1. */
  isPlanned: boolean;
  url: string;
}

export interface Insiders {
  trades: InsiderTrade[];
  since: string;
  /** How many filings aren't read yet. */
  left: number;
  failed: boolean;
}
