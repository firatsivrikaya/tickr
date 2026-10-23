export const money = (v: number) =>
  Number.isFinite(v) ? `${v < 0 ? '−' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';
// To the cent first, so float dust doesn't show as "+$0.00" or colour a flat result.
export const cents = (v: number) => Math.round(v * 100) / 100 || 0;
export const signedMoney = (v: number) => (cents(v) > 0 ? `+${money(cents(v))}` : money(cents(v)));
export const tone = (v: number) => (cents(v) > 0 ? 'up' : cents(v) < 0 ? 'down' : '');
export const qtyText = (q: number) => String(Number(Math.abs(q).toPrecision(8)));
