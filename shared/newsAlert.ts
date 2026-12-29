/** A story on more companies than this is a roundup. */
export const MOST_COMPANIES = 8;

export const EVERYTHING = '';
export const HOLDINGS = 'holdings';

export interface NewsAlert {
  // A watchlist's id, or one of the two above.
  list: string;
  name: string;
  earnings: boolean;
  news: boolean;
  words?: string;
  active: boolean;
  created: number;
}

const isText = (v: unknown, most: number): v is string => typeof v === 'string' && v.length <= most;

export function parseNewsAlert(body: unknown): NewsAlert | null {
  const a = (body ?? null) as Partial<NewsAlert> | null;
  const valid =
    a !== null &&
    typeof a === 'object' &&
    isText(a.list, 64) &&
    isText(a.name, 60) &&
    typeof a.earnings === 'boolean' &&
    typeof a.news === 'boolean' &&
    (a.earnings || a.news) &&
    (a.words === undefined || isText(a.words, 500)) &&
    typeof a.active === 'boolean' &&
    typeof a.created === 'number' &&
    Number.isFinite(a.created);
  if (!valid) {
    return null;
  }
  const words = a.words?.trim();
  return { list: a.list!, name: a.name!, earnings: a.earnings!, news: a.news!, ...(words ? { words } : {}), active: a.active!, created: a.created! };
}

export const wordsIn = (text: string | undefined) => (text ?? '').split(',').map((w) => w.trim()).filter(Boolean);

export function describeNewsAlert({ earnings, news, words }: NewsAlert) {
  const about = wordsIn(words);
  const stories = about.length ? `news with ${about.map((w) => `“${w}”`).join(' or ')}` : 'any news';
  const text = [earnings && 'earnings reports', news && stories].filter(Boolean).join(' and ');
  return text[0].toUpperCase() + text.slice(1);
}

const LETTER = '[\\p{L}\\p{N}]';

export function hasWord(text: string, words: string[]) {
  return words.some((w) => new RegExp(`(?<!${LETTER})${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!${LETTER})`, 'iu').test(text));
}
