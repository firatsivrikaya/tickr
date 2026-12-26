import datetime
import json
import math
import sys

import numpy as np
import talib

FIX = sys.argv[1] if len(sys.argv) > 1 else 'src/indicators/fixtures'
DAY = 86_400_000
WARMUP = 300
nan = np.nan


def load(name):
    fx = json.load(open(f'{FIX}/{name}.json'))
    a = np.array(fx['rows'], dtype=float)
    return fx, a[:, 0], a[:, 1], a[:, 2], a[:, 3], a[:, 4], a[:, 5], a[:, 6]


def first(x):
    idx = np.where(np.isfinite(x))[0]
    return int(idx[0]) if len(idx) else -1


def rma(x, n):
    out = np.full(len(x), nan)
    s = first(x)
    if s < 0 or len(x) - s < n:
        return out
    prev = np.mean(x[s:s + n])
    out[s + n - 1] = prev
    for i in range(s + n, len(x)):
        prev = (prev * (n - 1) + x[i]) / n
        out[i] = prev
    return out


def ema(x, n):
    out = np.full(len(x), nan)
    s = first(x)
    if s < 0 or len(x) - s < n:
        return out
    k = 2 / (n + 1)
    prev = np.mean(x[s:s + n])
    out[s + n - 1] = prev
    for i in range(s + n, len(x)):
        prev = x[i] * k + prev * (1 - k)
        out[i] = prev
    return out


def rolling(x, n, f):
    out = np.full(len(x), nan)
    s = first(x)
    for i in range(max(s, 0) + n - 1, len(x)):
        out[i] = f(x[i - n + 1:i + 1])
    return out


def sma(x, n):
    return rolling(x, n, np.mean)


def wma(x, n):
    w = np.arange(1, n + 1)
    return rolling(x, n, lambda win: np.dot(win, w) / w.sum())


def tr_pine(h, l, c):
    tr = np.empty(len(c))
    tr[0] = h[0] - l[0]
    for i in range(1, len(c)):
        tr[i] = max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1]))
    return tr


def lag(x, n):
    out = np.full(len(x), nan)
    out[n:] = x[:len(x) - n]
    return out


def linreg(x, n):
    k = np.arange(n)
    def f(win):
        slope, intercept = np.polyfit(k, win, 1)
        return intercept + slope * (n - 1)
    return rolling(x, n, f)


def supertrend(h, l, c, period, mult):
    atr = rma(tr_pine(h, l, c), period)
    hl2 = (h + l) / 2
    line = np.full(len(c), nan)
    direction = np.zeros(len(c))
    upper = lower = nan
    trend = 1
    for i in range(len(c)):
        if not np.isfinite(atr[i]):
            continue
        bu, bl = hl2[i] + mult * atr[i], hl2[i] - mult * atr[i]
        if not np.isfinite(upper):
            upper, lower = bu, bl
        else:
            upper = bu if (bu < upper or c[i - 1] > upper) else upper
            lower = bl if (bl > lower or c[i - 1] < lower) else lower
        if trend == -1 and c[i] > upper:
            trend = 1
        elif trend == 1 and c[i] < lower:
            trend = -1
        direction[i] = trend
        line[i] = lower if trend == 1 else upper
    return line, direction


# KivancOzbilgic's SuperTrend (tradingview.com/script/r6dAP7yi), which tickr bundles as a Pine script
# (src/pine/bundled/supertrend.pine), written out as a plain loop: bands ratchet while the previous close stays
# on their side, and the trend flips when the close crosses the previous bar's band.
def trailing_supertrend(h, l, c, period, mult):
    atr = rma(tr_pine(h, l, c), period)
    hl2 = (h + l) / 2
    ups, dns, trends = np.full(len(c), nan), np.full(len(c), nan), np.ones(len(c))
    prev_up = prev_dn = prev_close = nan
    trend = 1
    for i in range(len(c)):
        up, dn = hl2[i] - mult * atr[i], hl2[i] + mult * atr[i]
        up1 = up if math.isnan(prev_up) else prev_up
        dn1 = dn if math.isnan(prev_dn) else prev_dn
        if prev_close > up1:
            up = max(up, up1)
        if prev_close < dn1:
            dn = min(dn, dn1)
        if trend == -1 and c[i] > dn1:
            trend = 1
        elif trend == 1 and c[i] < up1:
            trend = -1
        ups[i], dns[i], trends[i] = up, dn, trend
        prev_up, prev_dn, prev_close = up, dn, c[i]
    return ups, dns, trends


# HPotter's KAMA (tradingview.com/script/RsdQHpdq), bundled as src/pine/bundled/kama-hpotter.pine, as a plain
# loop. It seeds from 0 rather than from price, and until there are `n` bars of noise the efficiency ratio is 0
# (Pine compares na as false), so its warm-up differs from TA-Lib's KAMA.
def hpotter_kama(c, n):
    out = np.zeros(len(c))
    ama = 0.0
    for i in range(len(c)):
        ratio = 0.0
        if i >= n:
            noise = np.sum(np.abs(c[i - n + 1:i + 1] - c[i - n:i]))
            ratio = abs(c[i] - c[i - n]) / noise if noise != 0 else 0.0
        ama += (ratio * (0.666 - 0.0645) + 0.0645) ** 2 * (c[i] - ama)
        out[i] = ama
    return out


# TradingView's built-in: both exits on every bar, an ATR multiple from the highest high and the lowest low.
def chandelier(h, l, c, n, atr_n, mult):
    a = mult * rma(tr_pine(h, l, c), atr_n)
    return talib.MAX(h, n) - a, talib.MIN(l, n) + a


# Zeiierman's Adaptive Kalman Trend Filter (tradingview.com/script/fFINieF9), bundled as
# src/pine/bundled/kalman-trend.pine, as a plain loop of its standard model. Kept as published: the covariance's
# diagonal is set back to 1 on every bar (its `matrix.set` calls follow the `var` declaration rather than sit in it);
# the transition matrix's velocity term is never set, so the predicted velocity is 0; the second filter smooths the
# first's estimate; the bands' WMA runs only once 20 innovations are stored, so its first value comes 19 bars later.
def zeiierman_kalman(c, n=20, r1=500.0, r2=5000.0):
    def run(src, q, r):
        x0 = x1 = 0.0
        p = np.eye(2)
        f = np.array([[1.0, 1.0], [1.0, 0.0]])
        est, innovations = np.empty(len(src)), []
        for i in range(len(src)):
            p[0, 0] = p[1, 1] = 1.0
            pred = x0 + x1
            pp = f @ p @ f.T + q
            innovations.append(src[i] - pred)
            k = pp[:, 0] / (pp[0, 0] + r)
            x0, x1 = pred + k[0] * (src[i] - pred), k[1] * (src[i] - pred)
            p = (np.eye(2) - np.outer(k, [1.0, 0.0])) @ pp
            est[i] = x0
        return est, innovations
    first, _ = run(c, np.array([[0.01, 0.0001], [0.0001, 0.01]]), r1)
    est, innovations = run(first, np.array([[0.0, 0.0], [0.0, 1000.0]]), r2)
    spread = np.full(len(c), nan)
    for i in range(n - 1, len(c)):
        spread[i] = np.std(innovations[i - n + 1:i + 1])
    smooth = np.r_[np.full(n - 1, nan), wma(est[n - 1:], n)]
    return est, smooth + spread, smooth - spread


# Zeiierman's SuperTrend Cluster (tradingview.com/script/r8j7m88J), bundled as
# src/pine/bundled/supertrend-cluster.pine, as a plain loop of its defaults: five SuperTrends on smoothed hlc3 vote by
# weight, and the line is the weighted mean of the members on the side last confirmed. Kept as published: a member
# counts as bullish from the first bar, so the line is na until every bullish member's smoothing has warmed up.
def zeiierman_cluster(h, l, c, thr=0.6, base=2, cloud=8):
    src = (h + l + c) / 3
    tr = tr_pine(h, l, c)
    members = [
        (ema(src, 3), 7, 1.5, 1.0),
        (ema(src, 5), 10, 2.0, 1.0),
        (sma(src, 8), 14, 2.5, 1.2),
        (wma(src, 13), 21, 3.0, 1.4),
        (wma(2 * wma(src, 10) - wma(src, 21), 4), 34, 4.0, 1.6),
    ]
    n = len(c)
    lines, dirs = [], []
    for s, atr_n, factor, _ in members:
        atr = rma(tr, atr_n)
        ub, lb, d, st = np.full(n, nan), np.full(n, nan), np.ones(n), np.full(n, nan)
        for i in range(n):
            ub0, lb0 = s[i] + factor * atr[i], s[i] - factor * atr[i]
            if i == 0 or math.isnan(ub[i - 1]):
                ub[i] = ub0
            else:
                ub[i] = ub0 if ub0 < ub[i - 1] or s[i - 1] > ub[i - 1] else ub[i - 1]
            if i == 0 or math.isnan(lb[i - 1]):
                lb[i] = lb0
            else:
                lb[i] = lb0 if lb0 > lb[i - 1] or s[i - 1] < lb[i - 1] else lb[i - 1]
            if i > 0:
                d[i] = 1 if d[i - 1] == -1 and s[i] > ub[i - 1] else -1 if d[i - 1] == 1 and s[i] < lb[i - 1] else d[i - 1]
            st[i] = lb[i] if d[i] == 1 else ub[i]
        lines.append(st)
        dirs.append(d)
    weights = np.array([m[3] for m in members])
    up, down, active = np.full(n, nan), np.full(n, nan), np.full(n, nan)
    last = 0
    for i in range(n):
        side = np.array([d[i] for d in dirs])
        st = np.array([x[i] for x in lines])
        bull, bear = weights[side > 0].sum(), weights[side < 0].sum()
        ok_bull = bull / weights.sum() >= thr and side[base] > 0
        ok_bear = bear / weights.sum() >= thr and side[base] < 0
        if ok_bull and not ok_bear:
            last = 1
        elif ok_bear and not ok_bull:
            last = -1
        if last > 0 and bull > 0:
            up[i] = active[i] = np.dot(st[side > 0], weights[side > 0]) / bull
        elif last < 0 and bear > 0:
            down[i] = active[i] = np.dot(st[side < 0], weights[side < 0]) / bear
    return up, down, active, sma(src, cloud)


# KivancOzbilgic's Trend Magic (tradingview.com/script/kRIjThLZ), bundled as src/pine/bundled/trend-magic.pine, as
# a plain loop with Pine's na rules: true range is na on the first bar, a comparison with na is false, and nz() reads a
# missing previous value as 0, so the line sits at 0 until CCI has 20 bars.
def trend_magic(h, l, c, period=20, coeff=1, atr_n=5):
    tr = np.r_[nan, np.maximum(h[1:] - l[1:], np.maximum(abs(h[1:] - c[:-1]), abs(l[1:] - c[:-1])))]
    atr = rolling(tr, atr_n, np.mean)
    mean = rolling(c, period, np.mean)
    dev = rolling(c, period, lambda w: np.mean(np.abs(w - w.mean())))
    cci = (c - mean) / (0.015 * dev)
    out, prev = np.full(len(c), nan), nan
    for i in range(len(c)):
        last = 0.0 if math.isnan(prev) else prev
        if cci[i] >= 0:
            up = l[i] - atr[i] * coeff
            prev = last if up < last else up
        else:
            down = h[i] + atr[i] * coeff
            prev = last if down > last else down
        out[i] = prev
    return out


# KivancOzbilgic's MavilimW (tradingview.com/script/IAssyObN): six weighted moving averages in a row, each length the
# sum of the two before it.
def mavilimw(c, first=3, second=5):
    lengths = [first, second]
    while len(lengths) < 6:
        lengths.append(lengths[-1] + lengths[-2])
    out = c
    for n in lengths:
        out = wma(out, n)
    return out


# LazyBear's Impulse MACD (tradingview.com/script/qt6xLfLi), bundled as src/pine/bundled/impulse-macd.pine: a
# zero-lag EMA of hlc3 against Wilder averages of the high and low, zero while inside them (or while they warm up).
def impulse_macd(h, l, c, n=34, signal=9):
    hi, lo = rma(h, n), rma(l, n)
    e1 = ema((h + l + c) / 3, n)
    mi = 2 * e1 - ema(e1, n)
    md = np.where(mi > hi, mi - hi, np.where(mi < lo, mi - lo, 0.0))
    sb = sma(md, signal)
    return np.zeros(len(c)), md, md - sb, sb


# LazyBear's Coral Trend (tradingview.com/script/qyUwc2Al): six exponential passes, each seeded at 0, blended with
# Constant D.
def coral_trend(c, sm=21, cd=0.4):
    di = (sm - 1) / 2 + 1
    c1 = 2 / (di + 1)
    c2 = 1 - c1
    c3 = 3 * (cd * cd + cd ** 3)
    c4 = -3 * (2 * cd * cd + cd + cd ** 3)
    c5 = 3 * cd + 1 + cd ** 3 + 3 * cd * cd
    stages = [0.0] * 6
    out = np.empty(len(c))
    for t in range(len(c)):
        x = c[t]
        for k in range(6):
            stages[k] = c1 * x + c2 * stages[k]
            x = stages[k]
        out[t] = -cd ** 3 * stages[5] + c3 * stages[4] + c4 * stages[3] + c5 * stages[2]
    return out


# Kaufman's efficiency-ratio smoothing as TradingView's `ta` library computes it: the first value is the price itself.
def kama_tv(x, n, fast, slow):
    fast_a, slow_a = 2 / (fast + 1), 2 / (slow + 1)
    out = np.full(len(x), nan)
    prev = nan
    for i in range(n, len(x)):
        noise = np.sum(np.abs(np.diff(x[i - n:i + 1])))
        er = 0 if noise == 0 else abs(x[i] - x[i - n]) / noise
        alpha = (er * (fast_a - slow_a) + slow_a) ** 2
        base = x[i] if not np.isfinite(prev) else prev
        prev = out[i] = alpha * x[i] + (1 - alpha) * base
    return out


def fisher(h, l, n):
    hl2 = (h + l) / 2
    hh, ll = talib.MAX(hl2, n), talib.MIN(hl2, n)
    f_out, t_out = np.full(len(h), nan), np.full(len(h), nan)
    value, fish = 0.0, nan
    for i in range(len(h)):
        if not np.isfinite(hh[i]):
            continue
        pos = 0.0 if hh[i] == ll[i] else (hl2[i] - ll[i]) / (hh[i] - ll[i]) - 0.5
        v = 0.66 * pos + 0.67 * value
        v = 0.999 if v > 0.99 else -0.999 if v < -0.99 else v
        f = 0.5 * math.log((1 + v) / (1 - v)) + 0.5 * (0 if not np.isfinite(fish) else fish)
        f_out[i], t_out[i] = f, fish
        value, fish = v, f
    return f_out, t_out


def alma(x, n, offset, sigma):
    m = offset * (n - 1)
    s = n / sigma
    w = np.exp(-((np.arange(n) - m) ** 2) / (2 * s * s))
    return rolling(x, n, lambda win: np.dot(win, w) / w.sum())


def mcginley(x, n):
    seed = ema(x, n)
    out = np.full(len(x), nan)
    prev = nan
    for i in range(len(x)):
        v = seed[i] if not np.isfinite(prev) else prev + (x[i] - prev) / (n * (x[i] / prev) ** 4)
        out[i] = v
        prev = v
    return out


# With the volume-weighted standard deviation around it, which TradingView's VWAP bands are multiples of.
def vwap_session(t, h, l, c, v):
    out, dev = np.empty(len(c)), np.zeros(len(c))
    session, pv, pv2, vol = None, 0.0, 0.0, 0.0
    for i in range(len(c)):
        s = math.floor(t[i] / DAY)
        if s != session:
            session, pv, pv2, vol = s, 0.0, 0.0, 0.0
        tp = (h[i] + l[i] + c[i]) / 3
        pv += tp * v[i]
        pv2 += tp * tp * v[i]
        vol += v[i]
        out[i] = pv / vol if vol > 0 else tp
        if vol > 0:
            dev[i] = math.sqrt(max(pv2 / vol - out[i] ** 2, 0))
    return out, dev


# Bought minus sold by takers each bar (volume - 2 * the bought part is what was sold), summed through each UTC day;
# with each bar's open, the sum before it. A bar without the split shows nothing and leaves the sum as it was.
def cvd_session(t, v, bv):
    close, open_ = np.full(len(v), nan), np.full(len(v), nan)
    session, total = None, 0.0
    for i in range(len(v)):
        s = math.floor(t[i] / DAY)
        if s != session:
            session, total = s, 0.0
        if math.isfinite(bv[i]):
            open_[i] = total
            total += 2 * bv[i] - v[i]
            close[i] = total
    return close, open_


# TradingView's Traditional pivot points (tradingview.com/support/solutions/43000521824) from each previous complete
# period, in the order P, R1, S1 … R5, S5.
def traditional_pivots(t, h, l, c, key):
    out = [np.full(len(c), nan) for _ in range(11)]
    cur_key = key(t[0])
    partial = True
    cur = [-math.inf, math.inf, nan]
    prev = None
    for i in range(len(c)):
        k = key(t[i])
        if k != cur_key:
            prev = None if partial else cur
            partial = False
            cur_key, cur = k, [-math.inf, math.inf, nan]
        cur = [max(cur[0], h[i]), min(cur[1], l[i]), c[i]]
        if prev is None:
            continue
        ph, pl, pc = prev
        p = (ph + pl + pc) / 3
        levels = [p, 2 * p - pl, 2 * p - ph, p + ph - pl, p - ph + pl]
        for n in range(2, 5):
            levels += [n * p + (ph - n * pl), n * p - (n * ph - pl)]
        for k2, v in enumerate(levels):
            out[k2][i] = v
    return out


def pivots(x, left, right, beats):
    found = []
    for i in range(left, len(x) - right):
        if all(beats(x[i], x[j]) for j in range(i - left, i + right + 1) if j != i):
            found.append(i)
    return found


def williams_fractals(x, n, beats, ties):
    # TradingView's Williams Fractals: beats the n bars after it and n bars before those, past up to four ties.
    found = []
    for i in range(n, len(x) - n):
        if not all(beats(x[i], x[i + k]) for k in range(1, n + 1)):
            continue
        for equal in range(5):
            if i - n - equal < 0:
                break
            before = [x[i - k] for k in range(1, n + equal + 1)]
            if all(ties(x[i], b) for b in before[:equal]) and all(beats(x[i], b) for b in before[equal:]):
                found.append(i)
                break
    return found


def candle_patterns(o, h, l, c):
    # TA-Lib's CDL functions with their default settings; tickr labels each bar's bullish matches below it and the
    # rest above, in this order. Dojis are off by default.
    found = [
        ('Engulfing', talib.CDLENGULFING(o, h, l, c), None),
        ('Harami', talib.CDLHARAMI(o, h, l, c), None),
        ('Hammer', talib.CDLHAMMER(o, h, l, c), 1),
        ('Hanging man', talib.CDLHANGINGMAN(o, h, l, c), -1),
        ('Inverted hammer', talib.CDLINVERTEDHAMMER(o, h, l, c), 1),
        ('Shooting star', talib.CDLSHOOTINGSTAR(o, h, l, c), -1),
        ('Morning star', talib.CDLMORNINGSTAR(o, h, l, c, penetration=0.3), 1),
        ('Evening star', talib.CDLEVENINGSTAR(o, h, l, c, penetration=0.3), -1),
        ('Piercing', talib.CDLPIERCING(o, h, l, c), 1),
        ('Dark cloud', talib.CDLDARKCLOUDCOVER(o, h, l, c, penetration=0.5), -1),
    ]
    out = []
    for i in range(len(c)):
        below, above = [], []
        for name, values, side in found:
            if values[i] == 0:
                continue
            (below if (side if side is not None else np.sign(values[i])) == 1 else above).append(name)
        if below:
            out.append([i, 'below', ' · '.join(below)])
        if above:
            out.append([i, 'above', ' · '.join(above)])
    return out


# TradingView's ZigZag library (tradingview.com/script/bzIRuGXC-ZigZag), as a plain loop: a bar is a swing high (low)
# when it's the highest high (lowest low) of depth // 2 bars each side; an opposite swing joins once it's at least the
# bar's threshold (%) past the last point, a further one the same way moves the last point.
def tv_zigzag(h, l, depth, thresholds):
    n = max(2, depth // 2)
    pts = []

    def join(pt, thr):
        if not pts:
            pts.append(pt)
        elif pts[-1][2] == pt[2]:
            if (pt[1] > pts[-1][1]) if pt[2] else (pt[1] < pts[-1][1]):
                pts[-1] = pt
        else:
            d = 100 * (pt[1] - pts[-1][1]) / abs(pts[-1][1])
            if (d >= thr) if pt[2] else (d <= -thr):
                pts.append(pt)

    for i in range(2 * n, len(h)):
        for src, is_high in ((h, True), (l, False)):
            p = src[i - n]
            newer, older = src[i - n + 1:i + 1], src[i - 2 * n:i - n]
            if is_high:
                ok = all(x <= p for x in newer) and all(x < p for x in older)
            else:
                ok = all(x >= p for x in newer) and all(x > p for x in older)
            if ok:
                join((i - n, p, is_high), thresholds[i])
    tip = None
    if pts:
        last = pts[-1]
        after = range(last[0] + 1, len(h))
        if len(after):
            src = l if last[2] else h
            j = min(after, key=lambda k: src[k]) if last[2] else max(after, key=lambda k: src[k])
            if abs(100 * (src[j] - last[1]) / abs(last[1])) >= thresholds[-1]:
                tip = (j, src[j], not last[2])
    return pts, tip


def zigzag_lines(h, l):
    pts, tip = tv_zigzag(h, l, 10, np.full(len(h), 5.0))
    pts = pts[-300:] + ([tip] if tip else [])
    return [[a[0], a[1], b[0], b[1]] for a, b in zip(pts, pts[1:])]


def chart_patterns(h, l, c):
    n = len(c)
    swings, runs = [], []
    for i in range(10, n):
        for src, high in ((h, 1), (-l, 0)):
            p = src[i - 5]
            if not (src[i - 4:i + 1].max() <= p and src[i - 10:i - 5].max() < p):
                continue
            pt = (i - 5, p if high else -p, high)
            if swings and swings[-1][2] == high:
                if (pt[1] - swings[-1][1]) * (1 if high else -1) <= 0:
                    continue
                swings[-1] = pt
            elif swings and (pt[1] - swings[-1][1]) * (1 if high else -1) < 0:
                continue
            else:
                swings.append(pt)
            runs.append(list(swings[-6:]))

    def shape(kind, x, y):
        # Returns upper and lower lines as (slope, height at bar 0), the expected move, and what ends the pattern.
        def line(a, b):
            m = (y[b] - y[a]) / (x[b] - x[a])
            return m, y[a] - m * x[a]

        def at(ln, i):
            return ln[0] * i + ln[1]

        if kind in ('double', 'triple', 'headShoulders'):
            tops, dips = y[1::2], y[2::2]
            neck = line(2, 4) if kind == 'headShoulders' else (0, min(dips))
            if y[0] > at(neck, x[0]):
                return None
            tall = [t - at(neck, i) for t, i in zip(tops, x[1::2])]
            if kind == 'headShoulders':
                size = tall[1]
                if min(tall) <= 0 or max(tall[0], tall[2]) > 0.9 * size or max(tops[0], tops[2]) >= tops[1]:
                    return None
                gap = abs(tall[0] - tall[2])
                if gap > 0.25 * size:
                    return None
            else:
                size, gap = max(tall), max(tall) - min(tall)
                if gap > 0.1 * size or max(dips) - min(dips) > 0.1 * size:
                    return None
            return dict(up=None, low=neck, move=size, ways=(-1,), stop={-1: y[-1]}, never=y[-1], score=-gap / size)
        if kind == 'rectangle':
            top, bottom = max(y[0], y[2]), min(y[1], y[3])
            if max(top - min(y[0], y[2]), max(y[1], y[3]) - bottom) > 0.1 * (top - bottom):
                return None
            return dict(up=(0, top), low=(0, bottom), move=top - bottom, ways=(1, -1), stop={1: y[3], -1: y[2]}, score=x[3] - x[0])
        if kind in ('triangle', 'wedge+', 'wedge-'):
            hi, lo = {'triangle': ((0, 4), (1, 3)), 'wedge+': ((0, 2), (1, 3)), 'wedge-': ((1, 3), (0, 2))}[kind]
            up, low = line(*hi), line(*lo)
            wide = [at(up, i) - at(low, i) for i in (x[0], x[-1])]
            if not 0 < wide[1] <= 0.7 * wide[0]:
                return None
            climb = [ln[0] * (x[-1] - x[0]) / wide[0] for ln in (up, low)]
            if kind == 'triangle':
                if climb[0] > 0.1 or climb[1] < -0.1 or abs(y[2] - at(up, x[2])) > 0.1 * (at(up, x[2]) - at(low, x[2])):
                    return None
                return dict(up=up, low=low, move=wide[0], ways=(1, -1), stop={1: y[3], -1: y[4]}, score=x[-1] - x[0])
            if min(climb) <= 0.1:
                return None
            return dict(up=up, low=low, move=wide[0], ways=(-1,), stop={-1: y[hi[1]]}, score=x[-1] - x[0])
        pole, up = y[1] - y[0], line(1, 3)
        if y[3] >= y[1]:
            return None
        if kind == 'pennant':
            if y[4] <= y[2] or y[1] - y[2] > 0.5 * pole:
                return None
            return dict(up=up, low=line(2, 4), move=pole, ways=(1,), stop={1: y[4]}, score=x[4] - x[0])
        under = [at(up, x[k]) - y[k] for k in (2, 4)]
        if max(under) - min(under) > 0.2 * max(under) or min(y[2], y[4]) < y[1] - 0.5 * pole:
            return None
        return dict(up=up, low=(up[0], up[1] - max(under)), move=pole, ways=(1,), stop={1: min(y[2], y[4])}, floor=y[1] - 0.5 * pole,
                    score=-(max(under) - min(under)) / max(under))

    found = []
    for run in runs:
        for flip, (hi, lo, cl) in ((1, (h, l, c)), (-1, (-l, -h, -c))):
            for kind, size in (('headShoulders', 6), ('double', 4), ('triple', 6), ('triangle', 5), ('wedge', 4), ('flag', 5), ('pennant', 5), ('rectangle', 4)):
                if len(run) < size:
                    continue
                pts = run[-size:]
                starts_high = bool(pts[0][2]) == (flip == 1)
                if kind != 'wedge' and starts_high != (kind in ('triangle', 'rectangle')):
                    continue
                x, y = [p[0] for p in pts], [float(p[1] * flip) for p in pts]
                s = shape(kind + ('+' if starts_high else '-') if kind == 'wedge' else kind, x, y)
                if s is None or x[0] < n - 1 - 600:
                    continue
                bars = np.arange(n)
                top = np.full(n, np.inf) if s['up'] is None else s['up'][0] * bars + s['up'][1]
                bottom = s['low'][0] * bars + s['low'][1]
                first = x[0] if kind in ('triangle', 'wedge', 'rectangle') else x[1]
                span = slice(first, x[-1] + 1)
                if (cl[span] > top[span] + 1e-9 * abs(y[0])).any() or (cl[span] < bottom[span] - 1e-9 * abs(y[0])).any():
                    continue
                later = range(x[-1] + 1, n)
                out = next((i for i in later if cl[i] > top[i] or cl[i] < bottom[i]), None)
                before = range(x[-1] + 1, n if out is None else out + 1)
                if 'never' in s and (out is None or any(hi[i] > s['never'] for i in before)):
                    continue
                status, side, end, target = 'Awaiting', 0, None, None
                sunk = next((i for i in before if 'floor' in s and i != out and lo[i] < s['floor']), None)
                if sunk is not None:
                    status, end, out = 'Failed', sunk, None
                elif out is not None:
                    side = 1 if cl[out] > top[out] else -1
                    if side not in s['ways']:
                        status, end, out = 'Failed', out, None
                    else:
                        target = (top[out] + s['move']) if side == 1 else (bottom[out] - s['move'])
                        hit = next((i for i in range(out, n) if (hi[i] >= target if side == 1 else lo[i] <= target)), n)
                        lost = next((i for i in range(out + 1, n) if (lo[i] < s['stop'][side] if side == 1 else hi[i] > s['stop'][side])), n)
                        if min(hit, lost) < n:
                            end = min(hit, lost)
                            status = 'Indefinable' if hit == lost else 'Reached' if hit < lost else 'Failed'
                found.append(dict(s, kind=kind, flip=flip, x=x, y=y, status=status, out=out, end=end, target=target, top=top, bottom=bottom))

    order = {'Awaiting': 0, 'Reached': 1, 'Failed': 1, 'Indefinable': 2}
    kept = []
    for p in sorted(found, key=lambda p: (order[p['status']], -p['score'], -p['x'][-1])):
        if not any(k['kind'] == p['kind'] and k['x'][0] < p['x'][-1] and p['x'][0] < k['x'][-1] for k in kept):
            kept.append(p)
    lines = []
    for p in sorted(kept, key=lambda p: (p['x'][0], p['x'][-1])):
        f, x, y, out, end = p['flip'], p['x'], p['y'], p['out'], p['end']
        lines += [[x[k], f * y[k], x[k + 1], f * y[k + 1]] for k in range(len(x) - 1)]
        to = out if out is not None else end if p['status'] == 'Failed' else x[-1]
        if p['up'] is None:
            m, b = p['low']
            rise = (y[1] - y[0]) / (x[1] - x[0])
            meet = (y[0] - rise * x[0] - b) / (m - rise)
            lines += [[meet, f * (m * meet + b), to, f * p['bottom'][to]], [x[-1], f * y[-1], out, f * p['bottom'][out]]]
        else:
            start = x[1] if p['kind'] in ('flag', 'pennant') else x[0]
            lines += [[start, f * e[start], to, f * e[to]] for e in (p['top'], p['bottom'])]
        if p['status'] in ('Failed', 'Indefinable'):
            continue
        if out is not None:
            lines.append([out, f * p['target'], max(out + 1, n - 1 if end is None else end), f * p['target']])
        elif end is None:
            lines += [[x[-1], f * v, max(x[-1] + 1, n - 1), f * v] for v in
                      [p['top'][-1] + p['move']] * (1 in p['ways']) + [p['bottom'][-1] - p['move']] * (-1 in p['ways'])]
    return lines


AUTOFIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236]


def autofib_lines(h, l, c, atr):
    pts, _ = tv_zigzag(h, l, 10, atr / c * 100 * 3)
    (a, pa, _), (b, pb, _) = pts[-2], pts[-1]
    return [[a, pa, b, pb]] + [[a, pb + (pa - pb) * level, b, pb + (pa - pb) * level] for level in AUTOFIB_LEVELS]


def volume_profile(o, h, l, c, v, rows, value_area):
    lo, hi = l.min(), h.max()
    step = (hi - lo) / rows
    edges = lo + step * np.arange(rows + 1)
    up, down = np.zeros(rows), np.zeros(rows)
    for i in range(len(c)):
        target = up if c[i] >= o[i] else down
        span = h[i] - l[i]
        if span == 0:
            target[min(rows - 1, int((l[i] - lo) // step))] += v[i]
            continue
        overlap = np.clip(np.minimum(h[i], edges[1:]) - np.maximum(l[i], edges[:-1]), 0, None)
        target += v[i] * overlap / span
    total = up + down
    poc = int(np.argmax(total))
    a = b = poc
    covered = total[poc]
    while covered < total.sum() * value_area / 100 and (a > 0 or b < rows - 1):
        below = total[a - 1] if a > 0 else -1
        above = total[b + 1] if b < rows - 1 else -1
        if above >= below:
            b += 1
            covered += total[b]
        else:
            a -= 1
            covered += total[a]
    return {'rows': rows, 'valueArea': value_area, 'low': lo, 'step': step, 'up': up.tolist(), 'down': down.tolist(), 'poc': poc, 'valueLow': a, 'valueHigh': b}


# tickr's own indicators written in Pine (src/pine/bundled, author tickr), each from its published formula as a direct loop.
def tickr_scripts(t, o, h, l, c, v, day_ms):
    n = len(c)
    hl2, hlc3 = (h + l) / 2, (h + l + c) / 3
    change = np.concatenate([[nan], np.diff(c)])
    prev = lag(c, 1)
    roc = lambda k, x=c: 100 * (x - lag(x, k)) / lag(x, k)
    hh = lambda x, k: rolling(x, k, np.max)
    ll = lambda x, k: rolling(x, k, np.min)
    total = lambda x, k: rolling(x, k, np.sum)
    atr = lambda k: rma(tr_pine(h, l, c), k)
    swma = lambda x: rolling(x, 4, lambda w: (w[0] + 2 * w[1] + 2 * w[2] + w[3]) / 6)

    def rsi(x, k):
        d = np.concatenate([[nan], np.diff(x)])
        up, down = rma(np.where(np.isnan(d), nan, np.maximum(d, 0)), k), rma(np.where(np.isnan(d), nan, np.maximum(-d, 0)), k)
        return np.where(down == 0, 100, np.where(up == 0, 0, 100 - 100 / (1 + up / np.where(down == 0, 1, down))))

    def cci(x, k):
        return rolling(x, k, lambda w: 0 if np.abs(w - w.mean()).mean() == 0 else (w[-1] - w.mean()) / (0.015 * np.abs(w - w.mean()).mean()))

    def damped(x, k):
        out, y = np.full(n, nan), nan
        for i in range(n):
            y = x[i] if math.isnan(y) else y + (x[i] - y) * 2 / k
            out[i] = y
        return out

    def tsi(short, long):
        twice = lambda x: ema(ema(x, long), short)
        return twice(change) / twice(np.abs(change))

    def running(start, step):
        out, y = np.empty(n), start
        for i in range(n):
            y = step(y, i)
            out[i] = y
        return out

    out = {}
    ppo = 100 * (ema(c, 12) - ema(c, 26)) / ema(c, 26)
    out['ppo'] = [ppo - ema(ppo, 9), ppo, ema(ppo, 9)]
    pmo = damped(10 * damped(roc(1), 35), 20)
    out['pmo'] = [pmo, ema(pmo, 10)]
    middle = (hh(h, 10) + ll(l, 10)) / 2
    smi = 100 * ema(ema(c - middle, 3), 3) / (ema(ema(hh(h, 10) - ll(l, 10), 3), 3) / 2)
    out['smi'] = [None, None, smi, ema(smi, 3)]
    erg = tsi(5, 20)
    out['smi-ergodic'] = [erg - ema(erg, 5), erg, ema(erg, 5)]
    out['tsi'] = [100 * tsi(13, 25), ema(100 * tsi(13, 25), 13)]
    rvgi = total(swma(c - o), 10) / total(swma(h - l), 10)
    out['rvgi'] = [rvgi, swma(rvgi)]
    dev = rolling(c, 10, np.std)
    up = ema(np.array([0 if change[i] <= 0 else dev[i] for i in range(n)]), 14)
    down = ema(np.array([0 if change[i] > 0 else dev[i] for i in range(n)]), 14)
    out['relative-volatility'] = [None, None, 100 * up / (up + down)]
    out['dpo'] = [c - lag(sma(c, 21), 11)]
    streak = np.zeros(n)
    for i in range(1, n):
        streak[i] = 0 if c[i] == c[i - 1] else max(streak[i - 1], 0) + 1 if c[i] > c[i - 1] else min(streak[i - 1], 0) - 1
    r1, rank = roc(1), np.full(n, nan)
    for i in range(101, n):
        rank[i] = 100 * np.sum(r1[i - 100:i] <= r1[i]) / 100
    out['connors-rsi'] = [None, None, (rsi(c, 3) + rsi(streak, 2) + rank) / 3]
    out['bull-bear-power'] = [(h - ema(c, 13)) + (l - ema(c, 13))]
    out['balance-of-power'] = [np.array([0 if h[i] == l[i] else (c[i] - o[i]) / (h[i] - l[i]) for i in range(n)])]

    def spearman(k):
        time = np.arange(k, dtype=float)
        def f(w):
            ranks = np.array([np.sum(w < x) + (np.sum(w == x) - 1) / 2 for x in w])
            return 100 * (1 - 6 * np.sum((ranks - time) ** 2) / (k * (k * k - 1)))
        return rolling(c, k, f)
    out['rank-correlation'] = [None, None, spearman(10), spearman(30), spearman(50)]
    out['trend-strength'] = [rolling(c, 14, lambda w: np.corrcoef(w, np.arange(14))[0, 1])]
    out['woodies-cci'] = [cci(hlc3, 14), cci(hlc3, 6), cci(hlc3, 14)]
    special = sum(weight * sma(roc(back), smooth) for back, smooth, weight in [
        (10, 10, 1), (15, 10, 2), (20, 10, 3), (30, 15, 4), (40, 50, 1), (65, 65, 2), (75, 75, 3), (100, 100, 4),
        (195, 130, 1), (265, 130, 2), (390, 130, 3), (530, 195, 4)])
    out['special-k'] = [special, sma(special, 100)]
    since = lambda x, best: rolling(x, 15, lambda w: 14 - (len(w) - 1 - np.argmax((w == best(w))[::-1])))
    out['aroon-oscillator'] = [100 * (since(l, np.min) - since(h, np.max)) / 14]
    bands = lambda k: (sma(c, k), sma(c, k) + 2 * rolling(c, k, np.std), sma(c, k) - 2 * rolling(c, k, np.std))
    (sb, su, sl), (_, lu, lo) = bands(20), bands(50)
    out['bbtrend'] = [100 * (np.abs(sl - lo) - np.abs(su - lu)) / sb]
    out['rsi-divergence'] = [None, None, rsi(c, 14)]
    flow = np.cumsum(np.array([0 if h[i] == l[i] else ((c[i] - l[i]) - (h[i] - c[i])) / (h[i] - l[i]) * v[i] for i in range(n)]))
    out['chaikin-oscillator'] = [ema(flow, 3) - ema(flow, 10)]
    out['ease-of-movement'] = [sma(np.array([nan if i == 0 and v[i] else 0 if v[i] == 0 else 10000 * (hl2[i] - hl2[i - 1]) * (h[i] - l[i]) / v[i] for i in range(n)]), 14)]
    out['force-index'] = [ema(change * v, 13)]
    pvt = running(0, lambda y, i: y if i == 0 else y + (c[i] - c[i - 1]) / c[i - 1] * v[i])
    out['price-volume-trend'] = [pvt, ema(pvt, 21)]
    for name, picks in [('negative-volume', lambda i: v[i] < v[i - 1]), ('positive-volume', lambda i: v[i] > v[i - 1])]:
        index = running(1000, lambda y, i, picks=picks: y * c[i] / c[i - 1] if i and picks(i) else y)
        out[name] = [index, ema(index, 255)]
    out['net-volume'] = [np.array([0 if i == 0 else np.sign(c[i] - c[i - 1]) * v[i] for i in range(n)])]
    days = t // day_ms
    if day_ms > t[1] - t[0]:
        rvol, sums = np.full(n, nan), {}
        for i in range(n):
            own = sums.setdefault(days[i], [])
            own.append((own[-1] if own else 0) + v[i])
            past = [sums[d] for d in sorted(sums)[:-1][-10:]]
            if past:
                rvol[i] = own[-1] / np.mean([p[min(len(own) - 1, len(p) - 1)] for p in past])
    else:
        rvol = v / lag(sma(v, 10), 1)
    out['relative-volume'] = [rvol]
    ohlc4, twap = (o + h + l + c) / 4, np.empty(n)
    for i in range(n):
        same = days[:i + 1] == days[i]
        twap[i] = np.mean(ohlc4[:i + 1][same])
    out['twap'] = [twap]
    out['choppiness'] = [None, None, 100 * np.log10(total(tr_pine(h, l, c), 14) / (hh(h, 14) - ll(l, 14))) / math.log10(14)]
    one = ema(h - l, 9)
    out['mass-index'] = [total(one / ema(one, 9), 10)]
    fall = 100 * (c - hh(c, 14)) / hh(c, 14)
    out['ulcer-index'] = [np.sqrt(sma(fall ** 2, 14))]

    a, tr, stop = atr(20), tr_pine(h, l, c), np.empty(n)
    rising, top, bottom, s = True, c[0], c[0], nan
    for i in range(n):
        reach = tr[i] if math.isnan(a[i]) else 2 * a[i]
        top, bottom = max(top, c[i]), min(bottom, c[i])
        s = c[i] if math.isnan(s) else max(s, top - reach) if rising else min(s, bottom + reach)
        now = c[i] >= s
        if now != rising:
            top = bottom = c[i]
            s = c[i] - reach if now else c[i] + reach
        rising, stop[i] = now, s
    out['volatility-stop'] = [stop]
    out['chande-kroll'] = [ll(ll(l, 10) + atr(10), 9), hh(hh(h, 10) - atr(10), 9)]
    out['envelope'] = [sma(c, 20), sma(c, 20) * 1.1, sma(c, 20) * 0.9]
    med = rolling(hl2, 3, np.median)
    out['median'] = [med, ema(med, 3), med + 2 * atr(14), med - 2 * atr(14)]

    e = lambda k: ema(c, k)
    mids = lambda k: (hh(h, k) + ll(l, k)) / 2
    conv, base = mids(9), mids(26)
    span_a, span_b = (conv + base) / 2, mids(52)
    hull = wma(2 * wma(c, 4) - wma(c, 9), 3)
    averages = [sma(c, k) for k in (10, 20, 30, 50, 100, 200)] + [e(k) for k in (10, 20, 30, 50, 100, 200)] + [hull, sma(c * v, 20) / sma(v, 20)]
    osc_rsi, stoch = rsi(c, 14), lambda x, top, low, k: 100 * (x - ll(low, k)) / (hh(top, k) - ll(low, k))
    k1 = np.round(sma(stoch(c, h, l, 14), 3), 6)
    d1 = np.round(sma(k1, 3), 6)
    k2 = np.round(sma(stoch(osc_rsi, osc_rsi, osc_rsi, 14), 3), 6)
    d2 = np.round(sma(k2, 3), 6)
    cci20, ao, mom = cci(c, 20), sma(hl2, 5) - sma(hl2, 34), c - lag(c, 10)
    macd = e(12) - e(26)
    signal, wpr = ema(macd, 9), stoch(c, h, l, 14) - 100
    plus_m = np.array([0] + [h[i] - h[i - 1] if h[i] - h[i - 1] > max(l[i - 1] - l[i], 0) else 0 for i in range(1, n)], dtype=float)
    minus_m = np.array([0] + [l[i - 1] - l[i] if l[i - 1] - l[i] > max(h[i] - h[i - 1], 0) else 0 for i in range(1, n)], dtype=float)
    plus_m[0] = minus_m[0] = nan
    true = tr_pine(h, l, c)
    true[0] = nan
    plus, minus = 100 * rma(plus_m, 14) / rma(true, 14), 100 * rma(minus_m, 14) / rma(true, 14)
    adx = 100 * rma(np.abs(plus - minus) / np.where(plus + minus == 0, 1, plus + minus), 14)
    lows = np.array([l[0]] + [min(l[i], c[i - 1]) for i in range(1, n)])
    full = tr_pine(h, l, c)
    share = lambda k: total(c - lows, k) / total(full, k)
    uo = 100 * (4 * share(7) + 2 * share(14) + share(28)) / 7
    bull, bear, rising = h - e(13), l - e(13), c > e(50)
    ratings = np.full(n, nan)
    for i in range(n):
        sides = [np.sign(c[i] - x[i]) for x in averages if not math.isnan(x[i])]
        if not math.isnan(span_b[i]):
            order = [span_b[i], span_a[i], base[i], conv[i], c[i]]
            sides.append(1 if all(a < b for a, b in zip(order, order[1:])) else -1 if all(a > b for a, b in zip(order, order[1:])) else 0)
        votes = []
        def vote(known, buy, sell):
            if not math.isnan(known):
                votes.append(1 if buy else -1 if sell else 0)
        turned = lambda x: x[i] > x[i - 1]
        fell = lambda x: x[i] < x[i - 1]
        vote(osc_rsi[i], osc_rsi[i] < 30 and turned(osc_rsi), osc_rsi[i] > 70 and fell(osc_rsi))
        vote(d1[i], k1[i] < 20 and d1[i] < 20 and k1[i] > d1[i], k1[i] > 80 and d1[i] > 80 and k1[i] < d1[i])
        vote(cci20[i], cci20[i] < -100 and turned(cci20), cci20[i] > 100 and fell(cci20))
        vote(adx[i], adx[i] > 20 and turned(adx) and plus[i] > minus[i], adx[i] > 20 and turned(adx) and plus[i] < minus[i])
        vote(ao[i], ao[i] > 0 >= ao[i - 1] or (ao[i] > 0 and turned(ao) and ao[i - 2] > ao[i - 1]), ao[i] < 0 <= ao[i - 1] or (ao[i] < 0 and fell(ao) and ao[i - 2] < ao[i - 1]))
        vote(mom[i], turned(mom), fell(mom))
        vote(signal[i], macd[i] > signal[i], macd[i] < signal[i])
        vote(d2[i], not rising[i] and k2[i] < 20 and d2[i] < 20 and k2[i] > d2[i], rising[i] and k2[i] > 80 and d2[i] > 80 and k2[i] < d2[i])
        vote(wpr[i], wpr[i] < -80 and turned(wpr), wpr[i] > -20 and fell(wpr))
        vote(bear[i], rising[i] and bear[i] < 0 and turned(bear), not rising[i] and bull[i] > 0 and fell(bull))
        vote(uo[i], uo[i] > 70, uo[i] < 30)
        if sides and votes:
            ratings[i] = (np.mean(sides) + np.mean(votes)) / 2
    out['technical-ratings'] = [ratings]
    return {f'script:{k}': ('Python loop of the published formula', s) for k, s in out.items()}


def references(name, interval_ms, t, o, h, l, c, v, bv):
    hl2, hlc3 = (h + l) / 2, (h + l + c) / 3
    up, mid, lo = talib.BBANDS(c, 20, 2, 2)
    bbw = 100 * (up - lo) / mid
    macd, signal, hist = talib.MACD(c, 12, 26, 9)
    slowk, slowd = talib.STOCH(h, l, c, 14, 1, 0, 3, 0)
    fastk, fastd = talib.STOCHRSI(c, 14, 14, 3, 0)
    aroon_down, aroon_up = talib.AROON(h, l, 14)
    st_line, st_dir = supertrend(h, l, c, 10, 3)
    vw, vw_dev = vwap_session(t, h, l, c, v)
    stk_up, stk_dn, stk_trend = trailing_supertrend(h, l, c, 10, 3)
    stk_prev = np.concatenate([[nan], stk_trend[:-1]])
    stk_buy = np.where((stk_trend == 1) & (stk_prev == -1), 1.0, 0.0)
    stk_sell = np.where((stk_trend == -1) & (stk_prev == 1), 1.0, 0.0)
    stk_change = np.where(np.isfinite(stk_prev) & (stk_trend != stk_prev), 1.0, 0.0)
    tr = tr_pine(h, l, c)
    tr_from1 = tr.copy()
    tr_from1[0] = nan

    sqz_center = ((talib.MAX(h, 20) + talib.MIN(l, 20)) / 2 + talib.SMA(c, 20)) / 2
    ap = hlc3
    esa = ema(ap, 10)
    dev = ema(np.abs(ap - esa), 10)
    wt1 = ema((ap - esa) / (0.015 * dev), 21)
    wt2 = sma(wt1, 4)
    wt_cross = ((wt1 > wt2) & (lag(wt1, 1) <= lag(wt2, 1))) | ((wt1 < wt2) & (lag(wt1, 1) >= lag(wt2, 1)))
    wt_dots = np.where(wt_cross, wt2, nan)

    vm_plus = np.abs(h - lag(l, 1))
    vm_minus = np.abs(l - lag(h, 1))
    sum14 = lambda x: rolling(x, 14, np.sum)
    vi_plus = sum14(vm_plus) / sum14(tr_from1)
    vi_minus = sum14(vm_minus) / sum14(tr_from1)

    mfm = np.where(h == l, 0, ((c - l) - (h - c)) / np.where(h == l, 1, h - l))
    diff = c - lag(c, 1)
    ups = np.where(np.isfinite(diff), np.maximum(diff, 0), nan)
    downs = np.where(np.isfinite(diff), np.maximum(-diff, 0), nan)
    cmo_sum = rolling(ups, 9, np.sum), rolling(downs, 9, np.sum)

    logret = np.log(c / lag(c, 1))
    # TradingView counts each bar as a day on intraday and daily charts and as a week on longer ones.
    hv_scale = 100 * math.sqrt(365 / (1 if interval_ms <= DAY else 7))

    week = lambda ms: math.floor((ms + 3 * DAY) / (7 * DAY))
    month = lambda ms: (lambda d: d.year * 12 + d.month)(datetime.datetime.fromtimestamp(ms / 1000, datetime.UTC))
    # TradingView's Auto pivot period: daily up to 15-minute charts, weekly on longer intraday ones, monthly on daily.
    pivot_period = (lambda ms: math.floor(ms / DAY)) if interval_ms <= 15 * 60_000 else week if interval_ms < DAY else month

    conv = (talib.MAX(h, 9) + talib.MIN(l, 9)) / 2
    base = (talib.MAX(h, 26) + talib.MIN(l, 26)) / 2
    span_b = (talib.MAX(h, 52) + talib.MIN(l, 52)) / 2

    chand_long, chand_short = chandelier(h, l, c, 22, 22, 3)
    ma_short, ma_long = talib.SMA(c, 9), talib.SMA(c, 21)
    crossed = np.r_[False, ((ma_short[:-1] <= ma_long[:-1]) & (ma_short[1:] > ma_long[1:])) | ((ma_short[:-1] >= ma_long[:-1]) & (ma_short[1:] < ma_long[1:]))]
    fish, trig = fisher(h, l, 9)
    psar = talib.SAR(h, l, 0.02, 0.2)

    pvo = 100 * (talib.EMA(v, 12) - talib.EMA(v, 26)) / talib.EMA(v, 26)
    pvo_signal = talib.EMA(pvo, 9)
    sv = np.where(hlc3 - lag(hlc3, 1) >= 0, v, -v)
    kvo = talib.EMA(sv, 34) - talib.EMA(sv, 55)
    kst = sum((k + 1) * talib.SMA(talib.ROC(c, r), s) for k, (r, s) in enumerate([(10, 10), (15, 10), (20, 10), (30, 15)]))

    def lagged_series(x, n):
        return lag(x, n)

    refs = {
        'sma': ('TA-Lib SMA', [talib.SMA(c, 9)]),
        'ema': ('TA-Lib EMA', [talib.EMA(c, 9)]),
        'wma': ('TA-Lib WMA', [talib.WMA(c, 9)]),
        'hma': ('Python HMA (WMA via TA-Lib)', [talib.WMA(2 * talib.WMA(c, 4) - talib.WMA(c, 9), 3)]),
        'dema': ('TA-Lib DEMA', [talib.DEMA(c, 9)]),
        'tema': ('TA-Lib TEMA', [talib.TEMA(c, 9)]),
        'rma': ('Python Wilder RMA', [rma(c, 7)]),
        'zlema': ('Python ZLEMA', [ema(2 * c - lag(c, 9), 20)]),
        'lsma': ('TA-Lib LINEARREG', [talib.LINEARREG(c, 25)]),
        'mcginley': ('Python McGinley', [mcginley(c, 14)]),
        'vwma': ('Python VWMA', [rolling(c * v, 20, np.sum) / rolling(v, 20, np.sum)]),
        'kama': ('Python KAMA seeded like TradingView', [kama_tv(c, 10, 2, 30)]),
        'alma': ('Python ALMA', [alma(c, 9, 0.85, 6)]),
        'macross': ('TA-Lib SMA 9/21 and their crossings', [ma_short, ma_long, np.where(crossed, ma_short, nan)]),
        'ribbon': ('TA-Lib SMA x4', [talib.SMA(c, n) for n in [20, 50, 100, 200]]),
        'supertrend': ('Python SuperTrend', [np.where(st_dir == 1, st_line, nan), np.where(st_dir == -1, st_line, nan), np.r_[nan, ((o + c) / 2)[1:]]]),
        'script:supertrend': (
            'Python loop of KivancOzbilgic SuperTrend',
            [np.where(stk_trend == 1, stk_up, nan), np.where(stk_trend == 1, nan, stk_dn), (o + h + l + c) / 4, None, None, stk_buy, stk_sell, stk_change],
        ),
        'psar': ('TA-Lib SAR', [psar]),
        'ichimoku': ('Python Ichimoku (TA-Lib MAX/MIN)', [conv, base, c, (conv + base) / 2, span_b]),
        'chandelier': ('TA-Lib MAX/MIN and Wilder ATR', [chand_long, chand_short]),
        'bb': ('TA-Lib BBANDS', [up, mid, lo]),
        'keltner': ('Python Keltner (TA-Lib EMA)', [talib.EMA(c, 20) + 2 * rma(tr, 10), talib.EMA(c, 20), talib.EMA(c, 20) - 2 * rma(tr, 10)]),
        'donchian': ('TA-Lib MAX/MIN', [talib.MAX(h, 20), (talib.MAX(h, 20) + talib.MIN(l, 20)) / 2, talib.MIN(l, 20)]),
        'vwap': ('Python session VWAP with one-deviation bands', [vw, vw + vw_dev, vw - vw_dev]),
        'cvd': ('Python session cumulative volume delta from taker buy volume', list(cvd_session(t, v, bv))),
        'rsi': ('TA-Lib RSI', [talib.RSI(c, 14)]),
        'macd': ('TA-Lib MACD', [hist, macd, signal]),
        'stoch': ('TA-Lib STOCH', [slowk, slowd]),
        'stochrsi': ('TA-Lib STOCHRSI', [fastd, talib.SMA(fastd, 3)]),
        'cci': ('TA-Lib CCI', [talib.CCI(h, l, c, 20)]),
        'willr': ('TA-Lib WILLR', [talib.WILLR(h, l, c, 14)]),
        'ao': ('TA-Lib SMA on hl2', [talib.SMA(hl2, 5) - talib.SMA(hl2, 34)]),
        'mom': ('TA-Lib MOM', [talib.MOM(c, 10)]),
        'roc': ('TA-Lib ROC', [talib.ROC(c, 9)]),
        'trix': ('Python TRIX (TA-Lib EMA on log)', [10_000 * (lambda e: e - lag(e, 1))(talib.EMA(talib.EMA(talib.EMA(np.log(c), 18), 18), 18))]),
        'cmo': ('Python CMO (sum form)', [np.where(cmo_sum[0] + cmo_sum[1] == 0, 0, 100 * (cmo_sum[0] - cmo_sum[1]) / (cmo_sum[0] + cmo_sum[1]))]),
        'uo': ('TA-Lib ULTOSC', [talib.ULTOSC(h, l, c, 7, 14, 28)]),
        'fisher': ('Python Fisher (Ehlers)', [fish, trig]),
        'squeeze': ('Python Squeeze momentum', [linreg(c - sqz_center, 20), None]),
        'wavetrend': ('Python WaveTrend', [wt1 - wt2, wt1, wt2]),
        'script:wavetrendcrosses': (
            'Python WaveTrend with LazyBear crosses',
            [np.zeros(len(c)), np.full(len(c), 60.0), np.full(len(c), -60.0), np.full(len(c), 53.0), np.full(len(c), -53.0), wt1, wt2, wt1 - wt2, wt_dots, wt_dots],
        ),
        'script:kama': ('Python loop of HPotter KAMA', [hpotter_kama(c, 21)]),
        'script:trendmagic': ('Python loop of KivancOzbilgic Trend Magic', [trend_magic(h, l, c)]),
        'script:mavilimw': ('Python chain of WMAs (MavilimW)', [mavilimw(c), None]),
        'script:cmultimatema': ('Python SMA 20 (CM Ultimate MA defaults)', [sma(c, 20), None, None]),
        'script:impulsemacd': ('Python Impulse MACD (Wilder RMA, Pine EMA)', list(impulse_macd(h, l, c))),
        'script:coraltrend': ('Python loop of LazyBear Coral Trend', [coral_trend(c)]),
        'script:kalmantrend': ('Python loop of Zeiierman Adaptive Kalman Trend Filter', list(zeiierman_kalman(c))),
        'script:supertrendcluster': ('Python loop of Zeiierman SuperTrend Cluster', [None, *zeiierman_cluster(h, l, c), None, None, None]),
        'dmi': ('TA-Lib ADX/+DI/-DI', [talib.ADX(h, l, c, 14), talib.PLUS_DI(h, l, c, 14), talib.MINUS_DI(h, l, c, 14)]),
        'aroon': ('TA-Lib AROON', [aroon_up, aroon_down]),
        'vortex': ('Python Vortex', [vi_plus, vi_minus]),
        'coppock': ('TA-Lib WMA of ROCs', [talib.WMA(talib.ROC(c, 14) + talib.ROC(c, 11), 10)]),
        'kst': ('TA-Lib SMAs of ROCs', [kst, talib.SMA(kst, 9)]),
        'alligator': ('Python Wilder RMA of hl2', [rma(hl2, 13), rma(hl2, 8), rma(hl2, 5)]),
        'pvo': ('TA-Lib EMA of volume, MACD-style', [pvo - pvo_signal, pvo, pvo_signal]),
        'klinger': ('TA-Lib EMA of signed volume', [kvo, talib.EMA(kvo, 13)]),
        'obv': ('TA-Lib OBV, shifted to start at 0 like Pine', [talib.OBV(c, v) - v[0]]),
        'mfi': ('TA-Lib MFI', [talib.MFI(h, l, c, v, 14)]),
        'cmf': ('Python CMF', [rolling(mfm * v, 20, np.sum) / rolling(v, 20, np.sum)]),
        'ad': ('TA-Lib AD', [talib.AD(h, l, c, v)]),
        'atr': ('TA-Lib ATR', [talib.ATR(h, l, c, 14)]),
        'bbpct': ('TA-Lib BBANDS %B', [(c - lo) / (up - lo)]),
        'bbw': ('TA-Lib BBANDS width and its 125-bar extremes', [bbw, rolling(bbw, 125, np.max), rolling(bbw, 125, np.min)]),
        'hv': ('Python HV (numpy std)', [hv_scale * rolling(logret, 10, np.std)]),
        'floor': ('Python Traditional pivot points, Auto period', traditional_pivots(t, h, l, c, pivot_period)),
    }
    refs.update(tickr_scripts(t, o, h, l, c, v, DAY))
    return refs, {
        'zigzag': ('Python loop of TradingView ZigZag, 5% and depth 10', zigzag_lines(h, l)),
        'chartpatterns': ('Python search of TradingView help page rules for chart patterns', chart_patterns(h, l, c)),
        'autofib': ('Python Fibonacci levels of the last TradingView ZigZag swing, 3 ATR deep', autofib_lines(h, l, c, rma(tr_pine(h, l, c), 10))),
    }, {
        'swings': ('Python pivots 10/10', sorted([[i, 'above', ''] for i in pivots(h, 10, 10, lambda a, b: a > b)] + [[i, 'below', ''] for i in pivots(l, 10, 10, lambda a, b: a < b)])),
        'fractals': ('Python loop of TradingView Williams Fractals, 2 periods', sorted(
            [[i, 'above', ''] for i in williams_fractals(h, 2, lambda a, b: a > b, lambda a, b: a >= b)]
            + [[i, 'below', ''] for i in williams_fractals(l, 2, lambda a, b: a < b, lambda a, b: a <= b)])),
        'patterns': ('TA-Lib CDL patterns', candle_patterns(o, h, l, c)),
    }



SEEDED = {'macd', 'atr', 'dmi'}
SAMPLE_EVERY = 7


def rounded(x):
    return None if not math.isfinite(x) else float(f'{x:.12g}')


for name in ['btcusdt-1h', 'dogeusdt-1d']:
    fx, t, o, h, l, c, v, bv = load(name)
    interval_ms = {'1h': 3_600_000, '1d': DAY}[fx['interval']]
    refs, line_refs, marker_refs = references(name, interval_ms, t, o, h, l, c, v, bv)
    out = {'warmup': WARMUP, 'seeded': sorted(SEEDED), 'series': {}, 'markers': {}, 'lines': {}, 'sources': {}}
    for ind_id, (source, series) in refs.items():
        start = WARMUP if ind_id in SEEDED else 0
        idx = list(range(start, len(c), SAMPLE_EVERY))
        out['sources'][ind_id] = source
        out['series'][ind_id] = [None if s is None else {'index': idx, 'values': [rounded(float(s[i])) for i in idx]} for s in series]
    out['profiles'] = {'vrvp': volume_profile(o, h, l, c, v, 24, 70)}
    out['sources']['vrvp'] = 'NumPy volume profile over the whole fixture'
    day_one = t // DAY == t[0] // DAY
    out['profiles']['svp'] = volume_profile(o[day_one], h[day_one], l[day_one], c[day_one], v[day_one], 24, 70)
    out['sources']['svp'] = 'NumPy volume profile over the first session (UTC day) of the fixture'
    for ind_id, (source, lines) in line_refs.items():
        out['lines'][ind_id] = [[rounded(float(x)) for x in line] for line in lines]
        out['sources'][ind_id] = source
    for ind_id, (source, markers) in marker_refs.items():
        out['markers'][ind_id] = sorted(markers)
        out['sources'].setdefault(ind_id, source)
    json.dump(out, open(f'{FIX}/reference-{name}.json', 'w'), separators=(',', ':'))
    print(name, 'reference written')
