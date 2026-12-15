import { HORIZONS, type OptionOutlook, type StrikeTotals } from '../../shared/options';
import { newYorkDay, newYorkTime } from '../data/sessions';
import { withAlpha, type DrawingView } from './drawings';
import { FONT_SMALL } from './fonts';
import type { ChartLayer } from './layer';

const DAY = 86_400_000;
const YEAR = 365 * DAY;
const UPPER = '#089981';
const LOWER = '#f23645';
const CALLS = '#2962ff';
const PUTS = '#f23645';
const CURVE_STEPS = 12;
const PROFILE_SHARE = 0.2;
const PROFILE_MAX = 220;
const LABEL_MIN_H = 12;
const COUNT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

export type ProfileMetric = 'volume' | 'interest';

export interface OptionsOverlay {
  move: boolean;
  profile: boolean;
  metric: ProfileMetric;
  horizon: number;
  deviations: number;
}

// Saved settings can come from a backup or another version.
export function overlayOf(saved: Partial<OptionsOverlay> | null | undefined): OptionsOverlay {
  return {
    move: saved?.move === true,
    profile: saved?.profile === true,
    metric: saved?.metric === 'interest' ? 'interest' : 'volume',
    horizon: HORIZONS.includes(saved?.horizon as number) ? saved!.horizon! : 30,
    deviations: [1, 2, 3].includes(saved?.deviations as number) ? saved!.deviations! : 1,
  };
}

export interface ExpectedPoint {
  expiry: string;
  at: number;
  iv: number;
  computed?: true;
  // The move in price, up or down, and as a fraction of it.
  move: number;
  share: number;
}

export const expiryTime = (expiry: string) => newYorkTime(expiry, '16:00');
export const daysTo = (expiry: string, now: number) => newYorkDay(expiryTime(expiry)) - newYorkDay(now);

// Alpaca's volatilities count whole days to expiry (its vegas show it), so the same days have to undo them. On the last
// day there are only the hours left.
const timeLeft = (expiry: string, now: number) => daysTo(expiry, now) * DAY || expiryTime(expiry) - now;

// A year's implied volatility scaled to the time left: price × IV × √(time ÷ year), times the standard deviations.
export const moveShare = (iv: number, ms: number, deviations: number) => iv * Math.sqrt(Math.max(0, ms) / YEAR) * deviations;

export function expectedPoints(outlook: OptionOutlook, price: number, deviations: number, now: number): ExpectedPoint[] {
  return outlook.points.flatMap(({ expiry, iv, computed }) => {
    const at = expiryTime(expiry);
    const share = moveShare(iv, timeLeft(expiry, now), deviations);
    return at > now ? [{ expiry, at, iv, computed, share, move: price * share }] : [];
  });
}

export const strikeTotal = (s: StrikeTotals, metric: ProfileMetric): [calls: number, puts: number] =>
  metric === 'volume' ? [s.callVolume, s.putVolume] : [s.callInterest, s.putInterest];

export interface LayerSource {
  price(): number | undefined;
  // Undefined when the bars have no even time axis to place an expiration on.
  lastTime(): number | undefined;
  intervalMs: number;
  now(): number;
}

interface Spot {
  t: number;
  share: number;
}

export class OptionsLayer implements ChartLayer {
  private readonly widest: number;

  constructor(
    private readonly outlook: OptionOutlook,
    private readonly source: LayerSource,
    private readonly deviations: number | null,
    private readonly metric: ProfileMetric | null,
  ) {
    this.widest = metric ? Math.max(0, ...outlook.strikes.flatMap((s) => strikeTotal(s, metric))) : 0;
  }

  // A point sits on the bar its expiration falls in, and of several in one bar only the last is drawn.
  private spots(): Spot[] {
    const last = this.source.lastTime();
    if (this.deviations === null || last === undefined) {
      return [];
    }
    const { intervalMs } = this.source;
    const out: Spot[] = [];
    for (const p of expectedPoints(this.outlook, 1, this.deviations, this.source.now())) {
      const t = last + Math.max(0, Math.floor((p.at - last) / intervalMs)) * intervalMs;
      if (out.at(-1)?.t === t) {
        out.pop();
      }
      out.push({ t, share: p.share });
    }
    return out.length > 1 && out[0].t === last ? out.slice(1) : out;
  }

  // Bars from the last to the furthest point, and one to clear it.
  get ahead() {
    const spot = this.spots().at(-1);
    return spot ? (spot.t - this.source.lastTime()!) / this.source.intervalMs + 1 : 0;
  }

  extend(low: number, high: number, to: number): [number, number] {
    const price = this.source.price();
    let share = 0;
    for (const s of this.spots()) {
      if (s.t <= to) {
        share = Math.max(share, s.share);
      }
    }
    return price && share ? [Math.min(low, price * (1 - share)), Math.max(high, price * (1 + share))] : [low, high];
  }

  tags() {
    const price = this.source.price();
    const last = this.spots().at(-1);
    return price && last
      ? [
          { price: price * (1 + last.share), color: UPPER },
          { price: price * (1 - last.share), color: LOWER },
        ]
      : [];
  }

  draw(view: DrawingView) {
    this.drawProfile(view);
    this.drawCone(view);
  }

  private drawCone(view: DrawingView) {
    const price = this.source.price();
    const from = this.source.lastTime();
    const spots = this.spots();
    if (!price || from === undefined || !spots.length) {
      return;
    }
    const { ctx, width } = view;
    ctx.save();
    ctx.lineWidth = 1.5;
    for (const [sign, color] of [[1, UPPER], [-1, LOWER]] as const) {
      const line = new Path2D();
      line.moveTo(view.x(from), view.y(price));
      let before: Spot = { t: from, share: 0 };
      for (const spot of spots) {
        const a = view.x(before.t);
        const b = view.x(spot.t);
        for (let k = 1; k <= CURVE_STEPS; k++) {
          const f = k / CURVE_STEPS;
          // Variance, not its root, builds up evenly between two expirations.
          const share = Math.sqrt(before.share ** 2 + f * (spot.share ** 2 - before.share ** 2));
          line.lineTo(a + (b - a) * f, view.y(price * (1 + sign * share)));
        }
        before = spot;
      }
      const end = view.y(price * (1 + sign * before.share));
      line.lineTo(Math.max(width, view.x(before.t)), end);
      const area = new Path2D(line);
      area.lineTo(Math.max(width, view.x(before.t)), view.y(price));
      area.closePath();
      ctx.fillStyle = withAlpha(color, 0.08);
      ctx.fill(area);
      ctx.strokeStyle = color;
      ctx.stroke(line);
      ctx.fillStyle = color;
      for (const spot of spots) {
        ctx.beginPath();
        ctx.arc(view.x(spot.t), view.y(price * (1 + sign * spot.share)), 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private drawProfile(view: DrawingView) {
    const { strikes } = this.outlook;
    if (!this.metric || !this.widest) {
      return;
    }
    const { ctx, theme, width, top, bottom } = view;
    const room = Math.min(PROFILE_MAX, width * PROFILE_SHARE);
    ctx.save();
    ctx.font = FONT_SMALL;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    let slot = 28;
    for (let i = 1; i < strikes.length; i++) {
      slot = Math.min(slot, view.y(strikes[i - 1].strike) - view.y(strikes[i].strike));
    }
    const bar = Math.max(1, (slot - 2) / 2);
    for (const s of strikes) {
      const y = view.y(s.strike);
      const [calls, puts] = strikeTotal(s, this.metric);
      if (y < top - slot || y > bottom + slot || !(calls || puts)) {
        continue;
      }
      const callW = (calls / this.widest) * room;
      const putW = (puts / this.widest) * room;
      ctx.fillStyle = withAlpha(CALLS, 0.55);
      ctx.fillRect(width - callW, y - bar, callW, bar);
      ctx.fillStyle = withAlpha(PUTS, 0.55);
      ctx.fillRect(width - putW, y, putW, bar);
      if (slot >= LABEL_MIN_H && this.deviations === null) {
        ctx.fillStyle = theme.textMuted;
        ctx.fillText(`${COUNT.format(calls)} x ${COUNT.format(puts)}`, width - Math.max(callW, putW) - 6, y);
      }
    }
    ctx.restore();
  }
}
