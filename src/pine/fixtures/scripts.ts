// Realistic indicator scripts, written for tickr's tests in the style community scripts use.

export const RIBBON = `//@version=5
// Six EMAs spaced evenly apart. Each line turns green while rising and red while falling,
// and the band between the fastest and slowest line is shaded by which one is on top.
indicator("EMA Ribbon", shorttitle="Ribbon", overlay=true)
base = input.int(8, "Fastest length", minval=2)
spacing = input.int(6, "Spacing", minval=1)
src = input.source(close, "Source")

ribbon(n) =>
    e = ta.ema(src, n)
    [e, e >= e[1] ? color.new(color.green, 20) : color.new(color.red, 20)]

[e1, c1] = ribbon(base)
[e2, c2] = ribbon(base + spacing)
[e3, c3] = ribbon(base + spacing * 2)
[e4, c4] = ribbon(base + spacing * 3)
[e5, c5] = ribbon(base + spacing * 4)
[e6, c6] = ribbon(base + spacing * 5)

fast = plot(e1, "EMA 1", color=c1)
plot(e2, "EMA 2", color=c2)
plot(e3, "EMA 3", color=c3)
plot(e4, "EMA 4", color=c4)
plot(e5, "EMA 5", color=c5)
slow = plot(e6, "EMA 6", color=c6)
fill(fast, slow, color = e1 > e6 ? color.new(color.green, 85) : color.new(color.red, 85))

bullish = ta.crossover(e1, e6)
bearish = ta.crossunder(e1, e6)
plotshape(bullish, "Ribbon up", shape.triangleup, location.belowbar, color.green)
plotshape(bearish, "Ribbon down", shape.triangledown, location.abovebar, color.red)
alertcondition(bullish, "Ribbon turned up", "The fastest EMA crossed above the slowest")
alertcondition(bearish, "Ribbon turned down", "The fastest EMA crossed below the slowest")
`;

export const SQUEEZE = `//@version=5
// Flags when Bollinger Bands contract inside a Keltner-style channel (a volatility squeeze)
// and shows momentum as the linear-regression value of price against its recent midpoint.
indicator("Squeeze Momentum", shorttitle="Squeeze")
length = input.int(20, "Length")
bbMult = input.float(2.0, "Band width (stdev)")
kcMult = input.float(1.5, "Channel width (range)")

basis = ta.sma(close, length)
dev = bbMult * ta.stdev(close, length)
rangeMa = ta.sma(ta.tr, length)
squeezed = basis - dev > basis - kcMult * rangeMa and basis + dev < basis + kcMult * rangeMa

mid = math.avg(math.avg(ta.highest(high, length), ta.lowest(low, length)), basis)
momentum = ta.linreg(close - mid, length, 0)
prev = nz(momentum[1])
momColor = momentum > 0 ? (momentum > prev ? color.lime : color.green) : (momentum < prev ? color.red : color.maroon)

plot(momentum, "Momentum", color=momColor, style=plot.style_columns)
plot(0, "Squeeze", color = squeezed ? color.black : color.gray, style=plot.style_cross)
hline(0, "Zero")
alertcondition(squeezed and not squeezed[1], "Squeeze on", "A volatility squeeze started")
alertcondition(not squeezed and squeezed[1], "Squeeze off", "The squeeze released")
`;

export const RSI_DIVERGENCE = `//@version=5
// Marks regular divergences: RSI pivots that disagree with the price pivots on the same bars.
indicator("RSI Divergence Spotter", shorttitle="RSI Div")
len = input.int(14, "RSI length")
right = input.int(5, "Bars to confirm a pivot")
left = input.int(5, "Bars before a pivot")
upper = input.int(70, "Overbought")
lower = input.int(30, "Oversold")

r = ta.rsi(close, len)
plot(r, "RSI", color=color.purple)
ob = hline(upper, "Overbought")
os = hline(lower, "Oversold")
fill(ob, os, color=color.new(color.purple, 92))

lowPivot = ta.pivotlow(r, left, right)
highPivot = ta.pivothigh(r, left, right)
foundLow = not na(lowPivot)
foundHigh = not na(highPivot)

prevLowRsi = ta.valuewhen(foundLow, r[right], 1)
prevLowPrice = ta.valuewhen(foundLow, low[right], 1)
bullDiv = foundLow and r[right] > prevLowRsi and low[right] < prevLowPrice

prevHighRsi = ta.valuewhen(foundHigh, r[right], 1)
prevHighPrice = ta.valuewhen(foundHigh, high[right], 1)
bearDiv = foundHigh and r[right] < prevHighRsi and high[right] > prevHighPrice

plotshape(bullDiv ? r[right] : na, "Bullish", shape.labelup, location.absolute, color.green, offset=-right, text="Bull")
plotshape(bearDiv ? r[right] : na, "Bearish", shape.labeldown, location.absolute, color.red, offset=-right, text="Bear")
alertcondition(bullDiv, "Bullish divergence", "RSI made a higher low while price made a lower low")
alertcondition(bearDiv, "Bearish divergence", "RSI made a lower high while price made a higher high")
`;

export const VWAP_BANDS = `//@version=5
// Volume-weighted average price that restarts every day, with bands one and two
// volume-weighted standard deviations away from it.
indicator("Session VWAP Bands", shorttitle="VWAP bands", overlay=true)
k1 = input.float(1.0, "Inner band (sigma)", step=0.5)
k2 = input.float(2.0, "Outer band (sigma)", step=0.5)

newSession = dayofmonth != dayofmonth[1]
var float sumPV = 0.0
var float sumV = 0.0
var float sumPV2 = 0.0
price = hlc3
if newSession
    sumPV := 0.0
    sumV := 0.0
    sumPV2 := 0.0
sumPV += price * volume
sumV += volume
sumPV2 += price * price * volume

vw = sumPV / sumV
sigma = math.sqrt(math.max(sumPV2 / sumV - vw * vw, 0))
[ref, refUp, refLo] = ta.vwap(hlc3, timeframe.change("D"), k1)

plot(vw, "VWAP", color=color.orange)
u1 = plot(vw + k1 * sigma, "Upper 1", color=color.new(color.teal, 30))
l1 = plot(vw - k1 * sigma, "Lower 1", color=color.new(color.teal, 30))
u2 = plot(vw + k2 * sigma, "Upper 2", color=color.new(color.teal, 60))
l2 = plot(vw - k2 * sigma, "Lower 2", color=color.new(color.teal, 60))
fill(u1, l1, color=color.new(color.teal, 90))
fill(u2, u1, color=color.new(color.teal, 95))
fill(l1, l2, color=color.new(color.teal, 95))
plot(ref, "Reference VWAP", display=display.none)
plot(refUp, "Reference upper", display=display.none)
`;

export const TREND_SIGNALS = `//@version=5
// SuperTrend flips as buy and sell signals, plus a stepped line at the average price
// of the last few signals, kept in an array.
indicator("Trend Signals", overlay=true)
atrLen = input.int(10, "ATR length")
factor = input.float(3.0, "Factor", step=0.5)
keep = input.int(5, "Signals to average", minval=1)

[line, dir] = ta.supertrend(factor, atrLen)
flipUp = dir < 0 and dir[1] > 0
flipDown = dir > 0 and dir[1] < 0

var signals = array.new_float()
if flipUp or flipDown
    signals.push(close)
    while signals.size() > keep
        signals.shift()
avgSignal = signals.size() > 0 ? signals.avg() : na

plot(dir < 0 ? line : na, "Up trend", color.green, 2, plot.style_linebr)
plot(dir > 0 ? line : na, "Down trend", color.red, 2, plot.style_linebr)
plot(avgSignal, "Average signal price", color=color.gray, style=plot.style_stepline)
plotshape(flipUp, "Buy", shape.labelup, location.belowbar, color.green, text="Buy")
plotshape(flipDown, "Sell", shape.labeldown, location.abovebar, color.red, text="Sell")

barsInTrend = ta.barssince(flipUp or flipDown)
plotchar(barsInTrend == 20, "Mature trend", "•", location.abovebar, color.yellow)
alertcondition(flipUp, "Buy", "SuperTrend turned up")
alertcondition(flipDown, "Sell", "SuperTrend turned down")
`;

export const REALISTIC = { RIBBON, SQUEEZE, RSI_DIVERGENCE, VWAP_BANDS, TREND_SIGNALS };
