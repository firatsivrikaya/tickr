import type { TradingSession } from './types';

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
  if (now < next.open) return { phase: 'pre', changesAt: next.open, nextOpen: next.open };
  const following = sessions.find((s) => s.preOpen > next.preOpen)?.open ?? null;
  if (now < next.close) return { phase: 'open', changesAt: next.close, nextOpen: following };
  return { phase: 'post', changesAt: next.postClose, nextOpen: following };
}
