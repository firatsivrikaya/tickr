import { priceTicks } from '../chart/scales';
import { stepPrecision } from '../chart/format';
import { FONT_SMALL } from '../chart/fonts';
import type { Point } from '../../shared/strategy';

export interface StrategyShown {
  ends: Point[];
  then: Point[];
  spot: number;
  breakevens: number[];
  profit(price: number): [atEnd: number, then: number];
}

const AXIS_W = 56;
const AXIS_H = 20;
const PAD = 10;
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

export class StrategyChart {
  shown: StrategyShown | null = null;
  private hover: number | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onHover: (price: number | null) => void,
  ) {
    new ResizeObserver(() => this.draw()).observe(canvas);
    canvas.addEventListener('pointermove', (e) => this.point(e.offsetX));
    canvas.addEventListener('pointerdown', (e) => this.point(e.offsetX));
    canvas.addEventListener('pointerleave', () => this.point(null));
  }

  set(shown: StrategyShown) {
    this.shown = shown;
    this.draw();
  }

  private get span() {
    const { ends } = this.shown!;
    return [ends[0].price, ends[ends.length - 1].price] as const;
  }

  private point(x: number | null) {
    if (!this.shown) {
      return;
    }
    const [low, high] = this.span;
    const share = x === null ? null : (x - AXIS_W) / (this.canvas.clientWidth - AXIS_W);
    this.hover = share === null || share < 0 || share > 1 ? null : low + share * (high - low);
    this.draw();
    this.onHover(this.hover);
  }

  private draw() {
    const { canvas, shown } = this;
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    if (!shown || !w || !h) {
      return;
    }
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    const ctx = canvas.getContext('2d')!;
    ctx.scale(ratio, ratio);
    const style = getComputedStyle(canvas);
    const color = (name: string) => style.getPropertyValue(name).trim();
    const [low, high] = this.span;
    const values = [...shown.ends, ...shown.then].map((p) => p.profit);
    const [least, most] = [Math.min(0, ...values), Math.max(0, ...values)];
    const room = h - AXIS_H - PAD * 2;
    const x = (price: number) => AXIS_W + ((price - low) / (high - low)) * (w - AXIS_W);
    const y = (profit: number) => PAD + ((most - profit) / (most - least || 1)) * room;
    const zero = y(0);

    ctx.font = FONT_SMALL;
    ctx.fillStyle = color('--muted');
    ctx.strokeStyle = color('--border');
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    ctx.beginPath();
    for (const v of priceTicks(least, most, room).ticks) {
      ctx.fillText(`${v < 0 ? '−' : ''}$${compact.format(Math.abs(v))}`, AXIS_W - 8, y(v));
      ctx.moveTo(AXIS_W, Math.round(y(v)) + 0.5);
      ctx.lineTo(w, Math.round(y(v)) + 0.5);
    }
    ctx.stroke();
    ctx.textAlign = 'center';
    const prices = priceTicks(low, high, w / 2.5);
    for (const v of prices.ticks) {
      if (x(v) > AXIS_W + 16 && x(v) < w - 16) {
        ctx.fillText(v.toFixed(stepPrecision(prices.step)), x(v), h - AXIS_H / 2);
      }
    }

    const line = (points: readonly Point[]) => {
      ctx.beginPath();
      points.forEach((p) => ctx.lineTo(x(p.price), y(p.profit)));
    };
    for (const [name, top, height] of [['--up', 0, zero], ['--down', zero, h - AXIS_H - zero]] as const) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(AXIS_W, top, w - AXIS_W, Math.max(0, height));
      ctx.clip();
      line(shown.ends);
      ctx.strokeStyle = color(name);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.lineTo(w, zero);
      ctx.lineTo(AXIS_W, zero);
      ctx.closePath();
      ctx.globalAlpha = 0.14;
      ctx.fillStyle = color(name);
      ctx.fill();
      ctx.restore();
    }
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = color('--accent');
    line(shown.then);
    ctx.stroke();

    const upright = (price: number, name: string, dash: number[]) => {
      ctx.strokeStyle = color(name);
      ctx.lineWidth = 1;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(Math.round(x(price)) + 0.5, PAD);
      ctx.lineTo(Math.round(x(price)) + 0.5, h - AXIS_H);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    upright(shown.spot, '--muted', [3, 3]);
    ctx.fillStyle = color('--text');
    for (const b of shown.breakevens.filter((b) => b > low && b < high)) {
      ctx.beginPath();
      ctx.arc(x(b), zero, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    if (this.hover !== null) {
      upright(this.hover, '--text', []);
    }
  }
}
