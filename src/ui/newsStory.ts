import { dateText } from '../../shared/localeText';
import type { NewsStory } from '../data/types';
import { escapeHtml } from './html';

export function ago(t: number, now = Date.now()) {
  const m = Math.max(0, Math.round((now - t) / 60_000));
  if (m < 60) {
    return `${m}m ago`;
  }
  if (m < 48 * 60) {
    return `${Math.round(m / 60)}h ago`;
  }
  return dateText(t, 'en-US', { month: 'short', day: 'numeric' });
}

export function storyHtml(n: NewsStory, when: string, about: string) {
  return (
    `<li><a href="${escapeHtml(n.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(n.headline)}</a>` +
    (n.summary ? `<p>${escapeHtml(n.summary)}</p>` : '') +
    `<span class="nw-meta">${escapeHtml(n.source)}${n.source ? ' · ' : ''}<time datetime="${new Date(n.t).toISOString()}">${when}</time>${about}</span></li>`
  );
}
