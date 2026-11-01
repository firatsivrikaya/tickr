# Roadmap

What's parked, what's next, and what's known to be missing. Each item says why it waits, so it can be picked up
without re-deriving the context.

## To do

Agreed next steps, in order. Tick them off here as they land.

- [x] **Measure the cold start** (2026-10-22, production build, fresh browser). First candles paint at ~470 ms on this
  machine and ~800 ms with a 4× slower CPU and 40 ms latency; ~390 ms of it is Binance answering (its ~280 ms server
  time doesn't change with the number of bars). Preconnecting to Binance and starting the request earlier gained
  nothing measurable.
- [x] **Reopen instantly:** the open charts are saved to IndexedDB and paint from there on the next visit (~85 ms, or
  ~430 ms instead of ~710 ms at 4× CPU), then catch up from the network.
- [x] **Startup bundle:** 95.8 → 94.8 KB. The order book heatmap and liquidation bubbles load when turned on, and
  the anchored VWAP and text editor moved into the drawing chunk. What's left is the chart engine (22 KB), main.ts
  (18 KB) and the indicator catalog (11 KB, in use as soon as a chart has an indicator); splitting those would be a
  large refactor for ~10–30 ms on a slow laptop, so it waits until the budget is needed.
- [x] **Symbol switches:** a warmed-up watchlist symbol or a revisited chart paints in 15–60 ms. Interval switches
  took ~300 ms (one Binance request); the warm-up now fetches the active chart's favourite intervals first, nearest
  first, so they paint in ~20 ms too. A US stock not yet warmed up waits ~600 ms on Alpaca's first answer.
- [x] **Simplify** (audit, 2026-10-22), one step at a time:
  - [x] Server caches: one `PromiseCache` for the ones in `alpaca.ts` and `fundamentals.ts`. Perp history (limit-aware)
    and FRED (serves the last copy when FRED is down) keep their own.
  - [x] Lazy loading: only the UI panels (through `lazy()`), the Pine engine and the bundled scripts load later; the
    chart renderers, kernels, feeds and the rest are in the startup bundle (95 → 115 KB). Same time to first request
    (328 ms at 4× CPU), reopen with 10 indicators 522 → 496 ms.
  - [x] `DataFeed`: the extras (screener, footprint, book, liquidations, funding, news, events, derivatives) are
    `MarketExtras`, which `CompositeFeed` asks Binance and the stocks feed for directly; wrappers no longer forward them.
  - [x] Chart data path: `ChartData` (`src/data/chartData.ts`) owns memory, storage, freshness, retries and
    prefetching, with tests; only bars the source confirmed are held or saved as current. Reopen with 10 indicators
    484 ms at 4× CPU, switches 9–16 ms.
  - [-] `pane.ts` overlay streams: dropped. Only three share a key-and-stop pair, each clearing and restarting
    differently, so a helper would move code rather than remove it.
  - [-] Pane events instead of the callback relay: dropped. The relay is ~20 explicit, typed lines.
  - [x] Split `main.ts` (2.7k lines) and `Chart.ts` (4.3k). `main.ts` came down to 2.1k (2.4k by 2026-10-31): the drawing rail
    (`ui/drawingTools.ts`), sidebar (`ui/sidebar.ts`), chart grid (`paneGrid.ts`) and alerts (`alertCenter.ts`) are
    out. `Chart.ts` came down to 3.7k (4.3k by 2026-10-31): indicator plots (`studyRender.ts`) are out, same pixels and frame time. What stays is
    wiring: the context menus tie ~25 features together, and the drawing list and undo are reached through a dozen
    public chart methods, so moving either would add indirection rather than remove code.
  - [-] `localStorage` only through `read`/`write` (`storage.ts`): true of single values. Backup and settings sync work on the whole store, so they take it directly; a browser that blocks storage outright still stops `main.ts` at the sync's start.
  - [-] Server imports from `src/` into `shared/`: dropped. The server runs the browser's data, indicator, Pine and
    alert code on purpose, and its typecheck (no DOM types) keeps that code DOM-free.
  - [x] Exports used only in their own file: values made private, and two unused helpers removed. Option and shape
    types of exported classes stay exported, as part of their module's interface.
- [x] **TradingView parity** (compared with TradingView's help center lists, 2026-10-22):
  - [x] Chart types: volume candles, high-low, line with markers, step line, HLC area, columns and TPO (30-minute
    blocks, automatic row size, 70% value area and initial balance, as TradingView's help describes them).
  - [-] Session volume profile as a chart type: the SVP indicator draws the same profiles over any chart type.
  - [x] Drawing tools on one point-list engine (`src/chart/shapes.ts`): 63 more, from the info line to Elliott
    waves, bars pattern, ghost feed, comments, tables, images and emoji icons, with TradingView's sections in the rail
    menus; the dot, arrow and demonstration cursors, the zoom tool and an eraser.
  - [-] Inside pitchfork: TradingView's help gives it the modified Schiff's origin, so it would be a duplicate.
  - [-] X posts: would load posts from X at runtime, a third-party service.
- [x] **Missing built-ins:** Percentage Volume Oscillator (TradingView's current Volume Oscillator), Williams Alligator, Williams Fractals, Klinger Oscillator, Know Sure Thing.
- [x] **Holidays** on the index, commodity and forex trackers: futures close on New Year’s Day, Good Friday and Christmas and early (13:00, or 13:15 after Thanksgiving and on Christmas Eve) on the other US holidays, worked out from the date rules; forex closes on Christmas and New Year’s Day. CME settles exact early-close times per product a few weeks ahead, so these are its usual pattern.
- [x] **Hull MA:** TradingView truncates the fractional lengths (`int()`, not `round()`, matches its built-in exactly, per [72s' Adaptive HMA](https://www.tradingview.com/script/ls42zPSE-72s-Adaptive-Hull-Moving-Average/)), as tickr's `Hma` does.
- [x] **Pine:** `matrix.*` (eigen for symmetric matrices only), and libraries: a saved `library()` script is what `import` resolves to by name, and is carried in the importing script's source to the worker and the server. tickr never fetches a library.

- [x] **Mobile** (an iPhone-sized screen, 2026-10-22: the price scale takes ~20% of the width, two oscillator panes
  ~40% of the height, desktop font sizes, ~2 days of hourly bars in view):
  - [x] Thinner indicator panes below 600 px wide (13% of the height each, at most 110 px, from 20% and 160 px):
    two oscillators take ~26% of an iPhone's chart instead of ~40%. The price scale's padding is 12 px there.
  - [x] Price scale on phones: 11 px labels, headroom for a 10% move instead of 50%, tighter padding: 59 px wide
    for BTC instead of 73. Tick labels everywhere now stay clear of the price tag's countdown line too.
  - [x] Resize panes by dragging the border between them, by mouse or finger (desktop too). Each pane keeps its
    share of the chart's height on its indicator, so it's saved and synced; panes stay at least 40 px and price at
    least a quarter. "Reset to defaults" on the indicator resets its size.
  - [x] Compact legend on phones: an overlay's row is its name, with its values while the crosshair is out; rows sit
    on a backing and stop short of the price scale. On touch, tapping a row opens its menu instead of revealing buttons
    that widened it over the chart (to 427 px on a 390 px screen). With EMA, BB and VWAP the rows are ~55 px wide,
    from 117–236 px.
  - [x] Indicators dialog: choices (Source, MA types) are menus and switches checkboxes, where every input was a
    number box showing "0" (on every screen size). On phones the "On chart" list is one 44 px row per indicator, so the
    catalog is in reach; settings are a tap away on the legend row.
  - [x] Touch checked (iPhone emulation, 2026-10-22): pinch zoom, one-finger pan, long-press crosshair, double-tap
    reset and drawing by finger all work.
  - [x] Menus as bottom sheets on phones, a submenu as a sheet over its parent with Back. "…" is 8 rows, from 33
    (chart types and export under one row each); the long-press menu is what's under the finger plus "Chart
    settings ›", 5 rows on a price, from 29. Desktop menus are unchanged.
  - [x] Touch modes on phones: a chip names the drawing tool waiting for the chart, with Cancel; each new drawing
    offers Undo for a few seconds. The crosshair already stays after a long-press that moved (a still one opens the
    menu, as a right-click).
  - [x] Phones on their side count as phones (touch and under 500 px tall): compact legend, thin indicator panes and
    sheet menus there too.
  - [x] Phones on their side (touch, under 500 px tall) get the phone toolbar and panel sheet; an iPhone's 844 px used
    to get the desktop toolbar, scrolling sideways.
  - [x] Optional "Draw above the finger" (touch screens, in the chart's settings menu): a drawing's points land 48 px
    above the finger, with the crosshair showing where. Off by default; dragging a drawing's handle stays exact.
  - [x] iOS details: edge to edge (`viewport-fit=cover`) with the content kept in the safe area (checked with a
    59/34 px inset override), form fields at 16 px on touch so iOS doesn't zoom the page on focus, no rubber-band
    scrolling, auto/log/% buttons 32–35×26 px on touch (from 17–29×17; the time axis row is 28 px).
  - [x] Bottom tabs on phones held upright: Chart, Watchlist, Alerts, Trade, and More for the other panels (the one
    used last). They replace the toolbar's panel button and the sheet's close button.
- [x] **Portfolio** (2026-10-23): real holdings entered by hand as purchases and sales of any symbol, kept per symbol as
  quantity and average cost, in the Trade tab next to paper trading. Live value, gain, today's change and allocation, and a Holding line at the average
  cost on the chart. Kept with the settings, so sync and backups carry it. No purchase dates or lots: a broker's
  average cost is what the gain needs, and lots can follow if tax views are wanted.
- [x] **Portfolio trades with dates** (2026-10-25): trades replace per-symbol holdings, each with its day, editable and
  deletable; a value-over-time chart against the money put in (1M to All); the symbol is typed into the form with
  suggestions under it instead of the full search dialog.
- [x] **VIX, DXY and USD/KRW** (2026-10-25), daily, as Hyperliquid delisted its perps for them: VIX from Cboe's own
  bars since 1990 and its delayed quote; DXY by ICE's formula and USD/KRW from the ECB's reference rates since 1999.
  KOSPI 200 in dollars is the spread `KS200*1000/USDKRW`. No free source has KOSPI composite, KOSDAQ or TOPIX.
- [x] **Binance backup on OKX** (2026-10-25): spot charts, watchlist prices, alerts and paper trading move to OKX when
  Binance refuses this client or fails for 30 s, under the same symbols and marked "Live via OKX", and back when it
  answers. Charts reload on each switch, and OKX's bars aren't cached. Perpetuals and Binance's extras wait for it.
- [x] **Crisp candles on scaled displays** (2026-10-25): candles and hollow candles are drawn on the screen's own
  pixels. At 150% scaling, blended (blurred) candle pixels fell from 30.5% to 1.5% (3.5% at 125%; 0% at 100% and
  200%, as before). Same frame cost: ~0.4 ms mean, 1.0 ms p90 on crosshair moves.
- [x] **Speed audit** (2026-10-25), measured before and after: portfolio chart 3.7 → ~0.4 s (one batched request);
  the watchlist warm-up in one request instead of 15; script intrabars 7.5 → 1.5 s; a strategy's tick 9.8 → 0.02 ms;
  crosshair 0.8 → 0.4 ms; first indicator dialog open on a slow link 187 → 22–46 ms; the calendar and the watchlist's
  last prices shown from storage; daily series answered from a copy under a day old.

## Parked

Decided to do later, for the reason given.

| Item | Why it waits | Notes |
|---|---|---|
| Economic calendar | Wanted like Investing.com's: Actual, Forecast and Previous for every country | Forecasts are analysts' consensus, sold by paid vendors. US release dates (BLS, BEA, Fed) with Actual and Previous are free; a dates-only version was built and dropped on 2026-10-25 as not useful |
| Order book / depth view | Crypto only; Binance depth stream is free | Side panel or a heatmap overlay |
| More crypto exchanges | Binance covers most pairs | Coinbase, Bybit, OKX behind the existing `DataFeed` |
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
