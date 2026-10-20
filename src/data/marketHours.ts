import type { Ticker, TradingSession } from './types';

export type MarketPhase = 'pre' | 'open' | 'post' | 'closed';

export interface MarketState {
  phase: MarketPhase;
  // When the current phase ends, and the regular open of the next session (null if the calendar runs out).
  changesAt: number | null;
  nextOpen: number | null;
}

export function marketState(sessions: TradingSession[], now: number): MarketState {
  const next = sessions.find((s) => s.postClose > now);
  if (!next || now < next.preOpen) {
    return { phase: 'closed', changesAt: next?.preOpen ?? null, nextOpen: next?.open ?? null };
  }
  if (now < next.open) {
    return { phase: 'pre', changesAt: next.open, nextOpen: next.open };
  }
  const following = sessions.find((s) => s.preOpen > next.preOpen)?.open ?? null;
  if (now < next.close) {
    return { phase: 'open', changesAt: next.close, nextOpen: following };
  }
  return { phase: 'post', changesAt: next.postClose, nextOpen: following };
}

export interface ExtendedQuote {
  label: 'Pre-market' | 'After hours' | 'Overnight';
  price: number;
  change: number;
  changePct: number;
  delayed?: boolean;
}

// The extended-hours price to show beside a regular-hours chart, as other platforms do: a pre-market trade measured
// from the previous close, or an after-hours trade measured from that day's regular close. It stays up overnight
// until the next pre-market trade, and disappears while the regular session trades.
export function extendedQuote(sessions: TradingSession[], ticker: Ticker, now: number): ExtendedQuote | null {
  if (marketState(sessions, now).phase === 'open') {
    return null;
  }
  const at = ticker.time ?? now;
  if (ticker.extended === 'overnight') {
    return sinceClose('Overnight', ticker);
  }
  const session = sessions.find((s) => s.preOpen <= at && at < s.postClose);
  if (!session) {
    return null;
  }
  if (at < session.open) {
    return { label: 'Pre-market', price: ticker.price, change: ticker.change, changePct: ticker.changePct, delayed: ticker.delayed };
  }
  return at < session.close ? null : sinceClose('After hours', ticker);
}

function sinceClose(label: ExtendedQuote['label'], ticker: Ticker): ExtendedQuote | null {
  if (ticker.regularClose === undefined || ticker.regularClose <= 0) {
    return null;
  }
  const change = ticker.price - ticker.regularClose;
  return { label, price: ticker.price, change, changePct: (change / ticker.regularClose) * 100, delayed: ticker.delayed };
}
