export interface Period {
  end: string;
  revenue: number | null;
  netIncome: number | null;
  eps: number | null;
}

export interface Filing {
  form: string;
  date: string;
  url: string;
}

export interface EarningsRelease {
  t: number;
  quarter: Period | null;
  // A later release carries the quarter's results: Tesla files its delivery counts weeks before them.
  early?: boolean;
}

export interface Known {
  filed: string;
  revenue: number | null;
  netIncome: number | null;
  eps: number | null;
  shares: number | null;
  equity: number | null;
}

export interface FundamentalSummary {
  shares: number | null;
  eps: number | null;
  dividendPerShare: number | null;
}

// Company health from SEC filings: Altman's Z on the latest balance sheet, Piotroski's F and Beneish's M on the last
// two annual reports. Null where a filing lacks a figure the score needs.
export interface Scores {
  year: string | null;
  z: { rest: number; liabilities: number } | null;
  f: { name: string; pass: boolean | null }[] | null;
  m: number | null;
}

export interface Fundamentals {
  symbol: string;
  cik: number;
  name: string;
  industry: string;
  category: string;
  fiscalYearEnd: string;
  ttm: {
    revenue: number | null;
    grossProfit: number | null;
    operatingIncome: number | null;
    netIncome: number | null;
    eps: number | null;
    dividendPerShare: number | null;
    operatingCashFlow: number | null;
    capex: number | null;
  };
  shares: number | null;
  balance: {
    asOf: string | null;
    assets: number | null;
    liabilities: number | null;
    equity: number | null;
    cash: number | null;
    debt: number | null;
  };
  quarters: Period[];
  years: Period[];
  filings: Filing[];
  known: Known[];
  earnings: EarningsRelease[];
  scores: Scores | null;
}

export interface FundHolding {
  name: string;
  weight: number;
}

export interface Fund {
  symbol: string;
  name: string;
  asOf: string;
  url: string;
  count: number;
  top: FundHolding[];
  pe: number | null;
  covered: number;
}
