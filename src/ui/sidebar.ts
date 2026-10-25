import { SIDEBAR_WIDTH, type Settings } from '../store';
import { $, press } from './dom';

const SIDEBAR_MIN = 280;
// The chart keeps at least this much room however wide the watchlist is dragged.
const CHART_MIN = 360;

// The watchlist's side panel, as wide as it was dragged. On a phone it is a sheet over the chart, so whether it is
// open holds for the visit only.
export class Sidebar {
  private sheetOpen = false;
  private readonly el = $('#watchlist');
  private readonly handle = $('.side-resize');

  constructor(
    private readonly settings: Pick<Settings, 'sidebar' | 'sidebarWidth'>,
    private readonly persist: () => void,
    private readonly phone: MediaQueryList,
    private readonly onApply: () => void = () => {},
  ) {
    $('#sidebar-btn').addEventListener('click', () => this.set(document.body.classList.contains('no-sidebar')));
    $('#sheet-close').addEventListener('click', () => this.set(false));
    phone.addEventListener('change', () => this.apply());
    this.handle.addEventListener('pointerdown', (e) => this.drag(e));
    this.handle.addEventListener('dblclick', () => this.setWidth(SIDEBAR_WIDTH, true));
    this.handle.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 50 : 10;
      if (e.key === 'ArrowLeft') {
        this.setWidth(settings.sidebarWidth + step, true);
      } else if (e.key === 'ArrowRight') {
        this.setWidth(settings.sidebarWidth - step, true);
      } else {
        return;
      }
      e.preventDefault();
    });
    window.addEventListener('resize', () => this.applyWidth());
    this.applyWidth();
  }

  set(open: boolean) {
    if (this.phone.matches) {
      this.sheetOpen = open;
    } else {
      this.settings.sidebar = open;
      this.persist();
    }
    this.apply();
  }

  apply() {
    const open = this.phone.matches ? this.sheetOpen : this.settings.sidebar;
    document.body.classList.toggle('no-sidebar', !open);
    press($('#sidebar-btn'), open);
    this.onApply();
  }

  private clamp(width: number) {
    return Math.round(Math.max(SIDEBAR_MIN, Math.min(width, window.innerWidth - CHART_MIN)));
  }

  private applyWidth() {
    const width = this.clamp(this.settings.sidebarWidth);
    this.el.style.setProperty('--sidebar-width', `${width}px`);
    this.handle.setAttribute('aria-valuenow', String(width));
  }

  private setWidth(width: number, save: boolean) {
    this.settings.sidebarWidth = this.clamp(width);
    this.applyWidth();
    if (save) {
      this.persist();
    }
  }

  private drag(e: PointerEvent) {
    if (e.button !== 0) {
      return;
    }
    e.preventDefault();
    const { handle } = this;
    const startX = e.clientX;
    const startWidth = this.el.getBoundingClientRect().width;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('dragging');
    document.body.classList.add('resizing-sidebar');
    const move = (m: PointerEvent) => this.setWidth(startWidth + startX - m.clientX, false);
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing-sidebar');
      this.persist();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', end, { once: true });
  }
}
