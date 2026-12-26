# Roadmap

What's parked, what's next, and what's known to be missing. Each item says why it waits, so it can be picked up
without re-deriving the context.

## To do

The next work, in order. What's finished leaves this list; git keeps the history.

1. **Render doesn't fetch.** `portfolioPanel` asks for closes from its redraw, which is why it needs `closesFailed` and `requests`. Load them once, outside render.
2. **One evaluator.** The browser's alert evaluator now covers only seconds of server downtime, since the server catches up. Run it only with no server at all.
3. **One socket class.** OKX and Hyperliquid share 52 identical lines, and OKX still has no dead-socket check.
4. **Delete migrations.** Old settings, portfolio and trade formats, once no install still holds them.

## Next, from TradingView

Compared with TradingView's plans, feature pages and all 2,500 help articles on 2026-12-26. Everything its plans sell
is in tickr but the four below; these are the smaller things its help pages describe and tickr lacks, the most useful
first. Each goes into the web version and the Rust one.

**Charts**

1. Invert the price scale, index it to 100, and lock price to bars.
2. Price-scale lines and labels: high and low on screen, yesterday's close, bid and ask, extended-hours price as is.
3. A + on the price scale at the crosshair: alert, line or order at that price.
4. Table view of the chart's bars with every indicator's value.
5. Notes on a symbol, shown in the Info tab, the watchlist and a list of all notes.
6. Drag the borders between charts in a layout, and maximize one with a double click.
7. Select several drawings on the chart itself; named style templates for drawing tools.
8. Keep the chart's place in time when the interval changes; weekday on the time axis; a symbol watermark; text size of the scales.

**Alerts**

9. Quiet hours: when notifications may come, for each alert or all.
10. Alerts on a new earnings report and on news about a symbol.
11. Presets for an alert's settings.

**Watchlists and screener**

12. A table view of a watchlist: performance over a week to a year, volatility, technical rating, average volume.
13. Movers as lists beside the watchlists: gainers, losers, gaps, unusual volume.
14. Saved screens, and columns of one's own in the screener.
15. Heatmap by sector, for the S&P 500 and a watchlist, colored over a day to a year.

**Options**

16. A strategy builder: any legs from the chain, profit and loss at expiry and before, breakevens, greeks.
17. Max pain for each expiration, on the chart and in **By strike**.
18. A finder: strategies ranked for a price range by a date.

**Portfolio and practice**

19. A trading journal: notes and tags on trades, win rate, average win and loss, by symbol, weekday and tag.
20. Portfolio analysis: beta, Sharpe and Sortino ratios, sectors, dividends received and expected.
21. Paper trading: reverse, close part of a position, add a take profit and stop to one, order presets, commission.

**Companies**

22. Fundamental graphs: any figures of several companies over the years on one chart.
23. Insider trades, from SEC's Form 4 filings.
24. A news page for the whole watchlist.

**Scripts and replay**

25. `log.*` output, a profiler and earlier versions of a script in the editor.
26. Replay every chart of a layout together, and start at a random bar.

Left out on purpose: social features, contests, broker connections, widgets, a marketplace, coins outside Binance,
on-chain statistics (paid vendors), IPO and economic calendars (no free source), bonds.

## Paid-plan features left out

tickr has what TradingView's plans up to Ultimate include (compared 2026-12-15), apart from these:

- **US tick charts:** a day of AAPL's trades takes 62 of Alpaca's 200 calls a minute, and its last 15 minutes are held back. Crypto has them.
- **Upcoming earnings dates:** no free official source. Past ones come from filings.
- **Bond screener:** no free official source.
- **Community, contests, broker accounts and AI credits:** not what tickr is for.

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

- **Upcoming earnings dates:** the calendar lists dividends ahead but earnings only once reported. No official source
  gives the dates ahead for free (checked 2026-12-15: Alpaca's corporate actions have none, SEC filings come with the
  results, and the calendars on offer are commercial vendors').
- **Overnight bars:** Alpaca's free overnight feed serves only the latest trade (checked 2026-10-20: its trades,
  quotes and bars history all reject `feed=overnight`), so the chart can't draw bars for 8 pm to 4 am. Bars sampled
  from that price every few seconds would miss highs, lows and volume, so this waits for a source with real history.

- **Optional server password** (`TICKR_PASSWORD`, a session cookie per browser): designed, not built, while remote
  access is tailnet-only.

## Known gaps

Small follow-ups found along the way.

- **Two trade-sync replay rows fail** (`restore-eats-other-device`, `restore-undoes-late-delete` in `.claude/skills/verify-trade-sync/replay.vtest.ts`), on master before and after the portfolio alert (checked 2026-11-08). They are the accepted-exclusion stories whose tests assert the harm, so either the harm no longer happens or the replay drifted; the other 42 rows pass.
- **An exit in the bar that fills its entry:** an entry filled at a price partway through a bar can't be stopped out by the rest
  of that bar, nor with the bar magnifier by the rest of that smaller bar, only from the next one. TradingView's can.
- **`time_close` on a 1h US chart** runs to the last bar's end, 16:30 rather than 16:00, and a month ending on a weekend
  gets that weekend's date. Before a script's first finished frame it gives the UTC end.
- **`ta.vwap` anchor** follows how published scripts use it; the Pine reference wouldn't load to confirm it (2026-11-01).
- **Untested by machine:** panels other than the portfolio, `main.ts`, and what the portfolio chart draws.
- **Slowest bundled scripts:** on 20,000 random bars, Cipher B takes ~1.1 s, Divergences ~870 ms and Ranked S/R ~650 ms
  (2026-10-31). 37 of the 45 bundled then stayed under 200 ms, and a tick costs under 0.3 ms on all of them. They run off the main
  thread, so the chart stays responsive, and a default chart of 1,000 bars takes about a twentieth of that.
