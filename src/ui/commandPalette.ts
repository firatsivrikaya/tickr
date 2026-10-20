import { escapeHtml } from './html';

export interface Command {
  label: string;
  group: string;
  hint?: string;
  // Extra words it should be found by.
  keywords?: string;
  // A short name typed exactly, like an indicator's id ("rsi"), which puts it first.
  alias?: string;
  run(): void;
}

const MAX_SHOWN = 60;

// Scores `text` against a query typed as words in any order: every word must appear in order of its letters
// somewhere in the text. Whole-word and prefix matches score higher, so "ema" finds "EMA" before "Pitchfork median".
// Null when it doesn't match.
export function matchScore(query: string, text: string): number | null {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return 0;
  }
  const hay = text.toLowerCase();
  let score = 0;
  for (const word of words) {
    const at = hay.indexOf(word);
    if (at >= 0) {
      const boundary = at === 0 || /[\s:·(/-]/.test(hay[at - 1]);
      score += boundary ? (at === 0 ? 30 : 20) : 10;
      continue;
    }
    let pos = -1;
    let gaps = 0;
    for (const ch of word) {
      const next = hay.indexOf(ch, pos + 1);
      if (next < 0) {
        return null;
      }
      if (pos >= 0) {
        gaps += next - pos - 1;
      }
      pos = next;
    }
    // Letters strewn across the whole text match almost anything, so they have to sit fairly close together.
    if (gaps > 3 * word.length) {
      return null;
    }
    score += Math.max(1, 8 - gaps);
  }
  return score - text.length / 100;
}

export class CommandPalette {
  private readonly input: HTMLInputElement;
  private readonly list: HTMLUListElement;
  private shown: Command[] = [];
  private selected = 0;
  private all: Command[] = [];

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly commands: (query: string) => Command[],
  ) {
    this.input = dialog.querySelector('input')!;
    this.list = dialog.querySelector('.cp-list')!;
    this.input.addEventListener('input', () => this.filter());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        this.select(this.selected + (e.key === 'ArrowDown' ? 1 : -1));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.run(this.selected);
      }
    });
    this.list.addEventListener('click', (e) => {
      const item = (e.target as HTMLElement).closest<HTMLElement>('[data-index]');
      if (item) {
        this.run(Number(item.dataset.index));
      }
    });
    this.list.addEventListener('mousemove', (e) => {
      const item = (e.target as HTMLElement).closest<HTMLElement>('[data-index]');
      if (item && Number(item.dataset.index) !== this.selected) {
        this.select(Number(item.dataset.index), false);
      }
    });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) {
        dialog.close();
      }
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  open() {
    this.input.value = '';
    this.dialog.showModal();
    this.filter();
    this.input.focus();
  }

  private filter() {
    const query = this.input.value.trim();
    this.all = this.commands(query);
    const scored = this.all
      .map((c) => {
        const score = matchScore(query, `${c.group}: ${c.label} ${c.keywords ?? ''}`);
        return { c, score: score !== null && c.alias === query.toLowerCase() ? score + 100 : score };
      })
      .filter((x): x is { c: Command; score: number } => x.score !== null);
    if (query) {
      scored.sort((a, b) => b.score - a.score);
    }
    this.shown = scored.slice(0, MAX_SHOWN).map((x) => x.c);
    this.selected = 0;
    this.render();
  }

  private render() {
    this.list.innerHTML = this.shown.length
      ? this.shown
          .map(
            (c, i) =>
              `<li data-index="${i}" role="option" aria-selected="${i === this.selected}"${i === this.selected ? ' class="active"' : ''}>` +
              `<span class="cp-group">${escapeHtml(c.group)}</span><span class="cp-label">${escapeHtml(c.label)}</span>` +
              (c.hint ? `<kbd>${escapeHtml(c.hint)}</kbd>` : '') +
              '</li>',
          )
          .join('')
      : '<li class="cp-empty">Nothing matches.</li>';
  }

  private select(i: number, scroll = true) {
    if (this.shown.length === 0) {
      return;
    }
    this.selected = (i + this.shown.length) % this.shown.length;
    for (const li of this.list.querySelectorAll<HTMLElement>('[data-index]')) {
      const on = Number(li.dataset.index) === this.selected;
      li.classList.toggle('active', on);
      li.setAttribute('aria-selected', String(on));
      if (on && scroll) {
        li.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  private run(i: number) {
    const command = this.shown[i];
    if (!command) {
      return;
    }
    this.dialog.close();
    command.run();
  }
}
