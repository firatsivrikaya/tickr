import type { Market, SymbolInfo } from '../data/symbols';

export interface SymbolSearchOptions {
  search(query: string): Promise<SymbolInfo[]>;
  suggestions(): SymbolInfo[];
  stocksProblem(): Promise<{ message: string; connect: boolean } | null>;
  onConnect(): void;
}

export class SymbolSearch {
  private readonly input: HTMLInputElement;
  private readonly list: HTMLUListElement;
  private readonly note: HTMLElement;
  private readonly tabs: HTMLElement;
  private results: SymbolInfo[] = [];
  private market: Market | '' = '';
  private active = 0;
  private request = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private onPick: (id: string) => void = () => {};

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly opts: SymbolSearchOptions,
  ) {
    this.input = dialog.querySelector('input')!;
    this.list = dialog.querySelector('ul')!;
    this.note = dialog.querySelector('.search-note')!;
    this.tabs = dialog.querySelector('.search-tabs')!;

    this.input.addEventListener('input', () => {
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
        const pick = this.visible()[this.active];
        if (pick) this.pick(pick.id);
      }
    });
    this.list.addEventListener('click', (e) => {
      const li = (e.target as HTMLElement).closest('li');
      if (li?.dataset.id) this.pick(li.dataset.id);
    });
    this.tabs.addEventListener('click', (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-market]');
      if (!tab) return;
      this.market = tab.dataset.market as Market | '';
      this.active = 0;
      this.render();
      this.input.focus();
    });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
  }

  open(onPick: (id: string) => void, initial = '') {
    this.onPick = onPick;
    this.input.value = initial;
    this.dialog.showModal();
    this.input.focus();
    void this.query();
    void this.opts.stocksProblem().then((problem) => {
      this.note.hidden = !problem;
      this.note.replaceChildren(problem?.message ?? '');
      if (!problem?.connect) return;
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
    const id = ++this.request;
    if (!this.input.value.trim()) {
      this.results = this.opts.suggestions();
      this.active = 0;
      this.render();
      return;
    }
    this.list.innerHTML = '<li class="empty">Searching…</li>';
    try {
      const results = await this.opts.search(this.input.value);
      if (id !== this.request) return;
      this.results = results;
    } catch {
      if (id !== this.request) return;
      this.results = [];
    }
    this.active = 0;
    this.render();
  }

  private visible() {
    return this.market ? this.results.filter((r) => r.market === this.market) : this.results;
  }

  private pick(id: string) {
    this.dialog.close();
    this.onPick(id);
  }

  private render() {
    for (const tab of this.tabs.querySelectorAll<HTMLElement>('[data-market]')) {
      tab.classList.toggle('active', tab.dataset.market === this.market);
      tab.setAttribute('aria-selected', String(tab.dataset.market === this.market));
    }
    const shown = this.visible();
    if (shown.length === 0) {
      this.list.innerHTML = '<li class="empty">No matches</li>';
      return;
    }
    this.list.replaceChildren(
      ...shown.map((s, i) => {
        const li = document.createElement('li');
        li.dataset.id = s.id;
        li.className = i === this.active ? 'active' : '';
        li.innerHTML = '<span class="ticker"></span><span class="name"></span><span class="badge"></span>';
        li.querySelector('.ticker')!.textContent = s.ticker;
        li.querySelector('.name')!.textContent = s.name ?? (s.market === 'crypto' ? 'Crypto' : '');
        li.querySelector('.badge')!.textContent = s.exchange;
        return li;
      }),
    );
    this.list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }
}
