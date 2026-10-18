import type { Candle } from '../data/types';
import {
  atr,
  bollinger,
  crossover,
  crossunder,
  dmi,
  donchian,
  ema,
  floorPivots,
  keltner,
  macd,
  pivotHigh,
  pivotLow,
  rsi,
  sma,
  stochastic,
  supertrend,
  vwap,
} from './math';

export interface IndicatorSeries {
  label: string;
  values: number[];
  color: string;
  style: 'line' | 'histogram';
  stepped?: boolean;
  colorAt?: (value: number, index: number) => string;
}

export interface Marker {
  index: number;
  price: number;
  position: 'above' | 'below';
  color: string;
  text?: string;
}

export interface Ray {
  index: number;
  price: number;
  color: string;
}

export interface IndicatorOutput {
  series: IndicatorSeries[];
  range?: [number, number];
  levels?: number[];
  fillBand?: string;
  markers?: Marker[];
  rays?: Ray[];
  autoscale?: boolean;
}

export interface ComputeContext {
  intervalMs: number;
}

export type IndicatorGroup = 'Moving averages' | 'Volatility & channels' | 'Momentum' | 'Volume' | 'Levels & signals';

export interface IndicatorDef {
  id: string;
  name: string;
  label: string;
  group: IndicatorGroup;
  overlay: boolean;
  usage?: number;
  compute(candles: Candle[], ctx: ComputeContext): IndicatorOutput;
}

const UP = '#26b67f';
const DOWN = '#ef4f5f';
const DAY_MS = 86_400_000;

const cols = (c: Candle[]) => ({
  time: c.map((x) => x.time),
  open: c.map((x) => x.open),
  high: c.map((x) => x.high),
  low: c.map((x) => x.low),
  close: c.map((x) => x.close),
  volume: c.map((x) => x.volume),
});

const line = (label: string, values: number[], color: string): IndicatorSeries => ({ label, values, color, style: 'line' });

function crossMarkers(fast: number[], slow: number[], up: string, down: string): Marker[] {
  const over = crossover(fast, slow);
  const under = crossunder(fast, slow);
  const out: Marker[] = [];
  for (let i = 0; i < fast.length; i++) {
    if (over[i]) out.push({ index: i, price: Math.min(fast[i], slow[i]), position: 'below', color: UP, text: up });
    if (under[i]) out.push({ index: i, price: Math.max(fast[i], slow[i]), position: 'above', color: DOWN, text: down });
  }
  return out;
}

function sessionKey(intervalMs: number) {
  if (intervalMs < DAY_MS) return (t: number) => Math.floor(t / DAY_MS);
  if (intervalMs < 7 * DAY_MS) return (t: number) => Math.floor((t + 3 * DAY_MS) / (7 * DAY_MS)); // UTC weeks from Monday
  return (t: number) => {
    const d = new Date(t);
    return d.getUTCFullYear() * 12 + d.getUTCMonth();
  };
}

export const INDICATORS: IndicatorDef[] = [
  {
    id: 'sma20',
    name: 'Simple Moving Average (20)',
    label: 'SMA 20',
    group: 'Moving averages',
    overlay: true,
    usage: 373,
    compute: (c) => ({ series: [line('SMA', sma(cols(c).close, 20), '#f0b429')] }),
  },
  {
    id: 'ema50',
    name: 'Exponential Moving Average (50)',
    label: 'EMA 50',
    group: 'Moving averages',
    overlay: true,
    usage: 327,
    compute: (c) => ({ series: [line('EMA', ema(cols(c).close, 50), '#5b8def')] }),
  },
  {
    id: 'ema200',
    name: 'Exponential Moving Average (200)',
    label: 'EMA 200',
    group: 'Moving averages',
    overlay: true,
    usage: 327,
    compute: (c) => ({ series: [line('EMA', ema(cols(c).close, 200), '#c56cf0')] }),
  },
  {
    id: 'macross',
    name: 'MA Cross 50/200 (golden / death cross)',
    label: 'SMA 50/200 cross',
    group: 'Moving averages',
    overlay: true,
    usage: 204,
    compute: (c) => {
      const close = cols(c).close;
      const fast = sma(close, 50);
      const slow = sma(close, 200);
      return {
        series: [line('Fast', fast, '#f0b429'), line('Slow', slow, '#c56cf0')],
        markers: crossMarkers(fast, slow, 'Golden', 'Death'),
      };
    },
  },
  {
    id: 'ribbon',
    name: 'EMA Ribbon (8–89)',
    label: 'EMA ribbon',
    group: 'Moving averages',
    overlay: true,
    usage: 327,
    compute: (c) => {
      const close = cols(c).close;
      const lengths = [8, 13, 21, 34, 55, 89];
      const colors = ['#8be3d6', '#5ccdc9', '#3fb0c6', '#3d91cf', '#4c73d6', '#6559d2'];
      return { series: lengths.map((n, k) => line(String(n), ema(close, n), colors[k])) };
    },
  },

  {
    id: 'bb',
    name: 'Bollinger Bands (20, 2)',
    label: 'BB 20 2',
    group: 'Volatility & channels',
    overlay: true,
    usage: 30,
    compute: (c) => {
      const b = bollinger(cols(c).close, 20, 2);
      return {
        series: [line('Upper', b.upper, '#3fb6c6'), line('Basis', b.mid, '#e8833a'), line('Lower', b.lower, '#3fb6c6')],
        fillBand: 'rgba(63, 182, 198, 0.07)',
      };
    },
  },
  {
    id: 'keltner',
    name: 'Keltner Channels (20, ATR 10, 2)',
    label: 'KC 20 10 2',
    group: 'Volatility & channels',
    overlay: true,
    usage: 9,
    compute: (c) => {
      const { high, low, close } = cols(c);
      const k = keltner(high, low, close, 20, 10, 2);
      return {
        series: [line('Upper', k.upper, '#8c7ae6'), line('Basis', k.mid, '#8c7ae6'), line('Lower', k.lower, '#8c7ae6')],
        fillBand: 'rgba(140, 122, 230, 0.06)',
      };
    },
  },
  {
    id: 'donchian',
    name: 'Donchian Channels (20)',
    label: 'DC 20',
    group: 'Volatility & channels',
    overlay: true,
    usage: 8,
    compute: (c) => {
      const { high, low } = cols(c);
      const d = donchian(high, low, 20);
      return {
        series: [line('Upper', d.upper, '#2fa4a9'), line('Basis', d.mid, '#e8833a'), line('Lower', d.lower, '#2fa4a9')],
        fillBand: 'rgba(47, 164, 169, 0.06)',
      };
    },
  },
  {
    id: 'supertrend',
    name: 'SuperTrend (10, 3)',
    label: 'SuperTrend 10 3',
    group: 'Volatility & channels',
    overlay: true,
    usage: 18,
    compute: (c) => {
      const { high, low, close } = cols(c);
      const st = supertrend(high, low, close, 10, 3);
      const markers: Marker[] = [];
      for (let i = 1; i < c.length; i++) {
        if (st.dir[i - 1] === -1 && st.dir[i] === 1)
          markers.push({ index: i, price: st.line[i], position: 'below', color: UP, text: 'Buy' });
        if (st.dir[i - 1] === 1 && st.dir[i] === -1)
          markers.push({ index: i, price: st.line[i], position: 'above', color: DOWN, text: 'Sell' });
      }
      return {
        series: [
          line('Up', st.line.map((v, i) => (st.dir[i] === 1 ? v : NaN)), UP),
          line('Down', st.line.map((v, i) => (st.dir[i] === -1 ? v : NaN)), DOWN),
        ],
        markers,
      };
    },
  },
  {
    id: 'atr',
    name: 'Average True Range (14)',
    label: 'ATR 14',
    group: 'Volatility & channels',
    overlay: false,
    usage: 361,
    compute: (c) => {
      const { high, low, close } = cols(c);
      return { series: [line('ATR', atr(high, low, close, 14), '#e8833a')] };
    },
  },

  {
    id: 'rsi14',
    name: 'Relative Strength Index (14)',
    label: 'RSI 14',
    group: 'Momentum',
    overlay: false,
    usage: 129,
    compute: (c) => ({
      series: [line('RSI', rsi(cols(c).close, 14), '#a78bfa')],
      range: [0, 100],
      levels: [30, 70],
    }),
  },
  {
    id: 'macd',
    name: 'MACD (12, 26, 9)',
    label: 'MACD 12 26 9',
    group: 'Momentum',
    overlay: false,
    usage: 31,
    compute: (c) => {
      const m = macd(cols(c).close, 12, 26, 9);
      return {
        series: [
          {
            label: 'Hist',
            values: m.hist,
            color: '#888',
            style: 'histogram',
            colorAt: (v, i) => {
              const rising = i > 0 && v >= m.hist[i - 1];
              if (v >= 0) return rising ? UP : '#9fdcc5';
              return rising ? '#f5a6ad' : DOWN;
            },
          },
          line('MACD', m.line, '#5b8def'),
          line('Signal', m.signal, '#f0883e'),
        ],
        levels: [0],
      };
    },
  },
  {
    id: 'stoch',
    name: 'Stochastic (14, 3, 3)',
    label: 'Stoch 14 3 3',
    group: 'Momentum',
    overlay: false,
    usage: 20,
    compute: (c) => {
      const { high, low, close } = cols(c);
      const s = stochastic(high, low, close, 14, 3, 3);
      return { series: [line('%K', s.k, '#5b8def'), line('%D', s.d, '#f0883e')], range: [0, 100], levels: [20, 80] };
    },
  },
  {
    id: 'adx',
    name: 'ADX / DMI (14)',
    label: 'DMI 14',
    group: 'Momentum',
    overlay: false,
    usage: 36,
    compute: (c) => {
      const { high, low, close } = cols(c);
      const d = dmi(high, low, close, 14);
      return {
        series: [line('ADX', d.adx, '#e05fa0'), line('+DI', d.plus, UP), line('−DI', d.minus, DOWN)],
        levels: [25],
      };
    },
  },

  {
    id: 'vwap',
    name: 'VWAP (loaded range)',
    label: 'VWAP',
    group: 'Volume',
    overlay: true,
    usage: 95,
    compute: (c) => {
      const { high, low, close, volume } = cols(c);
      return { series: [line('VWAP', vwap(high, low, close, volume), '#e05fa0')] };
    },
  },

  {
    id: 'swings',
    name: 'Swing Pivots → Support/Resistance (10, 10)',
    label: 'Pivots HL 10 10',
    group: 'Levels & signals',
    overlay: true,
    usage: 285,
    compute: (c) => {
      const { high, low } = cols(c);
      const ph = pivotHigh(high, 10, 10);
      const pl = pivotLow(low, 10, 10);
      const markers: Marker[] = [];
      const highs: Ray[] = [];
      const lows: Ray[] = [];
      for (let i = 0; i < c.length; i++) {
        if (!Number.isNaN(ph[i])) {
          markers.push({ index: i, price: ph[i], position: 'above', color: DOWN });
          highs.push({ index: i, price: ph[i], color: 'rgba(239, 79, 95, 0.55)' });
        }
        if (!Number.isNaN(pl[i])) {
          markers.push({ index: i, price: pl[i], position: 'below', color: UP });
          lows.push({ index: i, price: pl[i], color: 'rgba(38, 182, 127, 0.55)' });
        }
      }
      return { series: [], markers, rays: [...highs.slice(-3), ...lows.slice(-3)], autoscale: false };
    },
  },
  {
    id: 'floor',
    name: 'Pivot Points — classic floor (prior session)',
    label: 'Pivots classic',
    group: 'Levels & signals',
    overlay: true,
    usage: 285,
    compute: (c, ctx) => {
      const { time, high, low, close } = cols(c);
      const p = floorPivots(time, high, low, close, sessionKey(ctx.intervalMs));
      const lvl = (label: string, values: number[], color: string): IndicatorSeries => ({
        ...line(label, values, color),
        stepped: true,
      });
      return {
        series: [
          lvl('R3', p.r3, DOWN),
          lvl('R2', p.r2, DOWN),
          lvl('R1', p.r1, DOWN),
          lvl('P', p.p, '#f0b429'),
          lvl('S1', p.s1, UP),
          lvl('S2', p.s2, UP),
          lvl('S3', p.s3, UP),
        ],
        autoscale: false,
      };
    },
  },
];

export const indicatorById = (id: string) => INDICATORS.find((d) => d.id === id);
