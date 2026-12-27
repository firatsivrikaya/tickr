import type { Insiders, InsiderTrade } from '../../shared/insiders';
import { dateText, numberText } from '../../shared/localeText';
import { formatPrice, pricePrecision } from '../chart/format';
import { escapeHtml } from './html';
import { formatUsd } from './screenerQuery';
import './insiders.css';

const worth = (t: InsiderTrade) => t.shares * t.price;

export interface Side {
  value: number;
  trades: number;
  /** The part of the value arranged ahead of time. */
  planned: number;
}

export function sidesSince(trades: InsiderTrade[], since: string): { bought: Side; sold: Side } {
  const side = (isBuy: boolean): Side => {
    const own = trades.filter((t) => t.isBuy === isBuy && t.date >= since);
    const total = (all: InsiderTrade[]) => all.reduce((sum, t) => sum + worth(t), 0);
    return { value: total(own), trades: own.length, planned: total(own.filter((t) => t.isPlanned)) };
  };
  return { bought: side(true), sold: side(false) };
}

const day = (date: string) => dateText(new Date(`${date}T12:00:00Z`), 'en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function sideCell({ value, trades, planned }: Side) {
  if (!trades) {
    return '<td>–</td>';
  }
  const share = Math.round((planned / value) * 100);
  return `<td>${formatUsd(value)}<small>${trades} ${trades === 1 ? 'trade' : 'trades'}${share ? `, ${share}% planned` : ''}</small></td>`;
}

export function insidersHtml({ trades, since, left, failed }: Insiders, now = Date.now()) {
  const quarter = new Date(now - 91 * 86_400_000).toISOString().slice(0, 10);
  const line = (label: string, from: string) => {
    const { bought, sold } = sidesSince(trades, from);
    return `<tr><th scope="row">${label}</th>${sideCell(bought)}${sideCell(sold)}</tr>`;
  };
  const progress = failed
    ? `<p class="if-note">${left} filings couldn’t be read. Open this again in a minute.</p>`
    : left
      ? `<p class="if-note" role="status">Reading ${left} more ${left === 1 ? 'filing' : 'filings'}…</p>`
      : '';
  const row = (t: InsiderTrade) =>
    `<li><div><a href="${escapeHtml(t.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.name)}</a>` +
    `<span class="num"><span class="${t.isBuy ? 'up' : 'down'}">${t.isBuy ? 'Bought' : 'Sold'}</span> ${formatUsd(worth(t))}</span></div>` +
    `<div class="nw-meta"><span>${escapeHtml(t.role)}</span><span class="num">${numberText(Math.round(t.shares), 'en-US')} at ${formatPrice(t.price, pricePrecision(t.price))}</span></div>` +
    `<div class="nw-meta"><span>${day(t.date)}${t.isPlanned ? ', planned' : ''}</span></div></li>`;
  const none = left ? '' : '<p class="if-note">No insider bought or sold on the open market in the last 12 months.</p>';
  return (
    '<table class="in-sums"><thead><tr><th></th><th scope="col">Bought</th><th scope="col">Sold</th></tr></thead>' +
    `<tbody>${line('3 months', quarter)}${line('12 months', since)}</tbody></table>${progress}` +
    (trades.length ? `<ul class="nw-list in-list">${trades.map(row).join('')}</ul>` : none) +
    '<p class="if-source">Trades on the open market, from SEC Form 4. Planned ones were arranged ahead of time under rule 10b5-1. ' +
    'Shares given as pay, withheld for tax or given away are left out.</p>'
  );
}
