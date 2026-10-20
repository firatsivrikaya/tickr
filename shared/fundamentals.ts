// A US company's figures from its SEC filings, as tickr's server extracts them.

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

export interface Fundamentals {
  symbol: string;
  cik: number;
  name: string;
  industry: string;
  category: string;
  // Month and day the fiscal year ends, MMDD.
  fiscalYearEnd: string;
  // Trailing twelve months, from the latest annual report and the quarters filed since.
  ttm: {
    revenue: number | null;
    grossProfit: number | null;
    operatingIncome: number | null;
    netIncome: number | null;
    eps: number | null;
    dividendPerShare: number | null;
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
  earnings: EarningsRelease[];
}
