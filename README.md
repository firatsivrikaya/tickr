# tickr

A fast, self-hosted charting app with its own Canvas 2D chart engine and its own Pine Script–compatible engine: 74 streaming indicators, 45 bundled community scripts, 83 drawing tools, multi-chart layouts, a screener, and alerts that fire with the browser closed. Crypto, US stocks, indices, commodities, forex, yields and US economic data. No runtime dependencies and nothing from TradingView.

How it's built: [architecture](docs/architecture.md). What it can't do and why: [limits](docs/limits.md).

## Run

```sh
npm install
npm run dev          # http://localhost:5173
```

Crypto (Binance), commodities, economic data and most indices work with no setup; US stocks, and the Dow and Russell 2000 (which follow the DIA and IWM ETFs), need a free Alpaca account (below).

To use tickr like a desktop or phone app, install it from the browser's address bar or choose **Install tickr app…** in the chart menu. It opens in its own window with its own icon. On a phone held upright, a bar at the bottom switches between the chart, the watchlist, alerts, trading and the other panels (**More**).

## Markets

- **Crypto:** every Binance spot pair and USDⓈ-M perpetual (search `BTCUSDT.P`, listed right after its spot pair), live. When Binance refuses the connection (a region block) or stays down for 30 seconds, spot charts, watchlist prices and alerts switch to the same pair on OKX, shown as **Live via OKX** in the status, and switch back once Binance answers; charts reload on each switch so the two exchanges' bars never mix. Perpetuals, the order book, footprint, liquidations, funding and the screener wait for Binance. **Crypto data** in the chart menu (on a crypto chart) picks the source yourself: **Auto** (this failover), **Binance** always, or **OKX** always for spot pairs. Alerts and paper trading work on both. Perpetual charts mark liquidations as bubbles sized by their dollar value (red for longs closed out, green for shorts), with the bar's totals in the legend. Binance reports them live only, at most one a second per symbol, so they start when the chart opens and undercount busy moves; turn them off under **Liquidations** in the chart menu. The legend also shows a perpetual's live funding rate and the time to the next settlement. On any crypto chart, **Order book heatmap** in the chart menu draws the resting order book behind the bars: each bar shows the average size waiting at each price while it was open, brighter for more, and the book as it stands fills the space right of the newest bar, so walls and pulled orders show at a glance. Binance shares about 1,000 price levels each side for free (a few hundred dollars either side of BTC), live only, so the heatmap builds from when you turn it on.
- **US stocks and ETFs:** through Alpaca (see [US stocks](#us-stocks)).
- **Indices and macro:** the symbol search's **Indices & macro** tab. Indices (Nasdaq 100, S&P 500, Nikkei 225, KOSPI 200), commodities (Brent, WTI, heating oil, natural gas, gold, silver, platinum, palladium, copper), forex (EUR/USD, GBP/USD, USD/JPY) and US 2-, 10- and 30-year yields stream live from Hyperliquid perpetuals. The Dow and Russell 2000 follow DIA and IWM through Alpaca, so they need keys. All but KOSPI and the metals have years of daily history from FRED in front of the perpetual's own, so long averages such as the 200-day draw across the whole chart. With the tickr server running, their history goes through it: charts, tabs and alerts opening together share one request, and requests are paced to stay inside Hyperliquid's rate limit. The perpetuals trade around the clock, but the indices, commodities and forex chart on their own market's hours (futures hours, 18:00–17:00 New York, Sunday to Friday, closed on New Year’s Day, Good Friday and Christmas and closing early on the other US holidays; forex 17:00–17:00, closed on Christmas and New Year’s Day; Brent 20:00–18:00), as other charting platforms show them: bars start at the session open, closed hours and weekends have no bars, and a daily bar is one session. Indicators and alerts then see the same bars. **Extended hours** shows the perpetual's trading outside them. Crypto market indices (TOTAL2, BTC.D, OTHERS) follow Hyperliquid perpetuals.
- **US economic data:** CPI, unemployment, the Fed funds rate, M2, the 10Y–2Y spread and the broad dollar index, from FRED.
- **VIX, DXY and USD/KRW, daily:** VIX is Cboe's own daily bars since 1990, with the session under way from Cboe's delayed quote. DXY is worked out with ICE's published formula from the European Central Bank's daily reference rates (since 1999), so it tracks ICE's close closely but isn't it; USD/KRW comes from the same rates. KOSPI 200 in dollars is a spread: `KS200*1000/USDKRW` on the daily chart.
- **BIST 100:** daily, in lira (`BIST100`) and in dollars (`BIST100USD`, the index over that day's dollar rate, as Turkish traders quote it), from 2016. Each new day's bar is Borsa Istanbul's own, from the index file it publishes every evening; the history before comes from İş Yatırım's public data, closes only. Every day seen is kept in `data/bist.json`. There is no free live or intraday BIST data without an account.
- **ZPX30:** Ziraat Portföy's BIST 30 ETF, daily from its listing in March 2020, from the bulletin Borsa Istanbul publishes for each trading day. Each day read is kept in `data/bist-ZPX30.json`, and any day missing is read again, so a lost file fills itself back in.
- **Formulas:** type a formula into symbol search, such as `BTCUSDT/ETHUSDT`, `GOLD/SILVER` or `SPY-QQQ*0.8`, and chart it like any symbol, with indicators, drawings and alerts. Formulas use `+ - * /`, numbers and parentheses over up to six symbols, from any markets; their bars line up by period, so a stock and a coin can be divided too.
- **Futures data for crypto:** the **Funding rate**, **Open interest** and **Long/short ratio** indicators show Binance futures data under any pair's chart.
- **Fundamentals for US stocks:** the **P/E**, **P/S**, **P/B**, **Market cap**, **EPS**, **Revenue** and **Net margin** indicators plot a company's figures from its SEC filings under the chart. Each bar is measured only by the filings already published by its close, so the history never uses figures that came out later.

## Intervals

Any interval works: type a number on the chart (`5`, `45m`, `90s`, `4h`, `1D`, `2W`, `3M`) or pick one from the interval menu. Intervals the data source doesn't offer are built from the largest one it does, both for history and live, so a 45-minute chart is made from 15-minute bars and a 2-day chart from daily bars. Seconds intervals are crypto-only. Right-click an interval in the toolbar, or use the menu, to add or remove it from the toolbar. Press `?` for all keyboard shortcuts. tickr uses your operating system's interface font; **Font → Inter** in the chart menu switches to the Inter typeface, bundled with tickr under the SIL Open Font License.

## Chart types

Candles, hollow candles, Heikin Ashi, bars, line, area and baseline, plus five built from price movement rather than time: Renko, three-line break, range bars, Kagi (thick when it rises past the last shoulder, thin below the last waist) and Point & Figure (X and O columns, three-box reversal). Their box defaults to the 14-bar ATR; set your own under **Box size…** in the chart menu (type `ATR` to go back). Indicators run on the built bars. **Footprint** (crypto) splits every bar into price rows showing the volume sold at the bid and bought at the ask, from Binance's public trade feed: shading by size, imbalances (three times the other side one row away) in colour, the busiest row outlined and the bar's delta beneath. It fills about the last 150,000 trades when opened (hours of an alt, an hour or so of busy BTC; 40,000 on perpetuals, whose trade history costs five times as much to fetch) and then builds live; older bars and zoomed-out views show candles. The latest price on the scale counts down to the bar's close (for stocks, to the session's); turn it off under **Countdown to bar close** in the chart menu. **Compare** overlays other symbols in percent, **Seasonals…** in the chart menu draws each of the last eight years' change from January to December on one chart, to see whether a symbol tends to move the same way at the same time of year; hover to read every year on one date, click a year to hide it; US presidential election years are tagged. **Replay** steps through history bar by bar, and the snapshot menu saves or copies an image or exports the bars as CSV.

## Indicators

Press `/` or **Indicators** to add any of them, as many times as you like; a second copy of an indicator gets its own colours. Drag the border between panes to give one more room; the size is kept with the indicator. The legend shows each indicator's values under the crosshair; hide, open settings or remove from its row, or fold the whole legend to a count. On a phone it folds to a count of indicators, so nothing covers the candles; tap the count for the list with each indicator's hide, settings and remove buttons, and tap a name for its menu. While you long-press, the rows show their values. Built-in indicators have a **Timeframe** setting, to compute one on longer bars than the chart's, such as a 4-hour RSI on a 15-minute chart. Each bar then shows the last closed longer bar's value, so history never repaints. It warms up on that timeframe's own bars from before the chart, so even a 200-day EMA on a 15-minute chart shows from the first bar. Indicators that read the close let you pick their **Source** (open, high, low, HL2, HLC3, OHLC4, HLCC4), every indicator with lines has an **Offset** that shifts them by bars, oscillators such as RSI, CCI, MFI, OBV, Momentum, ROC and CMO can add a **Smoothing** line (SMA, EMA, SMMA, WMA or VWMA, or SMA with Bollinger Bands around it), MACD can use simple averages, and Bollinger Bands can use another basis average. Save an indicator set as a template in the Indicators dialog and apply it to any chart in one click. **Cumulative Volume Delta** (crypto) adds up, bar by bar, the volume bought at the ask minus the volume sold at the bid, from the exchange's own split of each bar's volume rather than an estimate, resetting each session or never, drawn as candles (from the total before each bar to the total after it) or a line. **Session Volume Profile** draws the volume at each price for every trading day from that day's first bar, with its value area and busiest price, on intraday charts; **Volume Profile (visible range)** does the same for whatever is on screen.

**Correlation coefficient** follows how closely the chart moves with another symbol over a window of bars, from -1 to 1: SPY unless you type another in its settings, such as `QQQ` or `BTCUSDT`.

**Candlestick Patterns** labels engulfing, harami, hammer, hanging man, inverted hammer, shooting star, morning and evening star, piercing and dark cloud (and doji, off by default) as TA-Lib defines them, bullish below the bar and bearish above. **Zig Zag** joins swings at least a set percentage apart with their prices, moves and volume, **Auto Fib Retracement** draws Fibonacci levels over the latest swing three ATRs deep, and **Pivot Points Standard** draws Traditional, Fibonacci, Woodie, Classic, DM or Camarilla pivots for the period that suits the chart. All three work as TradingView's built-ins do, with the same defaults.

## Scripts

tickr runs Pine Script–compatible indicators and strategies with its own engine, written from scratch with no dependencies and nothing from TradingView. Open **Indicators → New script…**, paste an open-licensed community script (Pine v4–v6) or write your own, and add it to the chart. The editor checks the script as you type, points at the line of any problem, and shows the licence it finds in the header: only use scripts whose licence lets you, such as MPL-2.0, and keep their notice.

Supported: the core language (variables, `var`, history `x[1]`, `if`/`for`/`while`/`switch`, user functions and methods, user-defined types, arrays, matrices), the `ta.*`, `math`, `str` and `color` libraries, every `input.*` (text and session inputs edited as text, so ICT Killzones' hours can be changed), `plot`/`plotshape`/`hline`/`fill`/`bgcolor`/`barcolor`, drawings (`line`, `label`, `box`) and tables, `alertcondition`, `request.security` on the chart's own symbol at its own or a longer timeframe and on other symbols and formulas over them at any timeframe (`AMEX:SPY`, `BINANCE:ETHUSDT`, `CRYPTOCAP:BTC.D`, `TVC:US10Y`, `NASDAQ:QQQ/AMEX:SPY`… map to the markets tickr charts; ones it has no data for give na), `request.security_lower_tf` on a shorter one of any of them (its bars are fetched for the loaded range, up to 20 pages, then streamed live), maps, sessions and time zones as on TradingView, and `strategy()` scripts with their risk rules (`strategy.risk.*`), whose backtest shows in a strip under the chart with a full report: equity with its drawdown, Sharpe and Sortino ratios (on monthly returns, less the script's `risk_free_rate`, 2% a year unless set), figures for long and short trades side by side, returns by month and year, a histogram of trade returns, and every trade. With several strategies on a chart, the strip's menu picks which one it and the report show. On a phone, the arrow on the strip folds it down to the net P/L, so it covers less of the bottom pane. A strategy's settings can fill its orders at the close of the bar that places them instead of the next bar's open. Libraries work without TradingView: save the library's source as a script of your own (the editor marks it as a library), and any script's `import Author/Name/1 as x` uses it by its `library()` name. A library you haven't saved isn't available; the editor says so. 45 well-known community scripts come bundled, each credited to its author. Scripts run in a background thread, so even a heavy one never stalls panning, zooming or live prices.

## Drawing

The left rail groups the tools; the small corner arrow on a button opens its group, and the button keeps the tool you last picked. On a touch screen, **Draw above the finger** in the chart's settings menu places each point a little above your fingertip, with the crosshair showing where, so the finger doesn't hide it.

- **Lines:** trend line, ray, extended line, arrow, parallel channel, pitchfork, horizontal line, horizontal ray, vertical line
- **Shapes:** rectangle, ellipse, triangle, brush
- **Fibonacci:** retracement, trend-based extension
- **Measure:** measure (or Shift+drag), price range, date range, fixed range volume profile (volume at each price for the bars you drag across, with its busiest price and value area), anchored VWAP
- **Text:** text note, callout
- **Positions:** long and short, with risk/reward and position sizing

Drawings are stored in time and price, so they stay put through zooms, history loads and interval changes, and every chart of the same symbol shares them. Right-click one to restyle, clone, lock or delete it. A locked drawing can't be moved or removed, including by **Remove all drawings**, until it's unlocked. The magnet snaps to open, high, low and close. Ctrl+Z undoes.

## Watchlists and screener

All watchlists are stacked in the sidebar as collapsible sections; drag the sidebar's edge to resize it. Drag a list by its header to reorder lists. Drag a symbol to another list to move it (hold Ctrl or Alt to copy), drag within a list to reorder, or onto a chart to open or split it. Collapsed lists don't stream live prices. Click the flag at the left of a row (or right-click → **Flag**) to mark a symbol in one of seven colours; flagged symbols gather in a **Flagged** section on top, and dragging a symbol onto it flags it.

The **Screener** tab lists every crypto pair, crypto perpetual (coins and Binance's stock and commodity perpetuals) or US stock with price, change, dollar volume and where the price sits in the day's range, filtered by quote currency, list, text and volume. **+ Indicator** adds rules every row must pass, all on one timeframe you pick: pick one of the presets (RSI below 30, price above EMA 200, MACD crossing its signal, ADX above 25…) or **Any indicator…** to build one from any built-in indicator with its own settings, comparing one of its lines with a value, the price or another of its lines (above, below, crosses above, crosses below). The first rule's value replaces the volume and range columns, and sorting by it ranks the matches. Rows are checked in the background from the top down and refreshed every two minutes. On daily and longer timeframes, US stocks are fetched about a hundred at a time, so checking a whole list takes a few requests out of Alpaca's 200 a minute.

**Heatmap** (in the toolbar, at the foot of the screener, or **Market heatmap** in the command palette) tiles the 50 biggest coins (spot or perpetuals) by 24h dollar volume, or the most active US stocks by today's, coloured by the change, and updates live. Click a tile to open its chart.

## Portfolio

The sidebar's **Trade** tab opens on **Portfolio**: what you hold at your brokers, entered by hand as trades. Record each one as **Bought** or **Sold** with its quantity, price (empty takes the current price, or that day's close for an earlier day), the day you made it and the broker's fee, if any. Fees stay out of a holding's average cost and a sale's realised gain, as brokers show them, and are totalled under **Realised**; the chart's money invested includes them, as money that left the account. Type the symbol into the form's field and pick it from the suggestions under it; it starts on the chart's symbol, and tapping a holding picks that one. Holdings are worked out from the trades first in, first out, as US brokers count them: a sale closes your oldest shares first, so what's left keeps the cost of your newest purchases, and each sale shows its realised gain or loss. A sale can't exceed what you held that day, counting that day's purchases, and a change that would leave a later sale short of shares is refused, so the history always adds up. **Trades** lists every one by day, newest first; tap one to change or delete it, and everything after it follows. A trade from before a stock split stays as you entered it in that list, and counts as the shares it became everywhere else, at the same total cost, so it matches the chart. Holdings, the trade form and Trades fold away under their headings. The button on the holdings' heading moves what each one shows between its gain since you bought (**All**), the latest session, or the last 24 hours for crypto (**Day**), the last 7 days, the same figure as the 1W chart (**Week**) and how many you hold (**Qty**), with their total beside it. Holdings are listed by value, largest first; the button beside their heading orders them by gain, gain % or symbol instead (pick the same order again to reverse it), or drag a holding to put them in your own order (**Your order**, where new holdings join at the end). The choice is remembered. Tap a holding to see its own trades (**All trades** goes back to every one) and set the form to it, or tap it twice to open its chart. The tab shows the total value, the open gain on what you still hold, the gains and losses your sales have realised, and the latest session's change (shares bought that day count from their purchase price, as brokers count them), each holding's value, gain and share, all at live prices, and a chart of the portfolio's value day by day (at each day's close) against the money invested (purchases less sales), over 1M, 3M, YTD, 1Y, all of it or a **Custom** period between two days you pick, or over the last day (1D, every 5 minutes) or week (1W, every hour); the value line is green wherever you were in profit at that time and red wherever you were down, with the gap to the money invested shaded to match, and each line named at its end; **Gain** draws only what the portfolio earned, so money added or taken out doesn't move it. The readout splits every change into what the market did and what your trades moved: at rest over the whole range ("Market −$3,514 · in $17,358 · out $4,197"), or for the day you point at ("Market +$120 · Sold SMH $2,424"), so a drop from a sale never reads as a loss. Drag (or swipe) to move through time, scroll (or pinch) to zoom, drag the value axis to stretch or squeeze it (double-click it to fit again), double-click the chart or right-click for **Reset chart** to go back to the range, and click or tap a day to read it. Open it full screen with the button beside the views (Esc leaves). Charts draw a **Holding** line at your average cost, yellow on a dark chart and dark gold on a light one; turn it off under **Holding average** in the chart menu. Your buys and sells show on the chart as **B** and **S** marks under and over the day's bar; point at one, or tap it, for its price and gain, and turn them off under **Trade marks**. Trades live on tickr's server (`data/trades.json`), so every device shows the same ones and go into backups; a change made while the server can't be reached waits on that device and goes through once it's back; holdings entered before trades had dates became one purchase each, dated the day you upgraded, to correct. There is no broker connection, which would need accounts and keys.

**Statement**, folded under Trades, adds up a year or month: every trade in it, what each sale made against the oldest shares held then, the fees paid and the net, with **CSV** to download it. Dividends and interest aren't tracked, so they aren't in it.

## Paper trading

**Paper trading**, the Trade tab's other view, is a practice account that starts with $100,000. It counts in dollars, as the portfolio does, so both take stocks and dollar-priced pairs, not pairs priced in lira or bitcoin. Buy or sell the chart's symbol with market, limit, stop or trailing stop orders, size them by quantity or by a share of your buying power, and add a take-profit and a stop-loss that go in once the order fills, each cancelling the other. A trailing stop follows the best price since it was placed by the distance you set (1% of the price to start with) and fills at the market once the price comes back that far. Positions and resting orders show on the chart, where an order's line can be dragged to a new price, with live profit and loss in the tab; **Close** exits a position at the market and **Reset…** starts over with any amount. There is no leverage: everything held may be worth at most the account's equity, and shorts count against it like longs.

The account lives on tickr's server (`data/paper.json`), so resting orders fill against live prices with every browser closed, like alerts. Fills happen at the first price the server sees past the order's level: a limit at its price or better, a stop at the market once touched. There are no fees or slippage beyond that.

## Layouts and sync

Drag a symbol from the watchlist onto a chart: drop it in the middle to switch that chart, or near an edge to split off a new chart on that side (up to 16 charts, with the layout chosen to match). The layout menu syncs the symbol, interval, date range and crosshair across charts. Save any chart setup (layout, symbols, intervals, indicators and sync options) from the layout menu and switch between as many as you like. The open layout saves itself as you work. Reopening tickr shows your charts at once as you left them, from the browser's own storage, while their newest bars load.

## Finding things

Press `Ctrl+K` (`Cmd+K` on a Mac) for the command palette: one search box for symbols, intervals, chart types, indicators, drawing tools, layouts and app actions. The sidebar's **Chart** tab has two views. **Objects** lists every indicator and drawing on the active chart, to hide, lock, select or remove each one; drag indicators there to reorder them (overlays stack in that order, panes line up in it), or use **Visual order** and **Move pane up/down** in an indicator's menu. **Data window** shows every value under the crosshair.

## Company figures and news

The sidebar's **Info** tab shows what the chart's symbol is and, for US stocks, the company's figures from its SEC filings: market cap, P/E, P/S and P/B at the live price, trailing-twelve-month revenue, earnings, margins and cash flow, revenue and EPS growth over a year, return on equity, dividend yield, beta over the last year against SPY, shares, cash, debt and equity, a quarterly revenue and net income chart, five fiscal years, and links to recent filings. tickr's server fetches them from SEC EDGAR (free, no key) and keeps them for 12 hours. **Market cap, P/E and yield** in a watchlist's menu adds those columns to its stocks, at the live price; on a narrow sidebar Chg and then Div % make room. SEC asks every client for a contact address: set `TICKR_SEC_CONTACT` (otherwise `TICKR_PUSH_CONTACT` is used).

Stock charts mark **E** for each earnings release (from the SEC filing, with that quarter's EPS, revenue and net income on hover), **D** for each dividend's ex-date and **S** for splits (both from Alpaca); turn them off under "Earnings, dividends and splits" in the chart menu. The Info tab's **News** view lists the latest stories about the chart's stock or crypto pair, from Benzinga through Alpaca's free news feed.

## Back up

With tickr's server running, settings, watchlists, layouts, drawings, templates and scripts are the same on every device and browser that opens it: changes go to the server within seconds, and other devices pick them up on their next visit, or straight away when they're in the background (one in use asks before reloading). A new device takes the setup that's already there. To decide yourself when a device's changes go to the others, untick **Auto-save** in the layout menu; **Save** there or `Ctrl+S` sends them, and a dot on the layout button shows changes not saved yet. The choice is per device.

**Back up everything…** in the snapshot menu saves settings, watchlists, layouts, drawings, templates, scripts, trades, the server's alerts, watchlist alerts and the paper trading account to one file. Webhook channels aren't in it. **Restore from backup…** loads it on any browser, and the toast after a restore can undo it. Most of this lives in the browser's storage, so back up before clearing site data.

## US stocks

1. Create a free account at [alpaca.markets](https://alpaca.markets) and generate API keys (paper-trading keys work).
2. In tickr, open symbol search (or any US stock) and choose **Connect US stocks…**, then paste both keys.

tickr checks the keys with Alpaca, saves them to `.env.local` on your computer and turns stocks on immediately. Saving keys is only accepted from the machine running tickr. You can also put `ALPACA_KEY_ID` and `ALPACA_SECRET_KEY` in `.env.local` yourself (see `.env.example`) and restart.

Stock charts show the regular session by default, with bars built from the 9:30 open, and the toolbar shows whether the market is open. The **ETH** button in a chart's bottom-right corner (or "Extended hours" in its right-click menu) adds pre-market and after-hours bars, shaded faintly orange and blue as on TradingView so they stand apart from the regular session. While those bars are hidden, the latest pre-market, after-hours or overnight price still shows as an orange **Pre**, blue **Post** or purple **Overnight** tag on the price scale, with a dotted line across the chart. Overnight trading (8 pm to 4 am New York time, Sunday to Thursday night) happens on Blue Ocean, which the free plan sees 15 minutes late; watchlists mark these prices **PM**, **AH** and **ON**. On Alpaca's free plan, live prices come from IEX, where few single stocks trade outside regular hours; when IEX has nothing newer, the extended-hours price comes from the whole market 15 minutes late and is marked **· 15m**. Times on the axis follow the exchange (New York for stocks, UTC for crypto) by default; pick Local or UTC under "Time zone" in the chart menu.

On Alpaca's free plan, the 30 most important symbols stream tick-by-tick: the chart first, then your watchlist in order. Every other watchlist symbol refreshes about every 2 seconds. Live prices come from the IEX exchange; history covers all exchanges. With Alpaca's paid real-time plan, set `ALPACA_FEED=sip` and everything streams. A ticker that changed hands (SPCX was a SPAC ETF until SpaceX listed under it) charts only the current company: Alpaca's intraday bars and dividends for the earlier security are left out.

## Alerts

Alerts run on tickr's server, so they keep firing with the browser closed. Allow notifications when you create your first alert: the browser then receives a push notification for every fired alert while no tickr window is on screen, and clicking it opens that symbol's chart. Indicator and watchlist alerts check the bars they missed while the server was off or the connection was down, and fire once for the newest hit; a paused alert doesn't report what happened while it was paused. The server must stay running (`npm run dev` or `npm start`). Alerts, the triggered log and push keys are stored in `data/` (set `TICKR_DATA_DIR` to move it). Some push services want a real contact address in `TICKR_PUSH_CONTACT` (e.g. `mailto:you@example.com`). An alert can be given an **Expires** time: from then on it no longer fires and shows as **Expired**; resuming it runs it again without one.

**Watchlist alerts** watch a whole list: pick **Alert on this list…** in a watchlist's ⋯ menu, build a rule as in the screener (any built-in indicator, above, below or crossing a value, the price or another of its lines) and choose a timeframe. The server checks every symbol in the list on each closed bar and fires for those where the rule has just started to hold, into the same log and notifications as other alerts. The alert follows the list as symbols are added or removed.

Alerts can also follow drawings: right-click one and choose **Add alert…**. Lines (trend line, ray, extended line, arrow, horizontal line and ray, a pitchfork's median) alert when price crosses them; channels, rectangles and price ranges when price enters or leaves them, with rectangles and ranges running on to the right as zones; each Fibonacci level, and a long or short position's entry, target and stop, can have an alert of its own. The line's level is measured the way the chart lays out bars, so on stocks it skips nights and weekends just like the line you see, and the alert moves with the drawing when you edit it.

Indicators get alerts too: open an indicator's menu (its legend **⋯** or a right-click) and choose **Add alert on …**. Watch one of its lines, or the price, against a value or another of its lines: RSI above 70, MACD crossing its signal, price crossing EMA 200. Alerts check once per bar close by default (or on every tick) on the chart's interval and hours, and run on the server like every other alert.

Fired alerts can also go to Telegram, Discord, ntfy or any webhook: open the Alerts tab, choose **Send to…** and add a channel, then press **Test**. The server sends them, so they arrive with every browser closed. Channels can only be added or removed on the computer running tickr, since they make the server send requests to the address you enter. Set `TICKR_PUBLIC_URL` to the address you reach tickr at, and each message links to the chart.

On a static deploy without the server, alerts still work while a tickr tab is open.

## Production

```sh
npm run serve        # build, then serve on http://127.0.0.1:8787 (PORT and HOST are configurable); Ctrl+C stops it
```

`npm run dev` keeps its own state in `data-dev/`, so it can run beside this without touching `data/`, but both would fire any alert you create in each. Set `TICKR_DATA_DIR` to point either somewhere else. Don't give two servers one directory: alerts would fire twice.

To open tickr on your phone, share it with your own devices through [Tailscale](https://tailscale.com): run
`tailscale serve --bg --https=8787 8787` once, and tickr is at the `https://….ts.net:8787` address it prints, reachable
only from your tailnet. It takes a port of its own so the machine's plain `.ts.net` address stays free, and other apps
can sit beside it on their own ports. Add that page to the home screen to get alert notifications on iOS. A browser
treats each address as a separate site, so after changing the port, add the page to the home screen again and allow
notifications there; settings, trades and alerts come from the server.

tickr has no login of its own, so who can reach it is who can use it:

- `tailscale serve status` should say **tailnet only**. Knowing the address or your IPs doesn't let anyone else in;
  the `….ts.net` name even appears in public certificate logs, and that's fine.
- What to guard is your Tailscale login (turn on two-factor sign-in) and your devices. Remove a lost one under
  Machines in Tailscale's admin page.
- The address has its own port so other apps can sit beside tickr. Set `TICKR_RELEASES` to `owner/repo` to publish releases somewhere other than your own `tickr-releases`.
- Don't use `tailscale funnel` (it publishes to the whole internet), share the machine or invite others to your
  tailnet, or start tickr with `HOST=0.0.0.0` (that opens it to everyone on your Wi-Fi).

## Sharing with friends

Friends can run tickr on their own computers without the repo. `npm run release patch` (or `minor`, `major`) releases
the next version:

1. bumps the version in `package.json` (0.1.0 → 0.1.1), commits it as "Release 0.1.1" and tags that commit `v0.1.1`;
2. builds downloads for Windows, Mac (Apple silicon and Intel) and Linux, each with its own Node, so there's nothing to
   install; if the build fails, the bump is undone;
3. pushes the commit and tag (through the pre-push checks);
4. publishes the downloads as a release of `<your GitHub user>/tickr-releases`, a public repo it creates the first time.
   The release is a draft until every file is up; if publishing fails, `npm run release publish` tries again.

The release page tells friends how to open tickr and connect US stocks with their own Alpaca keys. Their data, keys and
alerts stay in their user folder (`%LOCALAPPDATA%\tickr`, `~/Library/Application Support/tickr`,
`~/.local/share/tickr`). The app shows its version and commit at the bottom of the chart's menu (right-click the chart),
so for a report of `0.1.1 · 959c97a`, `git checkout v0.1.1` is the code they run.

Installed copies check for a new release every 6 hours and start it the next time they're opened; one that fails to
start falls back to the version before, and one that stops unexpectedly while open is started again. Updates are signed with a key created on the first release at
`~/.config/tickr/release-key.pem`: back it up. A copy only accepts updates signed with it, and the release script
refuses to publish without it. Releases also stay on one major version of Node: a copy can't update to a release built
with a newer one, so the script refuses that too. `npm run release` alone builds the downloads in `release/` to try.
