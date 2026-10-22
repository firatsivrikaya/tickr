# Technical reference

Subsystem by subsystem, what each part does, how, and what to keep true when changing it. The big picture is in
[architecture.md](architecture.md).

## Chart engine (`src/chart/`)

**Rendering.** Each chart has two stacked canvases.
- **Main canvas:** bars, indicators, drawings and scales.
- **Overlay:** the crosshair, the zoom box and drag previews, so moving the mouse never repaints the bars.

Changes call `invalidate()`, which schedules one `requestAnimationFrame` render. `render()` is called directly only on
resize, where the canvas is cleared and has to repaint at once.

**Hot-path rules.**
- No arrays or objects allocated per bar inside `render()` or its helpers.
- One `fillStyle` per colour pass: up bars together, then down bars.
- Number formatters are reused per precision, because `toLocaleString` was the crosshair's main cost.

Pan with candles costs about 1.1 ms of script time per step. TPO adds about 0.1–0.2 ms.

| File | Role |
|---|---|
| `Chart.ts` | State (bars, view, tool), render loop, mouse, touch and keyboard input, chart types, context menus' hooks |
| `scales.ts`, `transforms.ts` | Time and price scales; linear, log and percent modes |
| `studyRender.ts` | Indicator plots: lines, histograms, areas, fills, markers, levels, rays |
| `scriptRender.ts` | Lines, labels, boxes and tables drawn by Pine scripts |
| `drawings.ts` | Drawing model (time/price points), kinds, styles, moving and copying |
| `drawingRender.ts`, `shapes.ts` | Rendering and hit-testing of every drawing tool; `shapes.ts` is the point-list engine most tools share. Both load on first use |
| `priceBars.ts`, `renko.ts`, `tpo.ts`, `footprint.ts` | Chart types built from price movement or order flow: Renko, Kagi, point & figure, line break, range, TPO, footprint |
| `legend.ts`, `format.ts`, `theme.ts`, `fonts.ts`, `timeZone.ts` | Legend, number and time formatting, light and dark themes, axis time zones |
| `bookHeat.ts`, `liquidations.ts`, `avwap.ts`, `compare.ts` | Order-book heatmap, liquidation bubbles, anchored VWAP, comparison overlays |

**Chart types.**
- Time-based: candles, bars, hollow, Heikin Ashi, volume candles, line, line with markers, step line, area, HLC area,
  baseline, columns, high-low.
- Price-built: Renko, Kagi, point & figure, line break, range.
- Order-flow and market profile: footprint, TPO.

Price-built types turn the feed's candles into their own bars as a stream, the way indicators work: a closed candle
appends the bars it completed, and the forming one is previewed without changing state.

**Drawings.**
- Every tool stores points as `(time, price)`.
- Tools with fixed-size geometry, such as the fixed Gann square, compute it in pixels at render time.
- Text notes, tables and images keep their content inside the drawing. Images are shrunk to 640 px and stored as WebP.
- Hit-testing works per kind and returns `body` or a handle (`p1`, `p2`…).

## Data layer (`src/data/`)

**Providers.**

| Market | Feed | Source | Live |
|---|---|---|---|
| Crypto spot and perpetuals | `binance.ts`, `binanceStreams.ts` | Binance REST, keyless | Binance WebSocket, batched subscriptions (≤1024 streams per connection, ≤5 messages/s) |
| US stocks and ETFs | `stocks.ts` | tickr server → Alpaca (IEX on the free plan) | Server SSE: trades from the hub, 30 streamed symbols, the rest polled every 2 s |
| Indices, commodities, forex | `indexFeed.ts`, `hyperliquid.ts`, `indexClient.ts` | Hyperliquid perpetuals through the server, with FRED daily history before them | Server SSE (one upstream connection for every tab and for alerts) |
| Rates and macro | `fred.ts` | FRED, daily or monthly | Re-checked on FRED's publication schedule |
| Formulas (`BTCUSDT/ETHUSDT`, `GOLD*2-SILVER`) | `spread.ts`, `spreadFormula.ts` | Other symbols through the composite feed | Combined from the legs' live bars |

**Resampling** (`resample.ts`). A `FeedProfile` gives each provider's native intervals, calendar, time zone and page
size, and optionally the market hours of what a 24/7 perpetual stands in for. From that the feed:
- builds any interval from the nearest native one,
- cuts regular-hours bars from the 09:30 open (`regularHours.ts`),
- for trackers, keeps only bars inside the real market's sessions (`marketSessions.ts`).

**Market sessions** (`marketSessions.ts`).
- **Hours:** futures trade 18:00–17:00 New York and forex 17:00–17:00, Sunday to Friday; Brent 20:00–18:00.
- **Holidays:** worked out from the date rules (nth weekday, observed dates, Easter for Good Friday). Futures close on
  New Year's Day, Good Friday and Christmas, and early on the other US federal holidays. Forex closes on Christmas and
  New Year's Day.
- **Dating:** a daily bar is one session, dated by its close.

**Caching** (`chartData.ts`, `candleCache.ts`, `savedCharts.ts`).
- Memory holds charts seen or prefetched on this visit.
- IndexedDB holds the charts open at the last visit, for an instant reopen.
- Only bars the source confirmed on this visit are kept or saved as current.
- Stale responses are ignored through load tokens.

**Server stream** (`serverStream.ts`).
- Each tab opens one `EventSource`, carrying alerts, stock trades and quotes, index bars and the paper account.
- Interests are reference-counted, and the stream reconnects with the new set after a short batching delay.
- Failures back off and recover on their own.

## Indicators (`src/indicators/`)

- **`kernels.ts`:** the streaming building blocks: SMA, EMA, RMA, WMA, HMA, stdev, true range and ATR,
  highest/lowest, lag, sum, pivots, fractals, DMI, SuperTrend, SAR, and more. Each has `step(x, commit)`. `Window` is
  the shared ring buffer.
- **`registry.ts`:** the catalog of 66 built-ins in seven groups (moving averages, trend and bands, momentum, volume,
  volatility, levels and signals, derivatives). Defaults and colours follow TradingView's built-ins, and the shared
  inputs (source, smoothing, offset) are added by `withCommonInputs`.
- **`runner.ts`:** `StudyRunner` commits closed bars and previews the forming one. Large histories are computed in
  slices, so a 20,000-bar recompute never blocks a frame.
- **`workerRunner.ts`:** the same interface for Pine scripts, backed by one shared worker. Bars cross the boundary as
  flat six-number arrays.
- **`timeframe.ts`:** built-ins computed on a longer timeframe than the chart's.
- **`profile.ts`, `patterns.ts`, `zigzag.ts`:** volume profiles, TA-Lib candlestick patterns, and TradingView's Zig
  Zag (ported, MPL-2.0).
- **`rules.ts`:** the conditions alerts and the screener evaluate on indicator outputs.

**Testing indicators.**
- `kernels.test.ts` and `math.test.ts` check hand-computed values.
- `runner.test.ts` checks, for every indicator, that streaming bar by bar with previews equals one full recompute.
- `reference.test.ts` compares every built-in with fixtures that `scripts/reference/generate.py` computes from TA-Lib,
  or a plain loop of the published formula, on BTCUSDT 1h and DOGEUSDT 1d.

## Pine engine (`src/pine/`)

Pine v4–v6 scripts compile to closures over a frame of slots. No `eval`, no TradingView code.

| Stage | File | Notes |
|---|---|---|
| Lex | `lexer.ts` | Indentation into indent/dedent tokens; line continuation |
| Parse | `parser.ts` → `ast.ts` | Statements, expressions, types, enums, methods, `import`; `export` is skipped |
| Link | `link.ts` | Appended library sources (`//@tickr-library Name`) are parsed and merged under `alias::name`; the script's `alias.x` references are rewritten to them; locals keep shadowing |
| Compile | `compile.ts` | Scopes and slots, history depths, user functions per call site, method dispatch by receiver kind, `request.security` on the chart's symbol, plots → `IndicatorDef` |
| Run | `runtime.ts` | `Frame` slots with `var` save and restore, history rings; arrays, maps, matrices and objects are copy-on-write during previews (a journal undoes them), with a work limit of 1,000,000 steps per bar |
| Library | `lib.ts`, `ta.ts`, `matrix.ts`, `drawings.ts`, `strategy.ts`, `broker.ts`, `zones.ts` | `math`, `str`, `color`, `array`, `map`, `matrix`, `ta` (backed by the indicator kernels), drawings and tables, strategies with a broker that fills orders the way TradingView assumes |
| Host | `scriptHost.ts`, `worker.ts` | Message protocol between the page and the worker |

**Libraries.** A library is a script the user saved whose declaration is `library("Name")`. `ScriptLibrary`
(`src/scripts.ts`) appends the sources of the libraries a script imports to that script's source. The bundled
source is what the worker runs and what alerts send to the server. tickr never fetches a library.

**Bundled scripts.** 25 open-licensed community scripts ship in `pine/bundled/`. Each keeps its author's credit and
licence.

## Server (`server/`)

`node server/index.ts` serves `dist/` and the API on one port. In development, the same API runs inside Vite as a
plugin (`vite.config.ts`).

| Route | Module | Purpose |
|---|---|---|
| `/api/us/*` (bars, stream, search, screener, news, actions, calendar, status, keys) | `api.ts`, `alpaca.ts`, `hub.ts`, `barFeeds.ts`, `keysApi.ts` | Alpaca proxy with paging, caching and request sharing. The hub streams up to the plan's limit and polls the rest |
| `/api/index/*` | `indices.ts`, `perpHistory.ts` | Hyperliquid history paced to its rate limit (1,200 weight a minute); FRED series cached and served stale when FRED is down |
| `/api/stream` | `app.ts`, `http.ts` | The one SSE stream per tab |
| `/api/alerts*`, `/api/scripts/*` | `alertsApi.ts`, `alertService.ts`, `scripts.ts` | Alert storage and evaluation; script sources by hash, kept while an alert uses them |
| `/api/list-alerts` | `listAlerts.ts` | Watchlist-wide alerts, checked on closed bars |
| `/api/push/*` | `push.ts` | VAPID keys and subscriptions; Web Push encryption with Node's crypto |
| `/api/notifiers`, `/api/webhooks/*` | `notifiers.ts` | Webhook destinations; secrets never reach the browser |
| `/api/paper*` | `paper.ts` | The practice account, filled against live prices (`shared/paper.ts`) |
| `/api/fundamentals` | `fundamentals.ts` | Company figures from SEC EDGAR filings |

**State.**
- **On disk:** JSON files under `TICKR_DATA_DIR` (default `data/`, git-ignored): `alerts.json`, `alert-log.json`,
  `list-alerts.json`, `scripts.json`, `paper.json`, `notifiers.json`, `push-subscriptions.json`, `vapid.json`.
- **Writes:** go through `jsonFile.ts`.
- **Request sharing:** `cache.ts` shares concurrent requests and briefly remembers the answers.

**Configuration** (environment variables, or `.env.local`):

| Variable | Default | Meaning |
|---|---|---|
| `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY` | none | US stocks. Without them, the US market is off |
| `ALPACA_FEED` | `iex` | Or `sip` with a paid plan |
| `ALPACA_STREAM_LIMIT` | 30 (`iex`), 10,000 (`sip`) | How many symbols are streamed |
| `TICKR_DATA_DIR` | `data` | Where server state is kept |
| `TICKR_PUBLIC_URL` | none | Lets alert messages link to the chart |
| `TICKR_PUSH_CONTACT` | none | Contact for Web Push |
| `TICKR_SEC_CONTACT` | `TICKR_PUSH_CONTACT` | Contact SEC EDGAR asks for |
| `PORT`, `HOST` | `8787`, `127.0.0.1` | Where it listens |

## Browser state

- **`localStorage`**, under the `tickr:` prefix, always through `storage.ts`, which survives unavailable storage:
  settings and panes, watchlists, layouts, drawings, templates, scripts, and local alerts on a static deploy.
  `store.ts` migrates older shapes.
- **IndexedDB:** the bars of the charts open at the last visit (`savedCharts.ts`).
- **Backup** (`backup.ts`): exports and restores everything under the prefix as one file.

## Tooling and checks

| Command | What it runs |
|---|---|
| `npm run dev` | Vite with the API plugin |
| `npm test` | Vitest: ~1,070 tests over the engine, data, indicators, Pine, server and UI logic |
| `npm run typecheck` | `tsc` for the app, then for `server/` (no DOM types, which keeps shared code DOM-free) |
| `npm run build` | Typecheck and production build |
| `npm run size` | Startup JS gzipped, failing past 150 KB |
| `npm start` | Production server |

The `.githooks/pre-push` hook runs typecheck, test, build and size before every push. There is no hosted CI.
Indicator fixtures are regenerated with Python and TA-Lib as `scripts/reference/README.md` describes.
