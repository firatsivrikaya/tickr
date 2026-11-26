import type { WireBar } from '../shared/stocks.ts';
import { HttpError } from './http.ts';

const DAY = 86_400_000;
const YEAR = 365.25 * DAY;

interface MetalFund {
  symbol: string;
  ounces: number;
  fee: number;
  since: number;
}

// A share of each fund began as a set weight of metal, and the fund pays its yearly fee out of that metal. So the
// weight behind a share on any day is known, and the share's price divided by it is the price of an ounce. SLV's
// weight is the one after its 10-for-1 split, as its split-adjusted prices are.
const FUNDS: Record<string, MetalFund> = {
  GOLD: { symbol: 'GLD', ounces: 0.1, fee: 0.004, since: Date.UTC(2004, 10, 18) },
  SILVER: { symbol: 'SLV', ounces: 1, fee: 0.005, since: Date.UTC(2006, 3, 28) },
};

const ouncesPerShare = (fund: MetalFund, t: number) => fund.ounces * Math.exp((-fund.fee * (t - fund.since)) / YEAR);
const cents = (price: number) => Math.round(price * 100) / 100;

export type ShareBars = (ticker: string) => Promise<WireBar[]> | null;

export class OunceDaily {
  private readonly shareBars: ShareBars;

  constructor(shareBars: ShareBars) {
    this.shareBars = shareBars;
  }

  async bars(series: string): Promise<WireBar[]> {
    const fund = Object.hasOwn(FUNDS, series) ? FUNDS[series] : null;
    if (!fund) {
      throw new HttpError(404, 'Unknown series');
    }
    const shares = await this.shareBars(fund.symbol);
    if (!shares) {
      throw new HttpError(503, 'Ounce prices before the perp need US stock data');
    }
    if (shares.length === 0) {
      throw new HttpError(502, `No ${fund.symbol} bars`);
    }
    return shares.map((b) => {
      const ounces = ouncesPerShare(fund, b.t);
      return { t: Math.floor(b.t / DAY) * DAY, o: cents(b.o / ounces), h: cents(b.h / ounces), l: cents(b.l / ounces), c: cents(b.c / ounces), v: 0 };
    });
  }
}
