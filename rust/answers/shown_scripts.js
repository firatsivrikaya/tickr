// Scripts that use what the bundled ones don't: every input, plot style and drawing call.
export const SHOWN = {
  'inputs v5': `//@version=5
indicator("Inputs, all", "In", overlay = true, max_lines_count = 20, scale = scale.left)
g = "Group"
a = input.int(3, "Length", minval = 1, maxval = 50, group = g, inline = "x", tooltip = "tip\\nmore")
b = input.float(1.5, "Length", step = 0.1)
c = input.bool(true)
d = input.source(hl2, "Source (σ) with a rather long name")
e = input.string("sum", "Mode", options = ["sum", "max"])
f = input.color(color.new(color.red, 40), "")
h = input.timeframe("1D", "TF")
i = input.timeframe("", "TF2")
j = input.session("0930-1600", "S")
k = input(7, inline = "x", title = "")
l = input(close)
m = input(2.5)
n = input("text")
o = input(color.lime)
q = input.int(5, "Pick", options = [5, 10])
some_long_name = input.price(2)
r = input.time(timestamp("2020-01-01"), "When")
x = c ? d : close
p = plot(e == "sum" ? math.sum(x, a) : ta.highest(x, a), color = f, offset = -a, linewidth = 3, histbase = 5, style = plot.style_histogram)
z = plot(l * b + m + k + q + some_long_name + r, "Second", color = close > open ? o : f, style = plot.style_stepline)
plot(close, "w", linewidth = 0, display = display.none)
plot(str.length(n) + str.length(j), style = plot.style_circles, transp = 50)
fill(p, z, color = color.new(f, 90))
`,
  'inputs v4': `//@version=4
study(title = "Old", shorttitle = "O", overlay = false)
a = input(14, minval = 1, title = "Len")
b = input(title = "Src", type = input.source, defval = close)
c = input(true, "On", input.bool)
d = input("D", type = input.resolution)
e = input("a", options = ["a", "b"])
r = rsi(b, a)
p = plot(r, color = r > 50 ? color.green : color.red, transp = 20, linewidth = 2)
u = hline(70, "Up", color.red)
l = hline(30)
fill(u, l, color.purple)
fill(u, l, color.purple, transp = 50)
q = plot(sma(r, 9), color = color.blue)
fill(p, q, color = r > 50 ? color.green : color.red)
bgcolor(r > 70 ? color.red : na)
bgcolor(r < 30 ? color.green : na, transp = 60)
barcolor(c and r > 60 ? color.yellow : na)
plotshape(crossover(r, 50), "Up shape", shape.triangleup, location.belowbar, color.green, text = "Buy", size = size.tiny)
plotshape(crossunder(r, 50), style = shape.triangledown, location = location.abovebar, color = color.red, transp = 30, offset = -1)
plotshape(r > 75 ? high : na, style = shape.circle, location = location.absolute)
plotshape(r > 75, style = shape.labelup, location = location.belowbar, display = display.none)
plotchar(r > 80, "Star")
plotchar(r > 80, "Star", "X", location.top, text = tostring(r))
plotarrow(close - open, "Arr", color.lime, color.maroon, transp = 10)
alertcondition(crossover(r, 50), "Cross", "It crossed {{close}}")
alertcondition(r > 90)
hline(close, "moving")
`,
  'fills v5': `//@version=5
indicator("Fills")
a = plot(close, "A")
b = plot(ta.sma(close, 9), "A")
fast = ta.ema(close, 5)
slow = ta.ema(close, 20)
f = plot(fast)
s = plot(slow)
fill(f, s, fast > slow ? color.green : color.red)
fill(f, s, slow >= fast ? color.new(color.green, 80) : color.red, "named")
fill(a, b, top_value = high, bottom_value = low, top_color = color.new(color.blue, 50), bottom_color = close > open ? na : color.red)
fill(a, b, high, low, color.blue, color.red)
fill(a, b, color.new(color.gray, 70), display = display.none)
h1 = hline(100)
h2 = hline(99, color = color.red, display = display.none)
fill(h1, h2, color.new(color.aqua, 90))
fill(h1, h2)
bgcolor(close > open ? color.new(color.green, 90) : na, title = "bg")
plot(close, color = na)
plot(close > open ? close : na, color = color.new(close > open ? color.teal : color.orange, 20))
plotcandle(open, high, low, close)
plot(close, style = plot.style_foo)
`,
  'drawings': `//@version=5
indicator("Draw", overlay = true, max_labels_count = 12, max_boxes_count = 4)
var line l = line.new(bar_index, close, bar_index + 1, open, color = color.red, style = line.style_dashed, width = 2, extend = extend.right)
line.set_xy2(l, bar_index, close)
l.set_y1(ta.lowest(5))
if bar_index % 10 == 0
    a = label.new(bar_index, high, str.tostring(close, "#.#"), yloc = yloc.abovebar, style = label.style_label_up, textcolor = color.white, size = size.small, textalign = text.align_left)
    a.set_tooltip("t")
    b = box.new(bar_index - 5, high, bar_index, low, border_color = color.gray, bgcolor = color.new(color.blue, 80), text = "box", text_halign = text.align_right, text_valign = text.align_top, border_style = line.style_dotted, border_width = 2, xloc = xloc.bar_index)
    b.set_right(bar_index + 3)
    c = line.new(chart.point.from_index(bar_index, high), chart.point.from_index(bar_index + 2, low), color = color.lime)
    d = c.copy()
    d.set_style(line.style_arrow_both)
    d.set_extend(extend.both)
    d.set_width(3)
    d.set_color(color.new(color.red, 50))
    if bar_index % 20 == 0
        line.delete(c)
        label.delete(a)
if bar_index % 15 == 0
    e = label.new(chart.point.now(close), "pt")
    e.set_xloc(time, xloc.bar_time)
    e.set_color(na)
    e.set_style(label.style_none)
    e.set_xy(time + 5, high)
    e.set_yloc(yloc.belowbar)
    e.set_size(size.huge)
    e.set_text(e.get_text() + "!")
    e.set_textcolor(color.red)
    e.set_textalign(text.align_right)
    f = box.new(chart.point.from_index(bar_index, high), chart.point.from_index(bar_index + 2, low))
    f.set_lefttop(bar_index - 1, high + 1)
    f.set_rightbottom(bar_index + 4, low - 1)
    f.set_border_color(color.red)
    f.set_bgcolor(na)
    f.set_extend(extend.left)
    f.set_text("changed")
    f.set_text_color(color.red)
    f.set_text_size(size.large)
    f.set_text_halign(text.align_left)
    f.set_text_valign(text.align_bottom)
    f.set_border_width(4)
    f.set_border_style(line.style_dashed)
    f.set_top(f.get_top() + 1)
plot(line.get_price(l, bar_index - 2))
plot(array.size(line.all) + label.all.size() * 100 + array.size(box.all) * 10000)
plot(l.get_x1() + l.get_y2())
for x in line.all
    x.set_y2(x.get_y2() + 0.5)
var t = table.new(position.bottom_right, 3, 4, bgcolor = color.new(color.gray, 90), border_width = 1, frame_color = color.red, frame_width = 2, border_color = color.blue)
if barstate.islast
    table.cell(t, 0, 0, "A", text_color = color.white, bgcolor = color.red, text_size = size.small, text_halign = text.align_left, text_valign = text.align_top)
    t.cell(1, 2, str.tostring(close))
    t.cell_set_text(1, 2, "again")
    t.cell_set_bgcolor(1, 2, color.green)
    t.cell_set_text_color(2, 3, color.green)
    t.cell_set_text_size(2, 3, size.huge)
    t.cell_set_text_halign(2, 3, text.align_right)
    t.cell_set_text_valign(2, 3, text.align_bottom)
    t.cell_set_width(0, 0, 5)
    t.merge_cells(0, 1, 2, 1)
    t.cell(0, 3, "gone")
    t.clear(0, 3)
    t.set_position(position.middle_left)
    t.set_bgcolor(color.black)
    t.set_border_color(color.white)
    t.set_border_width(3)
    t.set_frame_color(na)
    t.set_frame_width(0)
u = table.new(position.top_left, 1, 1)
u.cell(0, 0, "u")
`,
  'table outside': '//@version=5\nindicator("t")\nvar t = table.new(position.top_left, 1, 1)\nt.cell(1, 0, "x")\nplot(close)',
  'wrong drawing': '//@version=5\nindicator("t")\nl = label.new(bar_index, high, "x")\nline.set_x1(array.get(label.all, 0), 5)\nplot(close)',
  'na drawing': '//@version=5\nindicator("t")\nline l = na\nline.set_x1(l, 5)\nl.set_x2(3)\nline.delete(l)\nplot(na(line.get_x1(l)) ? 1 : 0)',
  'fill of nothing': '//@version=5\nindicator("t")\nfill(close, open)\nplot(close)',
  'input needs constant': '//@version=5\nindicator("t")\na = input.int(bar_index)\nplot(close)',
  'enum input': '//@version=6\nindicator("t")\nenum M\n    a = "First"\n    b = "Second"\nm = input.enum(M.b, "Mode")\nplot(m == M.b ? 1 : 0)',
  'dynamic offset': '//@version=5\nindicator("t")\nn = input.int(3)\nplot(close, offset = -(n + 1))\nplot(close, offset = n)\nplot(close)',
  'other timeframes': `//@version=5
indicator("tf")
plot(request.security(syminfo.tickerid, "240", close))
plot(request.security(syminfo.tickerid, "D", ta.ema(close, 5)))
plot(request.security(syminfo.tickerid, "D", close, lookahead = barmerge.lookahead_on))
plot(request.security(syminfo.tickerid, "240", close, barmerge.gaps_on))
plot(request.security(syminfo.tickerid, "D", close, barmerge.gaps_on))
plot(request.security(syminfo.tickerid, "", close * 2))
plot(request.security(syminfo.tickerid, "60", ta.sma(close, 3)))
plot(request.security(syminfo.tickerid, "15", close))
plot(request.security(syminfo.tickerid, "W", high[1]))
[a, b] = request.security(syminfo.tickerid, "240", [open, ta.rsi(close, 5)])
plot(a)
plot(b)
f(x) =>
    var n = 0
    n += 1
    x + n
plot(request.security(syminfo.tickerid, "120", f(close)))
plot(str.length(request.security(syminfo.tickerid, "120", str.tostring(close, "#.##"))))
g = request.security(syminfo.tickerid, "240", array.from(open, close))
plot(na(g) ? na : array.get(g, 1))
`,
  'other symbols': `//@version=6
indicator("sym")
plot(request.security("AMEX:SPY", timeframe.period, close))
plot(request.security("AMEX:SPY", "", close, gaps = barmerge.gaps_on))
plot(close / request.security("SPY", "", ta.sma(close, 2)))
plot(request.security("BINANCE:ETHUSDT", "D", close))
plot(request.security("BINANCE:ETHUSDT", "D", close, lookahead = barmerge.lookahead_on))
[x, y] = request.security("SPY", "240", [high, low[1]])
plot(x)
plot(y)
s = close > 100 ? "SPY" : "QQQ"
plot(request.security(s, "30", volume))
plot(request.security("SPY", "M", close, lookahead = barmerge.lookahead_on))
plot(request.security("SPY", "W", close))
`,
  'shorter timeframes': `//@version=6
indicator("lower")
v = request.security_lower_tf(syminfo.tickerid, "15", volume)
c = request.security_lower_tf(syminfo.tickerid, "15", ta.cum(volume))
plot(v.size())
plot(v.sum())
plot(c.size() > 0 ? c.last() : na)
tf = input.timeframe("5", "Lower")
[o, w] = request.security_lower_tf(syminfo.tickerid, tf, [open, volume])
plot(o.size() > 0 ? o.first() : na)
plot(w.sum())
get() => [high, volume]
[h, z] = request.security_lower_tf(syminfo.tickerid, "30", get())
plot(h.max())
plot(z.sum())
p = request.security_lower_tf("SPY", "15", close)
plot(p.size() > 0 ? p.last() : na)
q = request.security_lower_tf(syminfo.tickerid, "60", close)
plot(q.first())
[r, t] = request.security_lower_tf(syminfo.tickerid, "240", [open, close])
plot(r.first() + t.first())
u = request.security_lower_tf("SPY", "240", close)
plot(u.size())
`,
  'heikin ashi': `//@version=4
study("ha")
t = heikinashi(syminfo.tickerid)
o = security(t, timeframe.period, open)
c = security(t, timeframe.period, close)
plot(o)
plot(c)
plot(security(t, "", high))
plot(security(t, "", low))
plot(security(t, "", hl2))
plot(security(t, "", hlcc4))
plot(security(t, "", close + 1))
plot(security(t, "D", close))
`,
  'strategy orders': `//@version=5
strategy("s", overlay = true, pyramiding = 2, default_qty_type = strategy.percent_of_equity, default_qty_value = 10, commission_type = strategy.commission.percent, commission_value = 0.1, slippage = 2, initial_capital = 10000)
f = ta.sma(close, 5)
s = ta.sma(close, 13)
if ta.crossover(f, s)
    strategy.entry("L", strategy.long, comment = "in")
if ta.crossunder(f, s)
    strategy.entry("S", strategy.short)
strategy.exit("xl", "L", profit = 300, loss = 200, comment = "xc")
strategy.exit("xs", "S", trail_points = 100, trail_offset = 50)
if bar_index % 50 == 0
    strategy.close("L", "closed")
if bar_index % 97 == 0
    strategy.close_all()
if bar_index % 31 == 0
    strategy.order("o", strategy.long, 1.5, limit = low - 1)
    strategy.order("p", strategy.short, 1, stop = low - 2)
if bar_index % 37 == 0
    strategy.cancel("o")
if bar_index % 83 == 0
    strategy.cancel_all()
plot(strategy.position_size)
plot(strategy.position_avg_price)
plot(strategy.equity)
plot(strategy.netprofit)
plot(strategy.openprofit)
plot(strategy.closedtrades)
plot(strategy.opentrades)
plot(strategy.wintrades + strategy.losstrades * 1000 + strategy.eventrades * 1000000)
plot(strategy.grossprofit)
plot(strategy.grossloss)
plot(strategy.closedtrades.profit(strategy.closedtrades - 1))
plot(strategy.closedtrades.exit_bar_index(0))
plot(strategy.opentrades.entry_price(0))
plot(strategy.opentrades.profit(0))
plot(strategy.closedtrades.entry_id(0) == "L" ? 1 : 0)
plot(str.length(strategy.position_entry_name))
`,
  'strategy magnified': `//@version=5
strategy("m", use_bar_magnifier = true, process_orders_on_close = true, commission_type = strategy.commission.cash_per_order, commission_value = 1)
if bar_index % 7 == 0
    strategy.entry("L", strategy.long, 2)
    strategy.exit("x", "L", limit = close + 2, stop = close - 2, qty_percent = 50)
    strategy.exit("y", "L", trail_price = close + 1, trail_offset = 80)
plot(strategy.equity)
`,
  'strategy risk': `//@version=5
strategy("r", commission_type = strategy.commission.cash_per_contract, commission_value = 0.5, default_qty_type = strategy.cash, default_qty_value = 500)
strategy.risk.allow_entry_in(strategy.direction.long)
strategy.risk.max_position_size(3)
strategy.risk.max_intraday_filled_orders(6)
strategy.risk.max_intraday_loss(5, strategy.cash)
strategy.risk.max_cons_loss_days(9)
strategy.risk.max_drawdown(60, strategy.cash)
if close > open
    strategy.entry("L", strategy.long)
else
    strategy.entry("S", strategy.short)
plot(strategy.position_size)
`,
  'strategy v4': `//@version=4
strategy("v4", overlay = true)
strategy.entry("a", true, 1, when = crossover(close, sma(close, 9)))
strategy.entry("b", false, 1, when = crossunder(close, sma(close, 9)))
strategy.entry("c", long = strategy.short, qty = 1, limit = high + 1, when = bar_index % 40 == 0)
strategy.close("a", when = bar_index % 11 == 0)
plot(strategy.position_size)
`,
  'library missing': '//@version=5\nindicator("t")\nimport Someone/Thing/1 as x\nplot(x.f(1))',
  'library': `//@version=5
indicator("t")
import me/Kit/1 as k
import me/Other/2
type P
    k.Box b
p = P.new(k.make(close))
plot(p.b.v)
plot(k.twice(close) + k.base)
plot(Other.half(k.twice(open)))
plot(p.b.grow(2).v)
f(k.Box q) => q.v * 2
plot(f(p.b))
//@tickr-library Kit
//@version=5
library("Kit")
export type Box
    float v
base = 7
helper(float x) => x * 2 + base - base
export twice(float x) =>
    base = helper(x)
    base
export make(float x) => Box.new(x)
export method grow(Box this, float by) =>
    this.v += by
    this
plot(close)
//@tickr-library Other
//@version=5
library("Other")
import me/Kit/1 as kit
export half(float x) => kit.twice(x) / 4
`,
};
