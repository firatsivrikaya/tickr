import { describe, expect, it, vi } from 'vitest';
import { describeAlert, isAlert, seriesTriggered, studyText, type Alert, type AlertStudy } from './alerts';
import type { Candle, ConnectionState } from './data/types';
import { StudyAlerts, type BarFeed } from './studyAlerts';
import { script } from './pine/testkit';

const M = 60_000;
const T0 = Date.UTC(2026, 9, 18, 12);
const bar = (i: number, close: number): Candle => ({ time: T0 + i * M, open: close, high: close, low: close, close, volume: 1 });

const sma2: AlertStudy = { id: 'sma', params: { length: 2 }, label: 'SMA 2', series: ['SMA'], subject: 0, target: -1, value: 10, interval: '1m', onClose: true };
const alert = (over: Partial<Alert> = {}, study: Partial<AlertStudy> = {}): Alert => ({
  id: 'a',
  symbol: 'BINANCE:BTCUSDT',
  condition: 'crossUp',
  price: 10,
  repeat: false,
  active: true,
  created: 0,
  study: { ...sma2, ...study },
  ...over,
});

function fakeFeed(history: Candle[]) {
  let push: (c: Candle) => void = () => {};
  let state: (s: ConnectionState) => void = () => {};
  const unsubscribe = vi.fn();
  const feed: BarFeed = {
    fetchCandles: vi.fn(async () => history),
    subscribeCandles: vi.fn((_s, _iv, onCandle, onState) => {
      push = onCandle;
      state = onState ?? (() => {});
      return unsubscribe;
    }),
  };
  return { feed, unsubscribe, push: (c: Candle) => push(c), state: (s: ConnectionState) => state(s) };
}

async function setup(alerts: Alert[], history: Candle[]) {
  const fired: [string, number, number][] = [];
  const f = fakeFeed(history);
  const engine = new StudyAlerts(f.feed, { onFire: (a, price, _now, value) => fired.push([a.id, price, value]), now: () => T0 });
  engine.setAlerts(alerts);
  await vi.waitFor(() => expect(f.feed.subscribeCandles).toHaveBeenCalled());
  return { ...f, engine, fired };
}

describe('seriesTriggered', () => {
  it('crosses when the gap between two series changes sign, touching included', () => {
    expect(seriesTriggered('crossUp', 1, 2, 2, 2)).toBe(true);
    expect(seriesTriggered('crossDown', 3, 2, 1, 1.5)).toBe(true);
    expect(seriesTriggered('cross', 3, 2, 4, 2)).toBe(false);
    expect(seriesTriggered('above', NaN, NaN, 5, 4)).toBe(true);
    expect(seriesTriggered('crossUp', NaN, 2, 3, 2)).toBe(false);
  });
});

describe('studyText', () => {
  it('keeps what an alert may carry and drops the rest', () => {
    expect(studyText('Buy ▲ signal: "strong"')).toBe('Buy signal strong');
    expect(studyText('RSI(14) > 70 %')).toBe('RSI(14) 70 %');
    expect(studyText('★★★')).toBe('Alert');
    expect(studyText('x'.repeat(50))).toHaveLength(40);
  });
});

describe('StudyAlerts', () => {
  it('fires on bar close when the closed bar crosses, not on the tick inside it', async () => {
    // SMA(2) of the closed bars 8, 8 is 8. The forming bar moves to 20: the tick preview is 14 but the alert waits
    // for the close; once the next bar starts, the closed SMA (8 + 20) / 2 = 14 has crossed up through 10.
    const { push, fired } = await setup([alert()], [bar(0, 8), bar(1, 8), bar(2, 8)]);
    push(bar(2, 20));
    expect(fired).toEqual([]);
    push(bar(3, 20));
    expect(fired).toEqual([['a', 20, 14]]);
  });

  it('fires on the tick when asked to', async () => {
    const { push, fired, engine } = await setup([alert({}, { onClose: false })], [bar(0, 8), bar(1, 8), bar(2, 8)]);
    expect(engine.value(alert({}, { onClose: false }))).toBe(8);
    push(bar(2, 20));
    expect(fired).toEqual([['a', 20, 14]]);
  });

  it('compares price with a series', async () => {
    // Closed 10 and 12; forming 9 gives SMA (12 + 9) / 2 = 10.5 above price 9. A tick to 15 makes SMA 13.5 with
    // price 15 above it: price crossed up through the average.
    const a = alert({}, { subject: -1, target: 0, value: undefined, onClose: false });
    const { push, fired } = await setup([a], [bar(0, 10), bar(1, 12), bar(2, 9)]);
    push(bar(2, 15));
    expect(fired).toEqual([['a', 15, 15]]);
  });

  it('checks the bars that closed while it wasn’t running, and fires once', async () => {
    const history = [8, 8, 8, 8, 20, 20, 8, 20, 20, 20].map((close, i) => bar(i, close));
    const fired: [string, number, number][] = [];
    const f = fakeFeed(history);
    const seen = new Map([['a', history[2].time]]);
    const engine = new StudyAlerts(f.feed, { onFire: (a, price, _now, value) => fired.push([a.id, price, value]), now: () => T0, seen });
    engine.setAlerts([alert({ repeat: true })]);
    await vi.waitFor(() => expect(f.feed.subscribeCandles).toHaveBeenCalled());
    expect(fired).toEqual([['a', 20, 14]]);
    expect(seen.get('a')).toBe(history[8].time);
  });

  it('checks nothing from before an alert was first seen, or while it was paused', async () => {
    const history = [8, 8, 8, 8, 20, 20, 20].map((close, i) => bar(i, close));
    const { fired } = await setup([alert()], history);
    expect(fired).toEqual([]);
    const f = fakeFeed(history);
    const seen = new Map([['a', history[2].time]]);
    const paused: string[] = [];
    const engine = new StudyAlerts(f.feed, { onFire: (a) => paused.push(a.id), now: () => T0, seen });
    engine.setAlerts([alert({ active: false })]);
    expect(seen.size).toBe(0);
  });

  it('doesn’t fire again for a bar it already fired on before a restart', async () => {
    const history = [8, 8, 8, 8, 20, 20, 20].map((close, i) => bar(i, close));
    const fired: string[] = [];
    const f = fakeFeed(history);
    const seen = new Map([['a', history[3].time]]);
    const engine = new StudyAlerts(f.feed, { onFire: (a) => fired.push(a.id), now: () => T0 + 60 * M, seen });
    engine.setAlerts([alert({ repeat: true, fired: history[4].time + 1 })]);
    await vi.waitFor(() => expect(f.feed.subscribeCandles).toHaveBeenCalled());
    expect(fired).toEqual([]);
  });

  it('subscribes to nothing when catching up pauses the alert', async () => {
    const history = [8, 8, 8, 8, 20, 20, 20].map((close, i) => bar(i, close));
    const f = fakeFeed(history);
    const seen = new Map([['a', history[2].time]]);
    const paused = alert();
    const engine: StudyAlerts = new StudyAlerts(f.feed, { onFire: () => engine.setAlerts([{ ...paused, active: false }]), now: () => T0, seen });
    engine.setAlerts([paused]);
    await new Promise((r) => setTimeout(r, 10));
    expect(f.feed.subscribeCandles).not.toHaveBeenCalled();
    expect(seen.has('a')).toBe(false);
  });

  it('catches up on bars closed during a dropped connection', async () => {
    const history = [8, 8, 8, 8].map((close, i) => bar(i, close));
    const { state, fired, feed } = await setup([alert()], history);
    history.push(bar(4, 20), bar(5, 20), bar(6, 20));
    state('closed');
    state('open');
    await vi.waitFor(() => expect(fired).toEqual([['a', 20, 14]]));
    expect(feed.fetchCandles).toHaveBeenCalledTimes(2);
  });

  it('respects the repeat cooldown and paused alerts', async () => {
    const cooling = alert({ repeat: true, fired: T0 - 1000 }, { onClose: false });
    const { push, fired } = await setup([cooling], [bar(0, 8), bar(1, 8), bar(2, 8)]);
    push(bar(2, 20));
    expect(fired).toEqual([]);
  });

  it('drops streams no alert needs and rebuilds after a reconnect', async () => {
    const { feed, state, unsubscribe, engine } = await setup([alert()], [bar(0, 8), bar(1, 8), bar(2, 8)]);
    const live = () => vi.mocked(feed.subscribeCandles).mock.calls.length - unsubscribe.mock.calls.length;
    state('closed');
    state('open');
    await vi.waitFor(() => expect(feed.subscribeCandles).toHaveBeenCalledTimes(2));
    expect(feed.fetchCandles).toHaveBeenCalledTimes(2);
    expect(live()).toBe(1);
    engine.setAlerts([alert({ active: false })]);
    expect(live()).toBe(0);
  });

  it("runs a script that reads another symbol on that symbol's bars, loaded and kept live alongside", async () => {
    const def = script('//@version=6\nindicator("eth")\nplot(request.security("BINANCE:ETHUSDT", "", close))').def('eth');
    const btc = [0, 1, 2, 3, 4].map((i) => bar(i, 50));
    const eth = [100, 101, 102, 103, 106].map((c, i) => bar(i, c));
    const pushes = new Map<string, (c: Candle) => void>();
    const feed: BarFeed = {
      fetchCandles: vi.fn(async (symbol: string) => (symbol === 'BINANCE:ETHUSDT' ? eth : btc)),
      subscribeCandles: vi.fn((symbol: string, _iv, onCandle) => {
        pushes.set(symbol, onCandle);
        return () => {};
      }),
    };
    const fired: number[] = [];
    const engine = new StudyAlerts(feed, { onFire: (_a, _p, _n, value) => fired.push(value), resolve: () => def, now: () => T0 });
    engine.setAlerts([alert({}, { id: 'script:eth', value: 105 })]);
    await vi.waitFor(() => expect(pushes.has('BINANCE:BTCUSDT')).toBe(true));
    expect(pushes.has('BINANCE:ETHUSDT')).toBe(true);
    pushes.get('BINANCE:BTCUSDT')!(bar(5, 50));
    expect(fired).toEqual([106]);
  });

  describe('on figures from filings', () => {
    const filed = (i: number, eps: number) => ({ time: T0 + i * M, revenue: 1000, netIncome: 100, eps, shares: 10, equity: 500 });
    const pe: Partial<AlertStudy> = { id: 'pe', params: {}, label: 'P/E', series: ['P/E'], value: 20 };
    const run = async (alerts: Alert[], history: Candle[], filings: () => Promise<ReturnType<typeof filed>[]>, seen = new Map<string, number>()) => {
      const fired: [number, number][] = [];
      const f = fakeFeed(history);
      const engine = new StudyAlerts(f.feed, { onFire: (_a, price, _n, value) => fired.push([price, value]), now: () => T0, seen, filings, retryMs: 5 });
      engine.setAlerts(alerts);
      await vi.waitFor(() => expect(f.feed.subscribeCandles).toHaveBeenCalled());
      return { ...f, engine, fired, seen };
    };

    it('fires as the live price takes P/E below a value', async () => {
      const a = alert({ condition: 'crossDown' }, { ...pe, onClose: false });
      const { push, fired, engine } = await run([a], [bar(0, 45), bar(1, 45), bar(2, 45)], async () => [filed(0, 2)]);
      expect(engine.value(a)).toBe(22.5);
      push(bar(2, 41));
      expect(fired).toEqual([]);
      push(bar(2, 39));
      expect(fired).toEqual([[39, 19.5]]);
    });

    it('checks again the bars since a filing that was read late, so a figure crossing on it isn’t lost', async () => {
      const a = alert({}, { ...pe, id: 'eps', label: 'EPS', series: ['EPS'], value: 3 });
      const history = [0, 1, 2, 3, 4, 5].map((i) => bar(i, 45));
      const seen = new Map([['a', history[4].time]]);
      const early = await run([a], history, async () => [filed(0, 2)], seen);
      expect(early.fired).toEqual([]);
      early.engine.close();
      const late = await run([a], history, async () => [filed(0, 2), filed(3, 4)], seen);
      expect(late.fired).toEqual([[45, 4]]);
      late.engine.close();
      const again = await run([a], history, async () => [filed(0, 2), filed(3, 4)], seen);
      expect(again.fired).toEqual([]);
    });

    it('asks again when the filings can’t be read, without holding up the other alerts on those bars', async () => {
      let down = true;
      const a = alert({ condition: 'below' }, { ...pe, value: 30 });
      const { push, fired, feed } = await run([a, alert({ id: 'b' })], [bar(0, 8), bar(1, 8), bar(2, 8)], async () => {
        if (down) {
          throw new Error('SEC EDGAR answered 503.');
        }
        return [filed(0, 2)];
      });
      push(bar(2, 20));
      push(bar(3, 20));
      expect(fired).toEqual([[20, 14]]);
      down = false;
      await vi.waitFor(() => expect(feed.subscribeCandles).toHaveBeenCalledTimes(2));
      push(bar(3, 20));
      push(bar(4, 20));
      expect(fired).toContainEqual([8, 4]);
    });
  });

  it('shares one stream between alerts on the same symbol and interval', async () => {
    const { feed } = await setup([alert(), alert({ id: 'b' }, { params: { length: 3 }, label: 'SMA 3' })], [bar(0, 8), bar(1, 8), bar(2, 8)]);
    expect(feed.fetchCandles).toHaveBeenCalledTimes(1);
    expect(feed.subscribeCandles).toHaveBeenCalledTimes(1);
  });
});

describe('indicator alert text and validation', () => {
  const macd: AlertStudy = {
    id: 'macd',
    params: { fast: 12, slow: 26, signal: 9 },
    label: 'MACD 12 26 9',
    series: ['MACD', 'Signal', 'Histogram'],
    subject: 0,
    target: 1,
    interval: '1h',
    onClose: true,
  };

  it('reads naturally', () => {
    expect(describeAlert(alert({}, { id: 'rsi', label: 'RSI 14', series: ['RSI'], value: 70 }), 'BTCUSDT', '')).toBe(
      'BTCUSDT RSI 14 crossing up 70.00',
    );
    expect(describeAlert(alert({ symbol: 'NASDAQ:AAPL', study: macd }), 'AAPL', '')).toBe('AAPL MACD 12 26 9 crossing up Signal');
    expect(describeAlert(alert({}, { id: 'ema', label: 'EMA 200', series: ['EMA'], subject: -1, target: 0 }), 'BTCUSDT', '')).toBe(
      'BTCUSDT crossing up EMA 200',
    );
    const bands = { id: 'bb', label: 'BB 20 2', series: ['Basis', 'Upper', 'Lower'], subject: -1, target: 1 };
    expect(describeAlert(alert({}, bands), 'BTCUSDT', '')).toBe('BTCUSDT crossing up BB 20 2 Upper');
    expect(describeAlert(alert({}, { value: 0.00125 }), 'BTCUSDT', '')).toBe('BTCUSDT SMA 2 crossing up 0.00125');
  });

  it('validates the study shape strictly', () => {
    expect(isAlert(alert({ price: 0 }))).toBe(true);
    expect(isAlert(alert({ study: macd }))).toBe(true);
    expect(isAlert(alert({}, { subject: -1, target: -1 }))).toBe(false);
    expect(isAlert(alert({}, { target: -1, value: undefined }))).toBe(false);
    expect(isAlert(alert({}, { subject: 3 }))).toBe(false);
    expect(isAlert(alert({}, { id: 'Bad Id' }))).toBe(false);
    expect(isAlert(alert({}, { interval: 'forever' }))).toBe(false);
    expect(isAlert(alert({}, { label: '<b>' }))).toBe(false);
    expect(isAlert(alert({ condition: 'exitChannel' }))).toBe(false);
    expect(isAlert(alert({ price: 0, study: undefined }))).toBe(false);
    const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, k) => [`Setting_${k}`, k]));
    expect(isAlert(alert({}, { params: many(67) }))).toBe(true);
    expect(isAlert(alert({}, { params: many(257) }))).toBe(false);
    expect(isAlert(alert({}, { params: { 'Two words': 1 } }))).toBe(false);
    expect(isAlert(alert({}, { texts: { london: '0000-0600' } }))).toBe(true);
    expect(isAlert(alert({}, { texts: { london: 600 } as never }))).toBe(false);
    expect(isAlert(alert({}, { texts: { london: 'x'.repeat(501) } }))).toBe(false);
    expect(isAlert(alert({}, { texts: ['0000-0600'] as never }))).toBe(false);
  });
});
