import { newYorkDay } from './sessions';
import type { Ticker, TradingSession } from './types';

export type MarketPhase = 'pre' | 'open' | 'post' | 'closed';

export interface MarketState {
  phase: MarketPhase;
  // When the current phase ends, and the regular open of the next session (null if the calendar runs out).
  changesAt: number | null;
  nextOpen: number | null;
  holiday: boolean;
}

function skippedWeekday(sessions: TradingSession[], now: number) {
  const today = newYorkDay(now);
  const weekday = (today + 4) % 7;
  return weekday !== 0 && weekday !== 6 && !sessions.some((s) => newYorkDay(s.close) === today);
}

export function marketState(sessions: TradingSession[], now: number): MarketState {
  const next = sessions.find((s) => s.postClose > now);
  if (!next || now < next.preOpen) {
    return {
      phase: 'closed',
      changesAt: next?.preOpen ?? null,
      nextOpen: next?.open ?? null,
      holiday: !!next && skippedWeekday(sessions, now),
    };
  }
  if (now < next.open) {
    return { phase: 'pre', changesAt: next.open, nextOpen: next.open, holiday: false };
  }
  const following = sessions.find((s) => s.preOpen > next.preOpen)?.open ?? null;
  if (now < next.close) {
    return { phase: 'open', changesAt: next.close, nextOpen: following, holiday: false };
  }
  return { phase: 'post', changesAt: next.postClose, nextOpen: following, holiday: false };
}

export interface ExtendedQuote {
  label: 'Pre-market' | 'After hours' | 'Overnight';
  price: number;
  change: number;
  changePct: number;
  delayed?: boolean;
}

// The extended-hours price to show beside a regular-hours chart, as other platforms do: a pre-market trade measured
// from the previous close, or an after-hours trade measured from that day's regular close. It shows only while that
// session runs, or the overnight one; with the market shut there is no such price to show.
export function extendedQuote(sessions: TradingSession[], ticker: Ticker, now: number): ExtendedQuote | null {
  const { phase } = marketState(sessions, now);
  if (phase === 'open') {
    return null;
  }
  const at = ticker.time ?? now;
  if (ticker.extended === 'overnight') {
    return sinceClose('Overnight', ticker);
  }
  if (phase === 'closed') {
    return null;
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
