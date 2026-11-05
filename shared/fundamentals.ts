export interface Period {
  // The period's last day, YYYY-MM-DD.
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

// An earnings release (an 8-K under item 2.02): when it was filed, and the quarter it most likely reports.
export interface EarningsRelease {
  t: number;
  quarter: Period | null;
}

// What the filings had said by the day one was filed: the trailing twelve months, and the latest shares and equity.
export interface Known {
  // YYYY-MM-DD.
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

export interface Fundamentals {
  symbol: string;
  cik: number;
  name: string;
  industry: string;
  category: string;
  // Month and day the fiscal year ends, MMDD.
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
  // Oldest first.
  known: Known[];
  earnings: EarningsRelease[];
}

export interface FundHolding {
  name: string;
  // Of the fund's net assets.
  weight: number;
}

// A fund's holdings from its latest N-PORT report to SEC.
export interface Fund {
  symbol: string;
  name: string;
  // The report's date (YYYY-MM-DD), which its holdings and prices are as of.
  asOf: string;
  url: string;
  count: number;
  top: FundHolding[];
  // The stocks' price over the earnings they made in the twelve months to their latest filings, at the report's prices.
  pe: number | null;
  // How much of the fund's net assets that P/E counts.
  covered: number;
}
