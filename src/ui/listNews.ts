import { dateText } from '../../shared/localeText';
import { hasWord, MOST_COMPANIES, wordsIn } from '../../shared/newsAlert';
import type { WireNewsPage } from '../../shared/stocks';
import { newsTicker } from '../data/symbols';
import type { DataFeed, NewsStory, Ticker } from '../data/types';
import { KEYS } from '../keys';
import { read, write } from '../storage';
import type { WatchlistData } from '../store';
import { escapeHtml } from './html';
import { storyHtml } from './newsStory';
import './listNews.css';

export interface ListNewsOptions {
  lists(): WatchlistData[];
  tickers: DataFeed['subscribeTickers'];
  onSelect(symbol: string): void;
}

interface Prefs {
  list: string;
  roundups: boolean;
}

const REFRESH_MS = 120_000;
const NEAR_END_PX = 600;
/** How many pages in a row load by themselves while a filter leaves nothing to show of them. */
const MOST_UNSEEN = 5;

const dayOf = (t: number) => dateText(t, 'en-US', { weekday: 'long', month: 'long', day: 'numeric' });

/** The symbols of a list by what the news calls them. Several can share a name: a coin and its perpetual do. */
export function namesOf(symbols: string[]) {
  const out = new Map<string, string>();
  for (const symbol of symbols) {
    const name = newsTicker(symbol);
    if (name && !out.has(name)) {
      out.set(name, symbol);
    }
  }
  return out;
}

export function shownStories(stories: Iterable<NewsStory>, words: string, roundups: boolean) {
  const wanted = wordsIn(words);
  return [...stories]
    .filter((s) => (roundups || s.symbols.length <= MOST_COMPANIES) && (!wanted.length || hasWord(`${s.headline} ${s.summary}`, wanted)))
    .sort((a, b) => b.t - a.t || b.id - a.id);
}

export class ListNews {
  private readonly dialog = Object.assign(document.createElement('dialog'), { className: 'search is-dialog ln-dialog' });
  private readonly source: HTMLSelectElement;
  private readonly words: HTMLInputElement;
  private readonly body: HTMLElement;
  private readonly prefs: Prefs;
  private readonly prices = new Map<string, Ticker>();
  private names = new Map<string, string>();
  private stories = new Map<number, NewsStory>();
  private oldest = Infinity;
  private more = false;
  private loading = false;
  private error = '';
  private unseen = 0;
  private turn = 0;
  private timer = 0;
  private unfollow = () => {};

  constructor(private readonly opts: ListNewsOptions) {
    const saved = read<Partial<Prefs>>(KEYS.listNews);
    this.prefs = { list: typeof saved?.list === 'string' ? saved.list : '', roundups: saved?.roundups === true };
    const { dialog } = this;
    dialog.setAttribute('aria-labelledby', 'ln-title');
    dialog.innerHTML =
      '<h3 class="is-title" id="ln-title">News</h3>' +
      '<div class="ln-filters"><select aria-label="Symbols"></select><input type="search" aria-label="Only with these words" placeholder="Only with words, such as buyback, guidance" autocomplete="off" />' +
      `<label data-tip="Stories that name more than ${MOST_COMPANIES} companies"><input type="checkbox" />Roundups</label></div>` +
      '<div class="ln-body" tabindex="0" role="region" aria-labelledby="ln-title"></div>' +
      '<footer class="is-footer"><span class="ln-note">News through Alpaca</span><span class="spacer"></span><button class="btn" data-act="close">Close</button></footer>';
    document.body.append(dialog);
    this.source = dialog.querySelector('select')!;
    this.words = dialog.querySelector('input[type=search]')!;
    this.body = dialog.querySelector('.ln-body')!;
    const box = dialog.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    box.checked = this.prefs.roundups;
    box.addEventListener('change', () => {
      this.prefs.roundups = box.checked;
      write(KEYS.listNews, this.prefs);
      this.refilter();
    });
    this.words.addEventListener('input', () => this.refilter());
    this.source.addEventListener('change', () => {
      this.prefs.list = this.source.value;
      this.start();
    });
    this.body.addEventListener('scroll', () => {
      this.unseen = 0;
      this.fill();
    });
    this.body.addEventListener('click', (e) => {
      const button = (e.target as HTMLElement).closest('button');
      if (button?.dataset.symbol) {
        dialog.close();
        this.opts.onSelect(button.dataset.symbol);
      } else if (button) {
        this.unseen = 0;
        void this.load(true);
      }
    });
    dialog.querySelector('[data-act=close]')!.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      this.turn++;
      clearInterval(this.timer);
      this.unfollow();
      this.unfollow = () => {};
    });
  }

  open(list?: string) {
    const lists = this.opts.lists();
    this.source.replaceChildren(...lists.map((l) => new Option(l.name, l.id)));
    this.prefs.list = list ?? this.prefs.list;
    if (!lists.some((l) => l.id === this.prefs.list)) {
      this.prefs.list = lists[0]?.id ?? '';
    }
    this.source.value = this.prefs.list;
    this.words.value = '';
    this.dialog.showModal();
    this.body.focus();
    this.timer = window.setInterval(() => void this.load(false), REFRESH_MS);
    this.start();
  }

  private start() {
    write(KEYS.listNews, this.prefs);
    this.turn++;
    this.names = namesOf(this.opts.lists().find((l) => l.id === this.prefs.list)?.symbols ?? []);
    this.stories = new Map();
    this.oldest = Infinity;
    this.more = this.loading = false;
    this.unseen = 0;
    this.unfollow();
    const followed = [...this.names.values()];
    this.unfollow = followed.length
      ? this.opts.tickers(followed, (t) => {
          this.prices.set(t.symbol, t);
          for (const el of this.body.querySelectorAll<HTMLElement>(`[data-symbol="${CSS.escape(t.symbol)}"] span`)) {
            el.outerHTML = this.change(t.symbol);
          }
        })
      : () => {};
    this.body.scrollTop = 0;
    void this.load(false);
  }

  private async load(older: boolean) {
    if (this.loading || !this.names.size) {
      return this.render();
    }
    const turn = this.turn;
    this.loading = true;
    this.render();
    const query = new URLSearchParams({ symbols: [...this.names.keys()].join(','), ...(older ? { before: String(this.oldest) } : {}) });
    let error = '';
    try {
      const res = await fetch(`/api/us/news/many?${query}`);
      const body = (await res.json().catch(() => ({}))) as WireNewsPage & { error?: string };
      if (turn !== this.turn) {
        return;
      }
      if (res.ok && body.stories) {
        this.take(body, older);
      } else {
        error = body.error ?? `The server answered ${res.status}.`;
      }
    } catch {
      error = 'News needs the tickr server, which isn’t reachable.';
    }
    if (turn === this.turn) {
      this.loading = false;
      this.error = error;
      this.render();
      this.fill();
    }
  }

  private take({ stories, more }: WireNewsPage, older: boolean) {
    // After a long time away the newest page may not reach back to what is here, which would leave a gap.
    if (!older && this.stories.size && more && !stories.some((s) => this.stories.has(s.id))) {
      this.stories.clear();
      this.oldest = Infinity;
    }
    const had = this.stories.size;
    stories.forEach((s) => this.stories.set(s.id, s));
    if (older || this.oldest === Infinity) {
      this.more = more && this.stories.size > had;
      this.oldest = Math.min(this.oldest, ...stories.map((s) => s.t));
    }
  }

  private refilter() {
    this.unseen = 0;
    this.body.scrollTop = 0;
    this.render();
    this.fill();
  }

  private fill() {
    const { scrollTop, scrollHeight, clientHeight } = this.body;
    if (this.more && !this.loading && !this.error && this.unseen < MOST_UNSEEN && scrollHeight - scrollTop - clientHeight < NEAR_END_PX) {
      this.unseen++;
      void this.load(true);
    }
  }

  private change(symbol: string) {
    const pct = this.prices.get(symbol)?.changePct;
    if (pct === undefined || !Number.isFinite(pct)) {
      return '<span></span>';
    }
    return `<span class="${pct > 0 ? 'up' : pct < 0 ? 'down' : ''}">${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct).toFixed(1)}%</span>`;
  }

  private about(story: NewsStory) {
    const own = story.symbols.flatMap((name) => (this.names.has(name) ? [[name, this.names.get(name)!]] : []));
    return own.map(([name, symbol]) => ` <button data-symbol="${escapeHtml(symbol)}">${escapeHtml(name)} ${this.change(symbol)}</button>`).join('');
  }

  private render() {
    const stories = shownStories(this.stories.values(), this.words.value, this.prefs.roundups);
    let day = '';
    let html = '';
    for (const s of stories) {
      const own = dayOf(s.t);
      if (own !== day) {
        html += `${day ? '</ul>' : ''}<h4>${own === dayOf(Date.now()) ? 'Today' : own}</h4><ul class="nw-list">`;
        day = own;
      }
      html += storyHtml(s, dateText(s.t, undefined, { hour: 'numeric', minute: '2-digit' }), this.about(s));
    }
    html += day ? '</ul>' : '';
    const note = this.loading
      ? 'Loading news…'
      : this.error
        ? this.error
        : !this.names.size
          ? 'There is no news for the symbols of this list.'
          : stories.length
            ? ''
            : this.stories.size
              ? `No story since ${dateText(this.oldest, 'en-US', { month: 'long', day: 'numeric' })} fits.`
              : 'No recent news on this list.';
    html += note ? `<p class="if-note">${escapeHtml(note)}</p>` : '';
    html += !this.loading && (this.more || this.error) ? `<button class="btn">${this.error ? 'Try again' : 'Load older'}</button>` : '';
    const at = this.body.scrollTop;
    const height = this.body.scrollHeight;
    const first = this.body.querySelector('time')?.dateTime;
    const focused = (document.activeElement as HTMLElement | null)?.closest('.ln-body a')?.getAttribute('href');
    this.body.innerHTML = html;
    if (focused) {
      this.body.querySelector<HTMLElement>(`a[href="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
    // Newer stories go above what is being read, not in place of it.
    const grew = at > 0 && first !== undefined && this.body.querySelector('time')?.dateTime !== first;
    this.body.scrollTop = grew ? at + this.body.scrollHeight - height : at;
  }
}
