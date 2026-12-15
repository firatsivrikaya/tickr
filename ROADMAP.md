# Roadmap

What's parked, what's next, and what's known to be missing. Each item says why it waits, so it can be picked up
without re-deriving the context.

## To do

The next work, in order. What's finished leaves this list; git keeps the history.

1. **Render doesn't fetch.** `portfolioPanel` asks for closes from its redraw, which is why it needs `closesFailed` and `requests`. Load them once, outside render.
2. **One evaluator.** The browser's alert evaluator now covers only seconds of server downtime, since the server catches up. Run it only with no server at all.
3. **One socket class.** OKX and Hyperliquid share 52 identical lines, and OKX still has no dead-socket check.
4. **Delete migrations.** Old settings, portfolio and trade formats, once no install still holds them.

## Paid-plan features to match

What TradingView's plans up to Ultimate include and tickr doesn't, from its plan comparison and tickr's code
(2026-12-15). A finished row leaves the table.

| Feature | Source or approach |
|---|---|
| Multi-condition alerts | Several conditions on one symbol that must all hold |
| Alerts on financial metrics | P/E, market cap and the like, from the filings already read |
| Indicators on indicators | An indicator's source can be another indicator's line |
| Auto chart patterns | Head and shoulders, double tops, triangles, wedges, flags, found from pivots |
| Options: chain, expected move, volume profile | Alpaca's free indicative feed |
| Yield curves | The US Treasury's daily par yield CSV |
| Bar magnifier and deep backtesting | Intrabar fills; a strategy run over a chosen date range |
| Strategy report as XLSX | Beside the CSV |
| Trading in bar replay | Practice orders filled by the replayed bars |
| Watchlist import and export, columns, sorting | A text file of symbols |
| Screener: export, chart view, script rules | Pine Screener's equivalent runs a script over a list |
| Earnings and dividend calendar | Dividends from Alpaca; earnings dates only where an official source has them |
| Several portfolios | Trades grouped by portfolio |
| Drawing groups | Nested folders in Objects |
| Dividend-adjusted charts | Alpaca's `adjustment=all` |
| Tick intervals | Bars of N trades |
| Depth-of-market ladder | Binance's book, placing paper orders |
| MCP server | Reads charts, watchlists and alerts for an AI client on the same machine |

Left out: community and contests, broker accounts, AI credits, and the bond screener, which has no free official source.

## Parked

Decided to do later, for the reason given.

| Item | Why it waits | Notes |
|---|---|---|
| Trade import | Parked 2026-11-08: needs a real Midas export to build the parser against; none is at hand | A broker's CSV with a preview and duplicates skipped by date, symbol, side, quantity and price |
| Economic calendar | Wanted like Investing.com's: Actual, Forecast and Previous for every country | Forecasts are analysts' consensus, sold by paid vendors. US release dates (BLS, BEA, Fed) with Actual and Previous are free; a dates-only version was built and dropped on 2026-10-25 as not useful |
| More crypto exchanges | Binance covers most pairs | Coinbase, Bybit behind the existing `DataFeed` (OKX is in, as Binance's backup) |
| Korean and Japanese stocks | Only reachable through perps for now | Same approach as the index perps |
| Live or intraday BIST | No free source without an account (checked 2026-10-24) | Borsa Istanbul licenses live and delayed feeds; Yahoo's `.IS` quotes are unofficial and rate-limited. BIST 100 is charted daily instead, in lira and in dollars |
| Paid US data | Staying on Alpaca free (decided 2026-10-18) | IEX live prices; 30 streamed symbols, the rest poll every second |

## Candidates

Not started and not yet prioritised.

- **Overnight bars:** Alpaca's free overnight feed serves only the latest trade (checked 2026-10-20: its trades,
  quotes and bars history all reject `feed=overnight`), so the chart can't draw bars for 8 pm to 4 am. Bars sampled
  from that price every few seconds would miss highs, lows and volume, so this waits for a source with real history.

- **Optional server password** (`TICKR_PASSWORD`, a session cookie per browser): designed, not built, while remote
  access is tailnet-only.

## Known gaps

Small follow-ups found along the way.

- **Two trade-sync replay rows fail** (`restore-eats-other-device`, `restore-undoes-late-delete` in `.claude/skills/verify-trade-sync/replay.vtest.ts`), on master before and after the portfolio alert (checked 2026-11-08). They are the accepted-exclusion stories whose tests assert the harm, so either the harm no longer happens or the replay drifted; the other 42 rows pass.
- **`time_close` on a 1h US chart** runs to the last bar's end, 16:30 rather than 16:00, and a month ending on a weekend
  gets that weekend's date. Before a script's first finished frame it gives the UTC end.
- **`ta.vwap` anchor** follows how published scripts use it; the Pine reference wouldn't load to confirm it (2026-11-01).
- **Untested by machine:** panels other than the portfolio, `main.ts`, and what the portfolio chart draws.
- **Slowest bundled scripts:** on 20,000 random bars, Cipher B takes ~1.1 s, Divergences ~870 ms and Ranked S/R ~650 ms
  (2026-10-31). 37 of the 45 stay under 200 ms, and a tick costs under 0.3 ms on all of them. They run off the main
  thread, so the chart stays responsive, and a default chart of 1,000 bars takes about a twentieth of that.
