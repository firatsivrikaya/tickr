# tickr

A fast, self-hosted charting app with its own Canvas 2D chart engine, 50+ streaming indicators, drawings, multiple watchlists, crypto and US stocks. No runtime dependencies and nothing from TradingView.

## Run

```sh
npm install
npm run dev          # http://localhost:5173
```

Crypto (Binance) works with no setup.

## Intervals

Any interval works: type a number on the chart (`5`, `45m`, `90s`, `4h`, `1D`, `2W`, `3M`) or pick one from the interval menu. Intervals the data source doesn't offer are built from the largest one it does, both for history and live, so a 45-minute chart is made from 15-minute bars and a 2-day chart from daily bars. Seconds intervals are crypto-only. Right-click an interval in the toolbar, or use the menu, to add or remove it from the toolbar. Press `?` for all keyboard shortcuts.

## Watchlists

All watchlists are stacked in the sidebar as collapsible sections. Drag a list by its header to reorder lists. Drag a symbol to another list to move it (hold Ctrl or Alt to copy), drag within a list to reorder, or onto a chart to open or split it. Collapsed lists don't stream live prices.

## Scripts

tickr runs Pine Script–compatible indicators with its own engine, written from scratch with no dependencies and nothing from TradingView. Open **Indicators → New script…**, paste an open-licensed community indicator (Pine v4–v6) or write your own, and add it to the chart. The editor checks the script as you type, points at the line of any problem, and shows the licence it finds in the header: only use scripts whose licence lets you, such as MPL-2.0, and keep their notice. Supported: the core language (variables, `var`, history `x[1]`, `if`/`for`/`while`/`switch`, user functions, arrays), about 50 `ta.*` functions, `math`, `str`, `color`, every `input.*`, and `plot`/`plotshape`/`hline`/`fill`. Other symbols or timeframes (`request.security`), strategies, and drawings or tables are not supported; the editor says so.

## Finding things

Press `Ctrl+K` (`Cmd+K` on a Mac) for the command palette: one search box for symbols, intervals, chart types, indicators, drawing tools, layouts and app actions. The sidebar's **Objects** tab lists every indicator and drawing on the chart, to hide, lock, select or remove each one, and the **Data** tab shows every value under the crosshair.

## Back up

**Back up everything…** in the snapshot menu saves settings, watchlists, layouts, drawings, templates, scripts and the server's alerts to one file; **Restore from backup…** loads it on any browser, and the toast after a restore can undo it. Most of this lives in the browser's storage, so back up before clearing site data.

## Layouts and templates

Drag a symbol from the watchlist onto a chart: drop it in the middle to switch that chart, or near an edge to split off a new chart on that side (up to 16 charts, with the layout chosen to match). Save any chart setup (layout, symbols, intervals, indicators, sync options: symbol, interval, date range and crosshair) from the layout menu and switch between as many as you like. The open layout saves itself as you work. Indicator sets can be saved as templates in the Indicators dialog and applied to any chart in one click.

## US stocks

1. Create a free account at [alpaca.markets](https://alpaca.markets) and generate API keys (paper-trading keys work).
2. In tickr, open symbol search (or any US stock) and choose **Connect US stocks…**, then paste both keys.

tickr checks the keys with Alpaca, saves them to `.env.local` on your computer and turns stocks on immediately. Saving keys is only accepted from the machine running tickr. You can also put `ALPACA_KEY_ID` and `ALPACA_SECRET_KEY` in `.env.local` yourself (see `.env.example`) and restart.

Stock charts show the regular session by default, with bars built from the 9:30 open, and the toolbar shows whether the market is open. The **ETH** button in a chart's bottom-right corner (or "Extended hours" in its right-click menu) adds pre-market and after-hours bars, shaded so they stand apart from the regular session. Times on the axis follow the exchange (New York for stocks, UTC for crypto) by default; pick Local or UTC under "Time zone" in the chart menu.

On Alpaca's free plan, the 30 most important symbols stream tick-by-tick: the chart first, then your watchlist in order. Every other watchlist symbol refreshes about every 2 seconds. Live prices come from the IEX exchange; history covers all exchanges. With Alpaca's paid real-time plan, set `ALPACA_FEED=sip` and everything streams.

## Alerts

Alerts run on tickr's server, so they keep firing with the browser closed. Allow notifications when you create your first alert: the browser then receives a push notification for every fired alert, and clicking it opens that symbol's chart. The server must stay running (`npm run dev` or `npm start`). Alerts, the triggered log and push keys are stored in `data/` (set `TICKR_DATA_DIR` to move it). Some push services want a real contact address in `TICKR_PUSH_CONTACT` (e.g. `mailto:you@example.com`).

Alerts can also follow drawings: right-click a trend line, ray, extended line, arrow or parallel channel and choose **Add alert…** to be notified when price crosses the line, or enters or leaves the channel. The line's level is measured the way the chart lays out bars, so on stocks it skips nights and weekends just like the line you see, and the alert moves with the drawing when you edit it.

Indicators get alerts too: open an indicator's menu (its legend **⋯** or a right-click) and choose **Add alert on …**. Watch one of its lines, or the price, against a value or another of its lines: RSI above 70, MACD crossing its signal, price crossing EMA 200. Alerts check once per bar close by default (or on every tick) on the chart's interval and hours, and run on the server like every other alert.

Fired alerts can also go to Telegram, Discord, ntfy or any webhook: open the Alerts tab, choose **Send to…** and add a channel, then press **Test**. The server sends them, so they arrive with every browser closed. Channels can only be added or removed on the computer running tickr, since they make the server send requests to the address you enter. Set `TICKR_PUBLIC_URL` to the address you reach tickr at, and each message links to the chart.

On a static deploy without the server, alerts still work while a tickr tab is open.

## Production

```sh
npm run build
npm start            # http://127.0.0.1:8787 (PORT and HOST are configurable)
```
