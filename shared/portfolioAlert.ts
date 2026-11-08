// The one rule on the one portfolio: the server says when the day's loss on the whole of it reaches `lossOver`
// dollars, or any holding moves `moveOver` percent either way, with the browser closed.
export interface PortfolioAlert {
  lossOver: number | null;
  moveOver: number | null;
  active: boolean;
  created: number;
  message?: string;
}

const threshold = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v) && v > 0);

export function parsePortfolioAlert(body: unknown): PortfolioAlert | null {
  const a = (body ?? null) as Partial<PortfolioAlert> | null;
  const valid =
    a !== null &&
    typeof a === 'object' &&
    threshold(a.lossOver) &&
    threshold(a.moveOver) &&
    (a.lossOver !== null || a.moveOver !== null) &&
    typeof a.active === 'boolean' &&
    typeof a.created === 'number' &&
    Number.isFinite(a.created) &&
    (a.message === undefined || (typeof a.message === 'string' && a.message.length <= 500));
  if (!valid) {
    return null;
  }
  return { lossOver: a.lossOver!, moveOver: a.moveOver!, active: a.active!, created: a.created!, ...(a.message ? { message: a.message } : {}) };
}

export const dollars = (v: number) => `${v < 0 ? '−' : ''}$${Math.abs(Math.round(v)).toLocaleString('en-US')}`;

export const signedDollars = (v: number) => (v > 0 ? `+${dollars(v)}` : dollars(v));

export const describePortfolioAlert = (a: PortfolioAlert) =>
  [a.lossOver !== null && `Day loss over ${dollars(a.lossOver)}`, a.moveOver !== null && `any holding ±${a.moveOver}%`]
    .filter((s): s is string => typeof s === 'string')
    .join(' · ');
