const MAX_RESULTS = 60;

export class SymbolSearch {
  private readonly input: HTMLInputElement;
  private readonly list: HTMLUListElement;
  private symbols: string[] = [];
  private results: string[] = [];
  private active = 0;
  private onPick: (symbol: string) => void = () => {};

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly loadSymbols: () => Promise<string[]>,
  ) {
    this.input = dialog.querySelector('input')!;
    this.list = dialog.querySelector('ul')!;

    this.input.addEventListener('input', () => this.filter());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        this.active = Math.max(0, Math.min(this.results.length - 1, this.active + dir));
        this.render();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const query = this.input.value.trim().toUpperCase();
        this.pick(this.results[this.active] ?? query);
      }
    });
    this.list.addEventListener('click', (e) => {
      const li = (e.target as HTMLElement).closest('li');
      if (li?.dataset.symbol) this.pick(li.dataset.symbol);
    });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
  }

  open(onPick: (symbol: string) => void, initial = '') {
    this.onPick = onPick;
    this.input.value = initial;
    this.dialog.showModal();
    this.input.focus();
    this.filter();
    if (this.symbols.length === 0) {
      this.loadSymbols()
        .then((s) => {
          this.symbols = s;
          this.filter();
        })
        .catch(() => {
          this.list.innerHTML = '<li class="empty">Symbol list unavailable. Type a symbol and press Enter.</li>';
        });
    }
  }

  get isOpen() {
    return this.dialog.open;
  }

  private pick(symbol: string) {
    if (!symbol) return;
    this.dialog.close();
    this.onPick(symbol);
  }

  private filter() {
    const q = this.input.value.trim().toUpperCase();
    const starts: string[] = [];
    const contains: string[] = [];
    for (const s of this.symbols) {
      if (s.startsWith(q)) starts.push(s);
      else if (q && s.includes(q)) contains.push(s);
      if (starts.length >= MAX_RESULTS) break;
    }
    this.results = starts.concat(contains).slice(0, MAX_RESULTS);
    this.active = 0;
    this.render();
  }

  private render() {
    if (this.symbols.length === 0) {
      this.list.innerHTML = '<li class="empty">Loading symbols…</li>';
      return;
    }
    if (this.results.length === 0) {
      this.list.innerHTML = '<li class="empty">No matches</li>';
      return;
    }
    this.list.replaceChildren(
      ...this.results.map((s, i) => {
        const li = document.createElement('li');
        li.dataset.symbol = s;
        li.textContent = s;
        if (i === this.active) li.className = 'active';
        return li;
      }),
    );
    this.list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }
}
