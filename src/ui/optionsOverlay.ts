import type { OptionOutlook } from '../../shared/options';
import { BUILT } from '../chart/Chart';
import { OptionsLayer, overlayOf, type OptionsOverlay } from '../chart/optionsLayer';
import type { OptionsData } from '../data/options';
import { intervalMs } from '../data/intervals';
import { parseSymbol } from '../data/symbols';
import type { Pane } from '../pane';

const REFRESH_MS = 5 * 60_000;

// Draws the expected move and the strikes on each chart that has them turned on, and keeps them fresh.
export class OverlaySync {
  private readonly wanted = new WeakMap<Pane, string>();
  private readonly room = new WeakMap<Pane, number>();

  constructor(
    private readonly data: OptionsData,
    private readonly grid: { readonly panes: readonly Pane[] },
  ) {
    setInterval(() => {
      if (!document.hidden) {
        this.grid.panes.forEach((p) => void this.sync(p, true));
      }
    }, REFRESH_MS);
  }

  async sync(pane: Pane, again = false) {
    const { symbol } = pane;
    const overlay = overlayOf(pane.settings.options);
    const last = pane.chart.lastCandle();
    const on = (overlay.move || overlay.profile) && parseSymbol(symbol).market === 'us' && last && !pane.replay.active;
    const key = on ? JSON.stringify([symbol, pane.settings.interval, overlay]) : '';
    this.wanted.set(pane, key);
    if (!on) {
      pane.chart.setLayer(null);
      return;
    }
    const held = this.data.heldOutlook(symbol, overlay.horizon);
    if (!again) {
      this.draw(pane, held, overlay);
    }
    const fresh = await this.data.outlook(symbol, overlay.horizon, last.close, again).catch(() => null);
    if (fresh && this.wanted.get(pane) === key) {
      this.draw(pane, fresh, overlay);
    }
  }

  private draw(pane: Pane, outlook: OptionOutlook | undefined, overlay: OptionsOverlay) {
    const { chart } = pane;
    const source = {
      price: () => chart.lastCandle()?.close,
      lastTime: () => (BUILT.has(pane.settings.chartType) ? undefined : chart.lastCandle()?.time),
      intervalMs: intervalMs(pane.settings.interval),
      now: () => Date.now(),
    };
    const { move, profile, metric, deviations } = overlay;
    this.show(pane, outlook ? new OptionsLayer(outlook, source, move ? deviations : null, profile ? metric : null) : null);
  }

  // The chart scrolls only to make room that wasn't there or give back what no longer is, never on a refresh.
  private show(pane: Pane, layer: OptionsLayer | null) {
    const before = this.room.get(pane) ?? 0;
    const ahead = layer?.ahead ?? 0;
    this.room.set(pane, ahead);
    pane.chart.setLayer(layer, ahead, ahead > before || (!ahead && before > 0));
  }
}
