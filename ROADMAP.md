# Roadmap

What's parked, what's next, and what's known to be missing. Each item says why it waits, so it can be picked up
without re-deriving the context.

## To do

The next work, in order. What's finished leaves this list; git keeps the history.

1. **Where state lives.** About 38 `localStorage` keys in 17 files, and one character in the key decides whether a key syncs. A symbol switch on a phone rewrites `settings.json` and prompts other devices. One table of keys (device, synced, cache), read by sync and backup, ends that.
2. **Trade import.** Trades are typed in by hand. Import a broker's CSV, starting with Midas, with a preview and duplicates skipped by date, symbol, side, quantity and price.
3. **Alert on the portfolio.** Tell me when the day's loss passes an amount, or a holding moves past a percentage. The server already knows prices and trades.
4. **Benchmark on the portfolio chart.** The same money in the Nasdaq 100 or S&P 500, as a line. Answers whether stock picking is beating the index.
5. **Health page.** When each alert last checked, Alpaca calls used, last FRED copy, disk writes failed. A server left running alone needs one place to look.
6. **Startup size.** 148 of 150 KB. Loading `shapes` and `drawingRender` on the first drawing saves about 11 KB.
7. **Render doesn't fetch.** `portfolioPanel` asks for closes from its redraw, which is why it needs `closesFailed` and `requests`. Load them once, outside render.
8. **One evaluator.** The browser's alert evaluator now covers only seconds of server downtime, since the server catches up. Run it only with no server at all.
9. **One socket class.** OKX and Hyperliquid share 52 identical lines, and OKX still has no dead-socket check.
10. **Delete migrations.** Old settings, portfolio and trade formats, once no install still holds them.

## Parked

Decided to do later, for the reason given.

| Item | Why it waits | Notes |
|---|---|---|
| Economic calendar | Wanted like Investing.com's: Actual, Forecast and Previous for every country | Forecasts are analysts' consensus, sold by paid vendors. US release dates (BLS, BEA, Fed) with Actual and Previous are free; a dates-only version was built and dropped on 2026-10-25 as not useful |
| More crypto exchanges | Binance covers most pairs | Coinbase, Bybit behind the existing `DataFeed` (OKX is in, as Binance's backup) |
| Korean and Japanese stocks | Only reachable through perps for now | Same approach as the index perps |
| Live or intraday BIST | No free source without an account (checked 2026-10-24) | Borsa Istanbul licenses live and delayed feeds; Yahoo's `.IS` quotes are unofficial and rate-limited. BIST 100 is charted daily instead, in lira and in dollars |
| Paid US data | Staying on Alpaca free (decided 2026-10-18) | IEX live prices; 30 streamed symbols, the rest poll every 2 s |

## Candidates

Not started and not yet prioritised.

- **Overnight bars:** Alpaca's free overnight feed serves only the latest trade (checked 2026-10-20: its trades,
  quotes and bars history all reject `feed=overnight`), so the chart can't draw bars for 8 pm to 4 am. Bars sampled
  from that price every few seconds would miss highs, lows and volume, so this waits for a source with real history.

- **Optional server password** (`TICKR_PASSWORD`, a session cookie per browser): designed, not built, while remote
  access is tailnet-only.

## Known gaps

Small follow-ups found along the way.

- **`time_close` on a 1h US chart** runs to the last bar's end, 16:30 rather than 16:00, and a month ending on a weekend
  gets that weekend's date. Before a script's first finished frame it gives the UTC end.
- **`ta.vwap` anchor** follows how published scripts use it; the Pine reference wouldn't load to confirm it (2026-11-01).
- **Untested by machine:** panels other than the portfolio, `main.ts`, and what the portfolio chart draws.
- **Slowest bundled scripts:** on 20,000 random bars, Cipher B takes ~1.1 s, Divergences ~870 ms and Ranked S/R ~650 ms
  (2026-10-31). 37 of the 45 stay under 200 ms, and a tick costs under 0.3 ms on all of them. They run off the main
  thread, so the chart stays responsive, and a default chart of 1,000 bars takes about a twentieth of that.
