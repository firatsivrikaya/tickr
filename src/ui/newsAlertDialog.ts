import { EVERYTHING, HOLDINGS, type NewsAlert } from '../../shared/newsAlert';
import type { WatchlistData } from '../store';

export type NewsAlertResult = NewsAlert | 'delete' | null;

export class NewsAlertDialog {
  private readonly dialog = Object.assign(document.createElement('dialog'), { className: 'search prompt alert-dialog' });
  private readonly source: HTMLSelectElement;
  private readonly earnings: HTMLInputElement;
  private readonly news: HTMLInputElement;
  private readonly words: HTMLInputElement;
  private resolve: ((result: NewsAlertResult) => void) | null = null;
  private editing: NewsAlert | null = null;

  constructor() {
    this.dialog.setAttribute('aria-labelledby', 'news-alert-title');
    this.dialog.innerHTML =
      '<form><h3 id="news-alert-title">Earnings and news alert</h3>' +
      '<p class="al-line-note">Checked every minute by tickr’s server, so it fires with the browser closed.</p>' +
      '<label>Companies in<select name="list"></select></label>' +
      '<label>Earnings<span class="na-check"><input name="earnings" type="checkbox" />When a company files results</span></label>' +
      '<label>News<span class="na-check"><input name="news" type="checkbox" />When a story comes out</span></label>' +
      '<label>Only with<input name="words" type="text" maxlength="500" placeholder="Words, such as buyback, guidance" autocomplete="off" /></label>' +
      '<div class="prompt-actions"><button class="btn danger-text al-delete" type="button" data-delete>Delete</button>' +
      '<button class="btn" type="button" data-cancel>Cancel</button><button class="btn primary" type="submit"></button></div></form>';
    document.body.append(this.dialog);
    const field = <T extends HTMLElement>(name: string) => this.dialog.querySelector<T>(`[name=${name}]`)!;
    this.source = field('list');
    this.earnings = field('earnings');
    this.news = field('news');
    this.words = field('words');
    this.dialog.addEventListener('change', () => this.update());
    this.dialog.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!this.earnings.checked && !this.news.checked) {
        this.earnings.setCustomValidity('Choose earnings, news or both.');
        this.earnings.reportValidity();
        return;
      }
      this.finish({
        list: this.source.value,
        name: this.source.selectedOptions[0].text.slice(0, 60),
        earnings: this.earnings.checked,
        news: this.news.checked,
        words: this.words.value.trim() || undefined,
        active: true,
        created: this.editing?.created ?? Date.now(),
      });
    });
    this.dialog.querySelector('[data-cancel]')!.addEventListener('click', () => this.finish(null));
    this.dialog.querySelector('[data-delete]')!.addEventListener('click', () => this.finish('delete'));
    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.finish(null);
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  open(existing: NewsAlert | null, lists: WatchlistData[], list = existing?.list ?? EVERYTHING): Promise<NewsAlertResult> {
    this.finish(null);
    this.editing = existing;
    this.source.replaceChildren(
      new Option('Watchlists and holdings', EVERYTHING),
      new Option('Holdings', HOLDINGS),
      ...lists.map((l) => new Option(l.name, l.id)),
    );
    this.source.value = list;
    if (this.source.selectedIndex < 0) {
      this.source.value = EVERYTHING;
    }
    this.earnings.checked = existing?.earnings ?? true;
    this.news.checked = existing?.news ?? false;
    this.words.value = existing?.words ?? '';
    this.dialog.querySelector<HTMLButtonElement>('[data-delete]')!.hidden = !existing;
    this.dialog.querySelector('[type=submit]')!.textContent = existing ? 'Save' : 'Create';
    this.update();
    this.dialog.showModal();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  private update() {
    this.earnings.setCustomValidity('');
    this.words.disabled = !this.news.checked;
  }

  private finish(result: NewsAlertResult) {
    const { resolve } = this;
    this.resolve = null;
    if (this.dialog.open) {
      this.dialog.close();
    }
    resolve?.(result);
  }
}
