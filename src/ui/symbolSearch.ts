import type { SearchOutcome } from '../data/composite';
import type { Market, SymbolInfo } from '../data/symbols';

export interface SymbolSearchOptions {
  search(query: string): Promise<SearchOutcome>;
  suggestions(): SymbolInfo[];
  stocksProblem(): Promise<{ message: string; connect: boolean } | null>;
  onConnect(): void;
  prefetch(id: string): void;
}

const PREFETCH_PAUSE_MS = 100;

const MARKET_LABELS: Record<Market, string> = { crypto: 'Crypto', us: 'US stocks', index: 'Index', spread: 'Formula' };

export type SearchView =
  | { kind: 'results'; results: SymbolInfo[]; note: string | null }
  | { kind: 'empty'; note: string | null }
  | { kind: 'offline' };

export function searchView(outcome: SearchOutcome, market: Market | ''): SearchView {
  const relevant = market ? outcome.markets.filter((m) => m === market) : outcome.markets;
  const failed = outcome.failed.filter((m) => relevant.includes(m));
  const results = market ? outcome.results.filter((r) => r.market === market) : outcome.results;
  if (failed.length > 0 && failed.length === relevant.length && results.length === 0) {
    return { kind: 'offline' };
  }
  const note = failed.length ? `${failed.map((m) => MARKET_LABELS[m]).join(' and ')} search unavailable` : null;
  return results.length ? { kind: 'results', results, note } : { kind: 'empty', note };
}

export class SymbolSearch {
  private readonly input: HTMLInputElement;
  private readonly list: HTMLUListElement;
  private readonly status: HTMLElement;
  private readonly note: HTMLElement;
  private readonly tabs: HTMLElement;
  private outcome: SearchOutcome = { results: [], markets: [], failed: [] };
  private searching = false;
  private market: Market | '' = '';
  private active = 0;
  private request = 0;
  private asked = '';
  private enterDue = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private prefetchTimer: ReturnType<typeof setTimeout> | undefined;
  private onPick: (id: string) => void = () => {};

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly opts: SymbolSearchOptions,
  ) {
    this.input = dialog.querySelector('input')!;
    this.list = dialog.querySelector('ul')!;
    this.status = dialog.querySelector('.search-status')!;
    this.note = dialog.querySelector('.search-note')!;
    this.status.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('[data-retry]')) {
        void this.query();
      }
    });
    this.tabs = dialog.querySelector('.search-tabs')!;

    this.input.addEventListener('input', () => {
      this.enterDue = false;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.query(), 120);
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const shown = this.visible();
        this.active = Math.max(0, Math.min(shown.length - 1, this.active + (e.key === 'ArrowDown' ? 1 : -1)));
        this.render();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const fresh = this.input.value === this.asked;
        if (fresh && !this.searching) {
          this.pickActive();
          return;
        }
        this.enterDue = true;
        if (!fresh) {
          void this.query();
        }
      }
    });
    this.list.addEventListener('click', (e) => {
      const li = (e.target as HTMLElement).closest('li');
      if (li?.dataset.id) {
        this.pick(li.dataset.id);
      }
    });
    this.list.addEventListener('pointerover', (e) => {
      const id = (e.target as HTMLElement).closest('li')?.dataset.id;
      if (id && e.pointerType !== 'touch') {
        this.opts.prefetch(id);
      }
    });
    this.tabs.addEventListener('click', (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-market]');
      if (!tab) {
        return;
      }
      this.market = tab.dataset.market as Market | '';
      this.active = 0;
      this.render();
      this.input.focus();
    });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) {
        dialog.close();
      }
    });
  }

  open(onPick: (id: string) => void, initial = '') {
    this.onPick = onPick;
    this.enterDue = false;
    this.input.value = initial;
    this.dialog.showModal();
    this.input.focus();
    void this.query();
    void this.opts.stocksProblem().then((problem) => {
      this.note.hidden = !problem;
      this.note.replaceChildren(problem?.message ?? '');
      if (!problem?.connect) {
        return;
      }
      const button = document.createElement('button');
      button.className = 'btn primary';
      button.textContent = 'Connect US stocks…';
      button.addEventListener('click', () => {
        this.dialog.close();
        this.opts.onConnect();
      });
      this.note.append(' ', button);
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  private async query() {
    clearTimeout(this.timer);
    const id = ++this.request;
    this.asked = this.input.value;
    this.active = 0;
    if (!this.input.value.trim()) {
      this.searching = false;
      this.outcome = { results: this.opts.suggestions(), markets: [], failed: [] };
      this.render();
      return;
    }
    this.searching = true;
    this.render();
    let outcome: SearchOutcome;
    try {
      outcome = await this.opts.search(this.input.value);
    } catch {
      outcome = { results: [], markets: ['crypto', 'us'], failed: ['crypto', 'us'] };
    }
    if (id !== this.request) {
      return;
    }
    this.searching = false;
    this.outcome = outcome;
    this.render();
    if (this.enterDue && this.dialog.open) {
      this.enterDue = false;
      this.pickActive();
    }
  }

  private visible() {
    const view = searchView(this.outcome, this.market);
    return view.kind === 'results' ? view.results : [];
  }

  private pickActive() {
    const chosen = this.visible()[this.active];
    if (chosen) {
      this.pick(chosen.id);
    }
  }

  private pick(id: string) {
    clearTimeout(this.prefetchTimer);
    this.dialog.close();
    this.onPick(id);
  }

  private render() {
    for (const tab of this.tabs.querySelectorAll<HTMLElement>('[data-market]')) {
      tab.classList.toggle('active', tab.dataset.market === this.market);
      tab.setAttribute('aria-selected', String(tab.dataset.market === this.market));
    }
    const view: SearchView = this.searching ? { kind: 'empty', note: null } : searchView(this.outcome, this.market);
    const shown = view.kind === 'results' ? view.results : [];
    this.renderStatus(view);
    this.input.setAttribute('aria-expanded', String(shown.length > 0));
    if (shown.length === 0) {
      this.input.removeAttribute('aria-activedescendant');
    } else {
      this.input.setAttribute('aria-activedescendant', `symbol-option-${this.active}`);
    }
    this.list.replaceChildren(
      ...shown.map((s, i) => {
        const li = document.createElement('li');
        li.id = `symbol-option-${i}`;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', String(i === this.active));
        li.dataset.id = s.id;
        li.className = i === this.active ? 'active' : '';
        li.innerHTML = '<span class="ticker"></span><span class="name"></span><span class="badge"></span>';
        li.querySelector('.ticker')!.textContent = s.alias ?? s.ticker;
        li.querySelector('.name')!.textContent = s.name ?? (s.market === 'crypto' ? 'Crypto' : '');
        li.querySelector('.badge')!.textContent = s.note ?? s.exchange;
        return li;
      }),
    );
    this.list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
    clearTimeout(this.prefetchTimer);
    const highlighted = shown[this.active]?.id;
    if (highlighted) {
      this.prefetchTimer = setTimeout(() => this.opts.prefetch(highlighted), PREFETCH_PAUSE_MS);
    }
  }

  private renderStatus(view: SearchView) {
    const status = this.status;
    if (this.searching) {
      status.hidden = false;
      status.textContent = 'Searching…';
      return;
    }
    if (view.kind === 'offline') {
      status.hidden = false;
      status.textContent = 'Search is offline. Check your connection. ';
      const retry = Object.assign(document.createElement('button'), { className: 'btn', textContent: 'Retry' });
      retry.dataset.retry = '';
      status.append(retry);
      return;
    }
    const text = view.kind === 'empty' ? (view.note ? `No matches. ${view.note}.` : 'No matches') : view.note ? `${view.note}.` : '';
    status.hidden = !text;
    status.textContent = text;
  }
}
