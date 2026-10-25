export const money = (v: number) =>
  Number.isFinite(v) ? `${v < 0 ? '−' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—';
// To the cent first, so float dust doesn't show as "+$0.00" or colour a flat result.
export const cents = (v: number) => Math.round(v * 100) / 100 || 0;
export const signedMoney = (v: number) => (cents(v) > 0 ? `+${money(cents(v))}` : money(cents(v)));
export const tone = (v: number) => (cents(v) > 0 ? 'up' : cents(v) < 0 ? 'down' : '');
export const qtyText = (q: number) => String(Number(Math.abs(q).toPrecision(8)));

// A number as people type it: "212,71" and "212.71" alike, and "1.234,56" or "1,234.56" with thousands. When both
// separators appear the last is the decimal one; a lone separator is always decimal. NaN for anything else.
export function parseDecimal(text: string): number {
  let s = text.trim().replace(/[\s\u00a0'’]/g, '');
  const comma = s.lastIndexOf(',');
  const dot = s.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    s = comma > dot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if ((s.match(/[.,]/g) ?? []).length > 1) {
    s = s.replace(/[.,]/g, '');
  } else {
    s = s.replace(',', '.');
  }
  return /^\d+(\.\d+)?$|^\.\d+$/.test(s) ? Number(s) : NaN;
}
