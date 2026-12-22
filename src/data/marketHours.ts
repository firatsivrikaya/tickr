import { newYorkDay } from './sessions';
import type { Ticker, TradingSession } from './types';

export type MarketPhase = 'pre' | 'open' | 'post' | 'closed';

export interface MarketState {
  phase: MarketPhase;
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

// A pre-market or overnight price already counts towards the next day, so its change isn't the last bar's.
export function headline(close: number, ticker: Ticker | null) {
  if (ticker?.extended === 'pre' || ticker?.extended === 'overnight') {
    return { price: ticker.price, changePct: ticker.changePct };
  }
  const previous = ticker ? ticker.price - ticker.change : NaN;
  return { price: close, changePct: previous > 0 ? (close / previous - 1) * 100 : NaN };
}
