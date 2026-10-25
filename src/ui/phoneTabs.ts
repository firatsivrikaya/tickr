import { $ } from './dom';

// Panels with a tab of their own in the bar; the rest open from More, at whichever of them was used last.
const OWN = new Set(['watch', 'alerts', 'trade']);

// The bottom bar of a phone held upright: Chart closes the panel sheet, the others open it at their panel.
export class PhoneTabs {
  private readonly bar = $('.tabbar');
  private more = 'screen';

  constructor(private readonly openSheet: (open: boolean) => void) {
    this.bar.addEventListener('click', (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]')?.dataset.tab;
      if (!tab) {
        return;
      }
      if (tab === 'chart') {
        this.openSheet(false);
      } else {
        this.openSheet(true);
        document.querySelector<HTMLElement>(`.side-tabs [data-pane=${tab === 'more' ? this.more : tab}]`)?.click();
      }
      this.sync();
    });
    $('.side-tabs').addEventListener('click', () => this.sync());
  }

  sync() {
    const pane = document.querySelector<HTMLElement>('.side-tabs .active')?.dataset.pane ?? 'watch';
    if (!OWN.has(pane)) {
      this.more = pane;
    }
    const open = !document.body.classList.contains('no-sidebar');
    const current = !open ? 'chart' : OWN.has(pane) ? pane : 'more';
    for (const b of this.bar.querySelectorAll<HTMLElement>('[data-tab]')) {
      if (b.dataset.tab === current) {
        b.setAttribute('aria-current', 'page');
      } else {
        b.removeAttribute('aria-current');
      }
    }
  }
}
