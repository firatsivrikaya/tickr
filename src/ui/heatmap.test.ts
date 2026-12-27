import { describe, expect, it } from 'vitest';
import type { ScreenerRow } from '../data/screener';
import { heatmapRows, sectorBlocks, sectorChange, squarify, tileColor, tileText } from './heatmap';

const row = (ticker: string, base: string, quote: string, volumeUsd: number, lists?: string[]): ScreenerRow => ({
  id: `X:${ticker}`,
  ticker,
  base,
  quote,
  price: 1,
  change: 0,
  changePct: 0,
  high: 1,
  low: 1,
  quoteVolume: volumeUsd,
  volumeUsd,
  range: NaN,
  lists,
});

describe('squarify', () => {
  it('tiles the whole area with each rectangle in proportion to its value', () => {
    const values = [6, 6, 4, 3, 2, 2, 1];
    const rects = squarify(values, 600, 400);
    const total = values.reduce((a, v) => a + v, 0);
    rects.forEach((r, i) => {
      expect(r.w * r.h).toBeCloseTo((values[i] / total) * 600 * 400, 6);
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(600 + 1e-9);
      expect(r.y + r.h).toBeLessThanOrEqual(400 + 1e-9);
    });
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const [a, b] = [rects[i], rects[j]];
        const across = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const down = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        expect(Math.max(0, across) * Math.max(0, down)).toBeLessThan(1e-6);
      }
    }
  });

  it('matches the worked example from the paper', () => {
    const rects = squarify([6, 6, 4, 3, 2, 2, 1], 6, 4);
    expect(rects[0]).toEqual({ x: 0, y: 0, w: 3, h: 2 });
    expect(rects[1]).toEqual({ x: 0, y: 2, w: 3, h: 2 });
    expect(rects[2].x).toBeCloseTo(3);
    expect(rects[2].w).toBeCloseTo(12 / 7);
  });

  it('returns empty rectangles when there is nothing to size', () => {
    expect(squarify([0, 0], 100, 100)).toEqual([
      { x: 0, y: 0, w: 0, h: 0 },
      { x: 0, y: 0, w: 0, h: 0 },
    ]);
  });
});

describe('heatmapRows', () => {
  it('keeps crypto quoted in USDT without stablecoins or tokenized stocks, biggest first', () => {
    const rows = [
      row('ETHUSDT', 'ETH', 'USDT', 5),
      row('BTCUSDT', 'BTC', 'USDT', 9),
      row('USDCUSDT', 'USDC', 'USDT', 8),
      row('FDUSDUSDT', 'FDUSD', 'USDT', 7),
      row('EURUSDT', 'EUR', 'USDT', 6),
      row('BTCUSDC', 'BTC', 'USDC', 9),
      row('TSLABUSDT', 'TSLAB', 'USDT', 9),
      row('SHIBUSDT', 'SHIB', 'USDT', 1),
      row('UUSDT', 'U', 'USDT', 9),
      row('MUBUSDT', 'MUB', 'USDT', 9),
      row('ARBUSDT', 'ARB', 'USDT', 2),
      row('DEADUSDT', 'DEAD', 'USDT', NaN),
    ];
    expect(heatmapRows(rows, 'crypto', new Set(['TSLAB', 'MUB'])).map((r) => r.ticker)).toEqual(['BTCUSDT', 'ETHUSDT', 'ARBUSDT', 'SHIBUSDT']);
  });

  it('keeps coin perpetuals and leaves out the ones on stocks and commodities', () => {
    const rows = [
      { ...row('BTCUSDT.P', 'BTC', 'USDT', 9) },
      { ...row('TSLAUSDT.P', 'TSLA', 'USDT', 8), tradfi: true },
      { ...row('USDCUSDT.P', 'USDC', 'USDT', 7) },
      { ...row('BTCUSDC.P', 'BTC', 'USDC', 6) },
    ];
    expect(heatmapRows(rows, 'perps').map((r) => r.ticker)).toEqual(['BTCUSDT.P']);
  });

  it('takes US stocks from the most active list', () => {
    const rows = [
      row('AAPL', 'AAPL', '', 5, ['active']),
      row('PENNY', 'PENNY', '', 9, ['gainers']),
      row('NVDA', 'NVDA', '', 7, ['active', 'gainers']),
    ];
    expect(heatmapRows(rows, 'us').map((r) => r.ticker)).toEqual(['NVDA', 'AAPL']);
  });
});

describe('tileColor', () => {
  it('blends from flat to full colour by the size of the move', () => {
    expect(tileColor(0)).toBe('color-mix(in srgb, var(--up) 0%, var(--hm-flat))');
    expect(tileColor(-3)).toBe('color-mix(in srgb, var(--down) 100%, var(--hm-flat))');
    expect(tileColor(10)).toBe('color-mix(in srgb, var(--up) 100%, var(--hm-flat))');
  });
});

describe('tileText', () => {
  it('shows only the lines that fit, none of them under 11 px', () => {
    expect(tileText(200, 200)).toEqual({ font: 28, lines: 3 });
    for (let w = 10; w <= 300; w += 7) {
      for (let h = 10; h <= 300; h += 7) {
        const { font, lines } = tileText(w, h);
        const used = [font, Math.max(11, font * 0.75), Math.max(11, font * 0.6)].slice(0, lines).reduce((sum, size) => sum + size * 1.1, 0) + font * 0.1 * Math.max(0, lines - 1);
        expect(used, `${w}x${h}`).toBeLessThanOrEqual(h);
        expect(font).toBeGreaterThanOrEqual(11);
      }
    }
    expect(tileText(30, 100).lines).toBe(0);
  });
});

describe('sectors', () => {
  const stock = (ticker: string, sector: string, worth: number, changePct = 0) => ({ ...row(ticker, ticker, 'NYSE', worth), sector, changePct });

  it('gives each sector room by what it is worth, and its stocks theirs under its name', () => {
    const blocks = sectorBlocks([stock('A', 'Energy', 10), stock('B', 'Technology', 60), stock('C', 'Technology', 30)], 800, 500);
    expect(blocks.map((b) => [b.name, b.rows.map((r) => r.ticker)])).toEqual([['Technology', ['B', 'C']], ['Energy', ['A']]]);
    expect(blocks[0].w * blocks[0].h).toBeCloseTo(0.9 * 800 * 500, 6);
    for (const b of blocks) {
      for (const t of b.tiles) {
        expect(t.y).toBeGreaterThan(b.y + 15);
        expect(t.x + t.w).toBeLessThanOrEqual(b.x + b.w);
        expect(t.y + t.h).toBeLessThanOrEqual(b.y + b.h);
      }
    }
  });

  it('changes by what its stocks were worth before, not by their mean', () => {
    expect(sectorChange([stock('A', 'X', 200, 100), stock('B', 'X', 300, 0), stock('C', 'X', 5, NaN)])).toBeCloseTo(25);
    expect(sectorChange([stock('C', 'X', 5, NaN)])).toBeNaN();
    expect(tileColor(NaN)).toBe('var(--hm-flat)');
    expect(tileColor(20, 40)).not.toBe(tileColor(20));
  });
});
