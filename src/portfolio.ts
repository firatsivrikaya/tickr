import type { TradeMark } from './chart/Chart';
import { isTrade, TRADES_KEY, type Trade } from '../shared/trades';
import { inOrder, realisedOf, type Holding } from '../shared/portfolio';
import { KEYS } from './keys';
import { read, write } from './storage';
import { money, qtyText, signedMoney } from './ui/money';

export * from '../shared/portfolio';

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

export const newTradeId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export const isOpening = (t: Trade) => t.id.startsWith('open-');

// Holdings kept before trades had dates each become an opening purchase on the day they're first read, with an id from
// their symbol, so two devices migrating apart merge to one each.
export function loadTrades(now = Date.now()): Trade[] {
  const stored = read<Partial<Trade>[]>(TRADES_KEY);
  if (Array.isArray(stored)) {
    return stored.filter((t) => isTrade(t));
  }
  const legacy = read<Partial<Holding>[]>(KEYS.legacyHoldings);
  const day = new Date(now).setHours(12, 0, 0, 0);
  const opened = (Array.isArray(legacy) ? legacy : []).flatMap((h): Trade[] =>
    typeof h?.symbol === 'string' && positive(h.qty) && typeof h.cost === 'number' && h.cost >= 0
      ? [{ id: `open-${h.symbol}`, symbol: h.symbol, side: 'buy', qty: h.qty, price: h.cost, time: day }]
      : [],
  );
  if (opened.length) {
    saveTrades(opened);
  }
  return opened;
}

export const saveTrades = (trades: Trade[]) => write(TRADES_KEY, trades);

// `shares` are the same trades in today's shares, which is what their gains are counted in.
export function tradeMarks(trades: Trade[], symbol: string, shares = trades): TradeMark[] {
  const realised = realisedOf(shares);
  return trades
    .filter((t) => t.symbol === symbol)
    .sort(inOrder)
    .map((t) => {
      const day = new Date(t.time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
      const head = `${t.side === 'buy' ? 'Bought' : 'Sold'} ${qtyText(t.qty)} · ${day}`;
      if (t.side === 'buy') {
        return { time: t.time, side: t.side, lines: [head, money(t.price)] };
      }
      const gain = realised.get(t.id) ?? 0;
      const cost = t.qty * t.price - gain;
      const pct = cost > 0 ? ` (${gain >= 0 ? '+' : '−'}${Math.abs((gain / cost) * 100).toFixed(1)}%)` : '';
      return { time: t.time, side: t.side, lines: [head, `${money(t.price)} · gain ${signedMoney(gain)}${pct}`] };
    });
}
