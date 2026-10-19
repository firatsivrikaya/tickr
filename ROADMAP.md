# Roadmap

What's parked, what's next, and what's known to be missing. Each item says why it waits, so it can be picked up
without re-deriving the context.

## Parked

Decided to do later, for the reason given.

| Item | Why it waits | Notes |
|---|---|---|
| Paper trading | Needs a decision: server (fills 24/7, like alerts) or browser only (fills only while open) | $100k virtual account; market, limit and stop orders; stop-loss and take-profit; positions and orders on the chart; a sidebar tab with balance, P/L and history |
| Pine engine in a Web Worker | Large; only one script is slow today | Nadaraya-Watson costs about 58 ms per live tick, more than a frame. A worker takes script work off the main thread |
| Load the Pine engine and community scripts only when used | Doesn't count against the 100 KB budget, but downloads at startup | About 77 KB gzipped (`pine` + `bundled` chunks) loads even when no chart uses a script |
| 1 px hairlines when zoomed far out | Cosmetic; needs a measurement first | Thin candles and wicks blur when bars are under 2 px wide |
| Alerts on the newer drawing tools | Each tool needs its own level rule | Works today on trend line, ray, extended line, arrow and parallel channel. Not yet on horizontal ray, pitchfork, fib levels or rectangle edges |
| More chart types | Lower demand than the above | Range bars, line break, Kagi, Point & Figure. Renko exists |
| Symbol info panel | Needs a fundamentals source | SEC EDGAR (free, no key) for US stocks: sector, market cap, earnings dates |
| Economic calendar | Needs a free source that allows reuse | FRED release dates cover US data only |
| Order book / depth view | Crypto only; Binance depth stream is free | Side panel or a heatmap overlay |
| More crypto exchanges | Binance covers most pairs | Coinbase, Bybit, OKX behind the existing `DataFeed` |
| Korean and Japanese stocks | Only reachable through perps for now | Same approach as the index perps |
| Paid US data | Staying on Alpaca free (decided 2026-10-18) | IEX live prices; 30 streamed symbols, the rest poll every 2 s |

## Candidates

Not started and not yet prioritised. Each is checked against the code as of this writing: none of these exist.

- **Interval and time-range sync across charts.** Only symbol and crosshair sync exist.
- **Installable app.** A web manifest so tickr installs like a desktop or phone app. The service worker is already there for push.
- **Data window.** A panel with every indicator value under the crosshair, instead of only the legend.
- **Alert delivery to other apps.** Webhook, Telegram, Discord or ntfy, sent from the server alongside Web Push.
- **Back up and restore.** Export and import watchlists, layouts, drawings, templates and scripts as one file, since
  most of it lives in the browser's storage.
- **Indicators on another timeframe.** A timeframe input on built-in indicators (a 4h RSI on a 15m chart). Pine scripts
  can already do this for the chart's own symbol with `request.security`.
- **Screener filters on indicators.** RSI below 30, price above EMA 200, and so on.
- **Command palette.** One search box for symbols, indicators, tools and settings.

## Known gaps

Small follow-ups found along the way.

- **README:** the Scripts section is out of date. It says strategies, drawings and tables are unsupported, but they
  work now.
- **Object tree:** two drawings of the same kind look alike ("Trend line", "Trend line"). Only prices and text show as
  detail.
- **Callout:** the text editor shows plain text while typing, not the bubble.
