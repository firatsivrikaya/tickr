import type { StrategyMetrics } from '../indicators/registry';
import { numberText } from '../../shared/localeText';

export const money = (v: number) =>
  Number.isFinite(v) ? numberText(v, undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
export const signed = (v: number) => (Number.isFinite(v) && v > 0 ? '+' : '') + money(v);
export const pct = (v: number) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(2)}%` : '—');
export const tone = (v: number) => (!Number.isFinite(v) || v === 0 ? '' : v > 0 ? 'up' : 'down');

export function summary(m: StrategyMetrics) {
  const pf = Number.isFinite(m.profitFactor) ? m.profitFactor.toFixed(2) : m.profitFactor === Infinity ? '∞' : '—';
  return [
    { label: 'Net P/L', value: `${signed(m.netProfit)} (${pct(m.netProfitPct)})`, tone: tone(m.netProfit) },
    { label: 'Trades', value: String(m.trades), tone: '' },
    { label: 'Win rate', value: Number.isFinite(m.winRate) ? `${m.winRate.toFixed(1)}%` : '—', tone: '' },
    { label: 'Profit factor', value: pf, tone: '' },
    { label: 'Max drawdown', value: Number.isFinite(m.maxDrawdownPct) ? `${m.maxDrawdownPct.toFixed(2)}%` : '—', tone: m.maxDrawdown > 0 ? 'down' : '' },
  ];
}
