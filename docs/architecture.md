# Architecture

tickr as of November 2026: structure, runtime model, consistency and failure behaviour, trust boundary, and the
decisions behind them, then each subsystem in detail. The rules every change follows are in
[AGENTS.md](../AGENTS.md).

## System context

A self-hosted, single-user charting app for crypto, US stocks, and index, commodity and forex trackers. About 52k
lines of TypeScript and a large test suite, zero runtime dependencies, three parts:

- **Browser app** (`src/`): the chart engine on Canvas 2D, streaming indicators, a Pine-compatible compiler and
  runtime, the data feeds, the UI. No framework.
- **Server** (`server/`): one Node process. Holds the Alpaca keys, multiplexes upstream connections for every tab,
  evaluates alerts around the clock, persists state as JSON. Runs `.ts` directly through Node's type stripping.
- **Shared** (`shared/`): wire types and pure logic (alerts, portfolio valuation, paper fills, script hashes). The server also imports
  `src/data`, `src/indicators` and `src/pine` so an alert sees exactly the bars and values the chart does.

```mermaid
flowchart LR
  subgraph Browser
    UI[UI shell<br/>main.ts, ui/] --> Pane[Pane<br/>pane.ts]
    Pane --> Chart[Chart engine<br/>chart/]
    Pane --> Data[Data layer<br/>data/]
    Pane --> Ind[Indicators<br/>indicators/]
    Ind --> Worker[[Script worker<br/>pine/]]
    Data --> Store[(localStorage +<br/>IndexedDB)]
  end
  subgraph Server["tickr server (one Node process)"]
    API[HTTP + SSE API] --> Hub[Stock hub]
    API --> Alerts[Alert service]
    API --> Idx[Index proxy]
    Alerts --> Disk[(data/*.json)]
  end
  Data -- REST, WebSocket --> Binance[(Binance)]
  Data -- /api, one SSE stream per tab --> API
  Hub --> Alpaca[(Alpaca)]
  Idx --> HL[(Hyperliquid)]
  Idx --> FRED[(FRED)]
  Alerts -. Web Push, webhooks .-> Phone((Devices))
```

The browser calls Binance directly: keyless, and its rate limits are per client IP, so spreading them over users'
browsers is better than funnelling through the server. Anything keyed, or worth one shared upstream connection,
goes through the server.

## Runtime topology

| Mode | Command | Serves the UI | Serves `/api` | Notes |
|---|---|---|---|---|
| Development | `npm run dev` | Vite: unbundled ES modules, transformed per request, hot reload | The real `createApp()` mounted into Vite's middleware chain (`vite.config.ts`) | One process; no proxy |
| Production | `npm run build`, then `npm start` | `server/index.ts` serves `dist/` (hashed assets cached as immutable) | Same `createApp()` on the same port | Vite isn't present at runtime |
| Static | any file host serving `dist/` | The host | none | Crypto charts and perp trackers work; US stocks, FRED, Cboe, ECB, BIST and ETF-based trackers, push and webhooks don't; alerts run in an open tab |

Vite is build-time only: it bundles, splits and minifies the browser code. `tsc` only type-checks (`--noEmit`), twice:
once for the app, once for `server/` without DOM types, which is what keeps shared code DOM-free. See
[Toolchain](#toolchain).

## Layers in the browser

| Layer | Directory | Owns | Knows nothing about |
|---|---|---|---|
| App shell | `main.ts`, `paneGrid.ts`, `layouts.ts`, `ui/` | Toolbar, dialogs, sidebar, the grid of charts, settings | How bars are fetched or drawn |
| Pane | `pane.ts` | One chart's symbol, interval, indicators, live subscription, history paging, replay | Pixels; provider details |
| Chart engine | `chart/` | Scales, rendering, input, drawings, chart types | Where data comes from |
| Indicators | `indicators/` | Streaming kernels, the catalog, runners | The DOM (the server runs this code) |
| Script engine | `pine/` | Lexer, parser, linker, compiler, runtime, Pine's libraries | The DOM (runs in a worker and on the server) |
| Data | `data/` | `DataFeed` and every provider behind it, resampling, sessions, caching | The UI |

Dependencies point down the table. `chart/` never imports a provider; nothing outside `data/` knows which provider
serves a symbol. Enforcement is by review plus the server typecheck (no DOM lib), not by a lint rule.

## Core abstractions

**`DataFeed`** (`data/types.ts`): `fetchCandles`, `subscribeCandles`, `subscribeTickers`, `searchSymbols`, optionally
`sessions` and `exchangeZone`. Providers implement it; decorators compose it:

```mermaid
flowchart TB
  C[CompositeFeed<br/>routes by symbol market] --> R1[ResamplingFeed] --> FO[FailoverFeed] --> B[BinanceFeed]
  FO --> OK[OkxFeed]
  C --> R2[ResamplingFeed] --> S[StocksFeed → tickr server → Alpaca]
  C --> I[IndexFeed]
  I --> R3[ResamplingFeed + market hours] --> H[perp feed → tickr server → Hyperliquid]
  I --> R2
  I --> R4[ResamplingFeed] --> F[FredFeed]
  C --> SP[SpreadFeed<br/>formulas over other symbols] --> C
```

Bars of N trades (`100T`) go to a `TickFeed` (`binanceTicks.ts`, loaded on first use) rather than the resampler. It cuts bars
at trade numbers divisible by N, so any load gives the same bars, and continues live from the last trade it fetched, filling
gaps by id; past 40 pages it asks for a fresh load (`onGap`). These intervals have no length: `intervalMs` says a second, the
pane gives the chart the loaded bars' average, and nothing about them is prefetched or topped up.

Symbol ids are `MARKET:TICKER` (`BINANCE:BTCUSDT`, `NASDAQ:AAPL`, `INDEX:NDX`, `SPREAD:…`). `ResamplingFeed` derives any
interval from a provider's native ones and cuts regular-hours and session bars. Market-specific extras (order book,
footprint, funding, liquidations, news, fundamentals) sit outside the interface as `MarketExtras`, so the core
contract stays the lowest common denominator. `SpreadFeed` recurses into the composite, so formulas can mix markets.

A dividend-adjusted chart sets `dividends` on its requests, and `CompositeFeed` sends those to a second `ResamplingFeed`
over the same `StocksFeed`, which asks the server for Alpaca's `adjustment=all`. The server's series key and the browser's
`chartKey` both name the adjustment. A dividend going ex rescales every bar before it, so held bars whose close no longer
matches a fresh one are loaded again in full, checked on each switch back and on the first live bar of a new day. Nothing
outside the chart sets the flag.

**`Kernel` / `Study` / `StudyRunner`** (`indicators/`): every indicator is an online algorithm.
`step(x, commit)` either advances state by one closed bar or previews the forming bar without mutating state. A tick
re-runs only the preview: O(1) or O(period) per indicator. The invariant "streaming with previews ≡ full
recompute" is tested for every catalog entry (`runner.test.ts`).

**`IndicatorDef`** (`indicators/registry.ts`): inputs, series styles, levels, fills, and
`create(params, ctx) → Study`. Built-ins and compiled Pine scripts produce the same shape, so the chart, legend,
settings dialog, screener and alerts have one code path.

**Drawings** (`chart/drawings.ts`) live in (time, price), never bars or pixels: they survive zoom, history paging and
interval changes, and the server can evaluate alerts against them.
Their groups (`drawingGroups.ts`) sit under a key of their own per symbol, as a list of groups and the group each drawing
is in, because a tab or device from before groups existed rewrites the drawings it holds but carries a key it doesn't know.
Hiding or locking a group sets each drawing's own flag, so rendering, undo and alerts know nothing of groups. Two devices
can each nest one group in the other; `parseGroups` cuts such a loop.

## Concurrency model

- **Browser main thread:** rendering, input, feeds and built-in indicators. Rendering is coalesced to one
  `requestAnimationFrame` per change via `invalidate()`. Long recomputes (20k bars) are sliced so no frame blocks.
- **Up to four shared workers** for every Pine script on every chart (one fewer than the cores), each started when a
  script is first given to it. Scripts are dealt out in turn, so a chart's scripts run side by side, and a script
  always goes back to the same worker, where it is compiled and optimised already. A runner sets its script up there
  only once it has bars, so the runners a symbol or interval switch replaces before its bars arrive cost nothing. Bars
  cross as flat number arrays. Per runner, at most one preview is in flight; ticks arriving meanwhile collapse to the
  newest (latest-wins, no queue growth).
- **Stale async results** are discarded by monotonically increasing tokens (`loadToken` in `pane.ts`), and their
  requests aborted (`loading`), so every request path is safe to race.
- **Server:** one event loop, no threads. State is in memory and authoritative; every change is written through to disk at once, except alert prices and study cursors (every 30 s) and paper trail levels (at most each second).
  A runaway script is bounded by a per-bar work limit (1,000,000 loop steps or array elements) rather than by
  isolation.

## Consistency and failure model

**Alert ownership.** If `GET /api/alerts` answers, the server is the single evaluator and the tab only mirrors its
state over SSE. A 404, or a page in place of JSON, means a static deploy: the tab evaluates for its lifetime. No answer
or a 5xx means the server is away: the tab evaluates and retries every 5 s; when the server answers, the tab stops
evaluating and pushes the alerts it created, changed, fired or deleted meanwhile, overriding the server's copies of
those and keeping the rest (`useServer` in `alertSync.ts`). Double evaluation is limited to the retry interval
after the server comes back.

**Alert writes** carry only what a tab changed (`PATCH /api/alerts` with `{ set, remove }`, validated, at most
10,000 of each per change): the alerts it created or edited and the ids it deleted. The server keeps every other alert as it has it, so a
tab that missed a firing can't turn that alert back on by saving another, nor drop one another device added. Two tabs
editing the same alert converge to the last edit. Every change is broadcast to all tabs.

**Persistence** (`server/jsonFile.ts`): each file is rewritten in full, via temp file + `rename` (atomic on POSIX),
with writes serialised per file. The temp file is fsynced before the rename and the directory after it (~2 ms a write
on an SSD, off the event loop). Writes are issued on every change but not awaited by the request, so a power loss can
lose the change in flight. `SIGTERM` and `SIGINT` stop evaluation and wait for pending writes (`flushAll`, 5 s cap). An
unreadable file is moved aside as `name.json.corrupt-<time>` and the service starts empty, so the next write can't
destroy it.

**Upstream failures.**
- **Alpaca stream:** exponential backoff, capped at 60 s. Symbols past the plan's stream limit are polled.
- **FRED:** cached series are served stale while FRED is down, and each one's last copy is kept in `data/rates/`, so a restart during an outage loses nothing. If there's no copy, a symbol with a perp keeps its bars and `sourceChange` marks where they begin; only a series with nothing else fails the load.
- **Hyperliquid:** history requests are paced to its weight budget. A page's request that has to wait for it is answered 202 with when to ask again, instead of holding one of the browser's six connections, and one no page has asked about for 15 s gives up its turn (`PerpHistory.ask`).
- **Browser streams** (Binance, the server's SSE): back off and resubscribe on their own. A Binance connection quiet for
  30 s is asked for its subscriptions and replaced if it doesn't answer within 10 s, since a socket whose network path
  died stays open for many minutes without a close.
- **Requests:** concurrent identical ones are shared, and answers briefly cached (`server/cache.ts`).

**Browser data.** The cached copy paints first; the network replaces it. Only bars the source confirmed on this
visit are persisted as current, so a stale cache never overwrites fresher data.

## Trust boundary and security

tickr is a **single-user, single-tenant** app. The API has **no authentication**; the deployment is the boundary.

- **Bind:** the server binds `127.0.0.1` by default. Exposing it (`HOST=0.0.0.0`, a tunnel, a reverse proxy) exposes
  read/write access to alerts, settings, the paper account and saved scripts to whoever can reach it, so keep it to
  Tailscale or a trusted network. A proxy or name outside the names "Other sites" below accepts gets 403 on every API
  call.
- **Recommended remote access:** `tailscale serve --bg --https=8787 8787`, which keeps the bind on loopback and proxies HTTPS from
  the owner's tailnet only (`tailscale serve status`: "tailnet only"). The tailnet's membership is then the access
  control, so the Tailscale account and its devices are what to protect; `tailscale funnel` would make tickr public.
  Requests through it carry the `….ts.net` Host, so key and webhook changes stay limited to the machine itself.
- **AI clients** (`mcpProtocol.ts`, `mcpTools.ts`) connect through a Unix socket, `data/mcp.sock` (mode 600), never
  HTTP. An HTTP endpoint would be a localhost port that web pages can aim at and that `tailscale serve` passes on to
  the tailnet as if it were local; a socket file can be opened only by this user's programs. `server/mcp.ts`, which the
  client starts, joins the client's stdio to it. The tools only read, and leave out trades, the portfolio alert, the
  paper account, keys, channels and push subscriptions. Windows isn't served: Node has only named pipes there, which
  other users can open.
- **Server-side request targets** are local-only: changing Alpaca keys (`/api/us/keys`) and adding or removing webhook
  channels need a loopback socket, a `localhost` `Host` header and a local or absent `Origin` (`isLocalRequest` in
  `keysApi.ts`). That blocks a remote caller from turning the server into an SSRF relay, and blocks DNS rebinding and
  cross-site posts from a page in the user's own browser.
  In a container the host's own requests arrive from the bridge gateway instead, so `TICKR_LOCAL_GATEWAY=1` (set in
  `compose.yaml`) adds the default route's gateway to the loopback set. The header checks still apply, and it is only
  safe while the port is published to the host alone.
- **Other sites:** every `/api/` request is refused with 403 unless its `Host` is a name only this machine or its
  network uses (an IP address, a name without dots, `*.localhost` or `*.ts.net`) and its `Origin`, when present, equals its `Host`
  (`isTrustedRequest` in `http.ts`). A page the user visits can't reset the paper account or fill the push list with
  its own subscriptions, and a domain pointed at this machine can't read settings or alerts. A proxy that serves tickr
  under another domain is refused too.
- **A bad request can't stop the server:** the listener answers anything that throws with 400 and logs it, and an
  unhandled rejection is logged instead of ending the process (`index.ts`).
- **Secrets** stay server-side. Alpaca keys live in `.env.local` (written mode 600); webhook secrets never reach the
  browser. VAPID keys are generated on first run and kept under `data/`.
- **Input limits:** JSON bodies are capped at 1 MB by default and settings and trades at 64 MB, alert changes at 10,000 alerts set and 10,000 removed, script sources at 200,000 characters.
- **Untrusted code:** Pine scripts compile to closures over a slot frame, which `codegen.ts` then writes out as
  JavaScript through `Function`. A script's values are passed in, never written in: only numbers, and strings that are
  a bare word (letters, digits, `_`), which can't close their quotes, appear in the source. Before any of it runs, a
  scan checks every word outside quotes against the fixed list the emitters write and every string for that shape; on
  anything else the closures run instead. So no script, and no emitter bug, can put anything into the code beyond that
  vocabulary: it can only call the helpers and values handed to it, as the closures do. `codegen.test.ts` tries to
  break out through strings and field names, and checks the scan refuses foreign words, quotes, escapes and non-ASCII.
- **Updates** of downloaded copies are signed with an Ed25519 key that stays on the releasing machine
  (`~/.config/tickr/release-key.pem`), so control of the GitHub repo alone can't push code to them; file paths in a
  bundle are checked to stay inside its folder.
- **Supply chain:** no runtime packages. Six dev packages (Vite, Vitest, TypeScript, `@types/node`, and jsdom with `@types/jsdom` for the portfolio panel's tests) touch only the
  build.

## Key flows

### Opening a chart

```mermaid
sequenceDiagram
  participant P as Pane
  participant D as ChartData
  participant F as CompositeFeed
  participant C as Chart
  P->>D: open(symbol, interval, regularHours)
  D-->>P: early: memory, or IndexedDB from an earlier visit
  P->>C: setData(early) (paints in ~15–85 ms)
  D->>F: fetchCandles (newest page)
  F-->>D: confirmed bars
  D-->>P: latest
  P->>C: setData or catchUp(latest), indicators recompute
  P->>F: subscribeCandles (live)
```

Watchlist symbols and the active chart's favourite intervals are prefetched, and so is a symbol under the pointer in the watchlist or
screener or highlighted in symbol search, so switching to them is a memory hit.

Watchlist rows hold only the chosen columns (`watchlistColumns`, synced), and a tick writes only the cells whose text changed and moves only the
rows whose place changed. Menus, dragging, import and export load on first use (`watchlistTools.ts`). `data/symbolList.ts` reads
and writes the text files and checks each name against Alpaca's asset list (`/api/us/assets`) and Binance's pairs.

### A live tick

1. The feed hands the pane the forming bar.
2. The pane updates the last candle; each `StudyRunner` previews that bar; script runners post it to the worker.
3. `invalidate()`; one frame repaints.

### A Pine script

```mermaid
flowchart LR
  Src[source] --> Bundle[bundleLibraries<br/>appends imported libraries]
  Bundle --> Lex[lexer] --> Parse[parser → AST] --> Link[link<br/>merges libraries as alias::name]
  Link --> Comp[compile → closures + IndicatorDef]
  Comp --> W[[runs in the worker]]
  Comp --> Srv[[or on the server, for alerts]]
```

The page compiles once for metadata (inputs, plots); execution is in the worker. A script alert sends the bundled
source to the server keyed by content hash, so the server runs byte-identical code.

### An alert

1. The tab saves its changes to `/api/alerts`; the server is now the only evaluator.
2. The server subscribes to the alerted symbols (stock hub, Binance, Hyperliquid).
3. It evaluates the rules: price and drawn lines in `shared/alerts.ts`, indicators and scripts in `src/studyAlerts.ts`, watchlists in `server/listAlerts.ts`, the portfolio in `server/portfolioAlert.ts`: it values the server's trades (`shared/portfolio.ts`, the browser's own maths) at the day quotes its price sources carry (`change` since the previous close, or over 24 hours for crypto), and an edge detector reports the day's loss or a holding's move as it first passes the line, again only after it eases back under 80% of it.
4. It records the firing, sends Web Push and webhooks, and broadcasts over SSE to open tabs.

## Decisions

| Decision | Why | Alternative not taken | Cost |
|---|---|---|---|
| Own chart engine on Canvas 2D | Frame budget and TradingView-like behaviour under our control | Lightweight Charts, ECharts, uPlot | ~9k lines in `chart/`; we own every rendering bug |
| Zero runtime dependencies | Auditable, tiny, no supply-chain exposure | npm libraries for dates, push, parsing | Time zones, formatting and Web Push crypto written here |
| No UI framework | Startup budget; the hot UI is a canvas anyway | React, Svelte | Hand-written DOM in `ui/`; discipline instead of a component model |
| Streaming kernels with commit/preview | O(1) tick cost | Recompute on tick; memoised batch functions | Every kernel needs a non-mutating preview path, guarded by tests |
| Independent reference values | Correctness against published maths | Snapshot tests of our own output | A Python + TA-Lib step to regenerate fixtures |
| Pine compiler written here | No runtime dependence on TradingView | Embedding TradingView | A language implementation to maintain; partial coverage (na for markets tickr lacks) |
| Pine closures written out as JavaScript | Heavy scripts run two to four times faster | Closures only (simpler, and no generated code to keep safe) | Each emitter must match its closure exactly (`codegen.test.ts`); a scan before `Function` admits only the emitters' words, numbers and bare-word strings |
| Server imports `src/` code | Alerts must match the chart exactly | A separate server implementation | `data/`, `indicators/`, `pine/` must stay DOM-free |
| Node with type stripping, no server build | Nothing to build or deploy but the source | `tsc` emit, esbuild bundle | Erasable syntax only; `.ts` import extensions |
| JSON files for state | One user, small data, inspectable, no database to run | SQLite, a key-value store | Whole-file rewrites; no transactions; fine at this size |
| One SSE stream per tab | HTTP/1.1 allows six connections per origin | A stream per feature; WebSockets | Reference-counted interests and resubscription in `serverStream.ts` |
| Cache first, network second | 100 ms per action, 200 ms to first paint | Spinners | Cache invalidation rules in `ChartData` |
| Keyless or operator-keyed data only | Free for every user, no sign-ups | Paid feeds | IEX-only US data on Alpaca's free plan; Hyperliquid perps as index stand-ins |

## Performance budgets

Enforced by measurement; a change that breaks one isn't done.

- **Each action** shows its result within 100 ms. **Opening the app** paints within 200 ms (~85 ms from IndexedDB on
  reopen).
- **Pan, zoom, crosshair:** under 8 ms of our work per frame with 20,000 bars and 10 indicators. Cost follows visible
  bars, not loaded ones. Measured with 10 indicators: ~0.7 ms per pan step, ~3.2 ms fully zoomed out, 0.4 ms per
  crosshair move.
- **Live ticks:** a strategy script's tick on 20,000 bars costs ~0.02 ms; its report is sent once a bar.
- **Loading many symbols:** one request, with upstream pages fetched in parallel. Measured: the portfolio chart's daily
  bars for 37 stocks went from 3.7 s (a request per stock, ~110 Alpaca calls) to ~0.4 s (one request, 5 parallel
  calls), and reopening paints the last chart from `localStorage` at once.
- **Startup JS:** about 145 KB gzipped; `npm run size` fails past 150 KB. The Pine engine, market heatmap, panels and
  drawing renderer are separate chunks. The drawing renderer loads when a chart gets its first drawing or a drawing tool
  is picked. The renderers for TPO, footprint and the shapes that aren't candles or a line (`barRender.ts`: Kagi, point & figure, HLC area, high-low, columns) load when a chart switches to that type, and the renderer for a script's
  lines, boxes and labels when a script first draws one (`lazy` in `src/chart/lazy.ts`; the chart repaints once the
  chunk arrives). The Hyperliquid feed loads only on a deploy with no server, OKX's only once Binance is down or OKX is picked, and the
  crypto screener's with the screener.

## Known limitations and risks

- **No authentication.** Safe only on loopback or a tailnet (see above). Pages on any other origin are refused, but a
  program with network access that sends no `Origin` is not. An optional
  password (`TICKR_PASSWORD`, a session cookie per browser) was designed but not built while access is tailnet-only.
- **Alert handover:** a tab evaluating alone asks the server before it fires, and leaves the firing to it if it
  answers; for 10 s after a start the server holds its firings, dropping any a returning tab hands over as already
  fired. A tab in the background long enough for the browser to slow its timers can miss that window. Firings the
  tab logged while alone stay in that tab's log only.
- **Single process:** no horizontal scaling or failover. In-memory state and upstream connections are per process.
- **Data limits:** US data on the free plan is IEX only, and live-streamed for 30 symbols (the rest polled every second).
  Index, commodity and forex trackers are perpetual-futures proxies, not the cash instruments. Every user-facing limit
  (history depth per market and interval, live symbols, request budgets) and its reason is in [limits](limits.md).
- **Settings sync applies another device's changes on reload**, not live: the app reads its settings once at start.
  Saves from a page still on the older copy merge onto it (below), so they don't undo the other device's changes.
- **Pine coverage:** `request.security` and `request.security_lower_tf` read other symbols and formulas only where
  tickr has a market for them (`data/pineSymbol.ts`). Libraries resolve against the user's
  saved scripts; nothing is fetched.
- **Untrusted scripts on the server** are bounded by the work limit, not sandboxed. Acceptable because the only
  script author is the user.

## Subsystems

### Chart engine (`src/chart/`)

**Rendering.** Each chart has two stacked canvases.
- **Main canvas:** bars, indicators, drawings and scales.
- **Overlay:** the crosshair, the zoom box and drag previews, so moving the mouse never repaints the bars.

Changes call `invalidate()`, which schedules one `requestAnimationFrame` render. `render()` is called directly only on
resize, where the canvas is cleared and has to repaint at once.

**Hot-path rules.**
- No arrays or objects allocated per bar inside `render()` or its helpers.
- One `fillStyle` per colour pass: up bars together, then down bars.
- Number formatters are reused per precision, because `toLocaleString` was the crosshair's main cost.

Pan with candles costs about 0.7 ms of script time per step. TPO adds about 0.1–0.2 ms.

| File | Role |
|---|---|
| `Chart.ts` | State (bars, view, tool), render loop, mouse, touch and keyboard input, chart types, context menus' hooks |
| `scales.ts`, `transforms.ts` | Time and price scales; linear, log and percent modes |
| `studyRender.ts` | Indicator plots: lines, histograms, areas, fills, markers, levels, rays |
| `scriptRender.ts` | Lines, labels, boxes and tables drawn by Pine scripts |
| `drawings.ts` | Drawing model (time/price points), kinds, styles, moving and copying |
| `drawingRender.ts`, `shapes.ts` | Rendering and hit-testing of every drawing tool; `shapes.ts` is the point-list engine most tools share |
| `priceBars.ts`, `barRender.ts`, `renko.ts`, `tpo.ts`, `footprint.ts` | Chart types built from price movement or order flow: Renko, Kagi, point & figure, line break, range, TPO, footprint |
| `look.ts` | What Chart settings changes (`ChartLook`: colors per theme, lines and labels). `parseLook` checks it as it leaves storage, and `themed` lays it over a theme into the `ChartTheme` the engine draws with, taking text and lines from the other theme when the background has its tone |
| `legend.ts`, `format.ts`, `theme.ts`, `fonts.ts`, `timeZone.ts` | Legend, number and time formatting, light and dark themes, axis time zones |
| `layer.ts`, `optionsLayer.ts` | What a feature loaded on demand draws on the price pane (`ChartLayer`): prices to fit on the scale, room past the last bar, tags on the axis. Options' expected move and strikes are the one so far |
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
- Every Fib tool with levels is a row in `FIB_TOOLS` (`drawings.ts`): its usual levels and the options its dialog offers. `fibOf` lays a drawing's own settings over that row, and rendering, hit-testing, alerts and the dialog all read the result.
- A drawing or an indicator can carry `frames` (`src/frames.ts`), the timeframes it shows on. The chart skips what is off its own, leaving indicators out of the computation as well; the saved lists keep everything.
- Hit-testing works per kind and returns `body` or a handle (`p1`, `p2`…).

### Data layer (`src/data/`)

**Providers.**

| Market | Feed | Source | Live |
|---|---|---|---|
| Crypto spot and perpetuals | `binance.ts`, `binanceStreams.ts` | Binance REST, keyless | Binance WebSocket, batched subscriptions (≤1,000 streams per connection, ≤5 messages/s) |
| Crypto spot, while Binance is down | `failover.ts`, `okx.ts`, `cryptoFeed.ts` | OKX REST, keyless | OKX WebSocket. `FailoverFeed` moves to it when Binance refuses (403/451) or limits this address (429/418) or its stream or requests fail for 30 s, and back when Binance answers, unless the **Crypto data** setting pins one (`setMode`); `sourceNote` names it in the status, and `ChartData` neither holds nor saves its bars |
| US stocks and ETFs | `stocks.ts` | tickr server → Alpaca (IEX on the free plan), with overnight bars (8 pm to 4 am) from Blue Ocean's `boats` feed | Server SSE: trades from the hub, 30 streamed symbols, the rest polled every second; overnight, the chart's symbol gets its 15-minute-late overnight price as a trade |
| Indices, commodities, forex | `indexFeed.ts`, `hyperliquid.ts`, `indexClient.ts` | Hyperliquid perpetuals through the server, with FRED daily history before them | Server SSE (one upstream connection for every tab and for alerts) |
| Rates and macro | `fred.ts` | FRED, daily or monthly | Re-checked every 30 minutes |
| BIST 100 (lira, dollars) | `fred.ts`, `server/bist.ts` | Borsa Istanbul's daily index file and İş Yatırım's history, kept in `data/bist.json` | Daily, through the same path as FRED's series (`bist:XU100`) |
| BIST funds (ZPX30) | `fred.ts`, `server/bistBulletin.ts` | Borsa Istanbul's daily equity market bulletin, each day kept in `data/bist-ZPX30.json`; missing days are read again on the next request | Daily, through the same path (`bistfund:ZPX30`) |
| VIX | `fred.ts`, `server/cboe.ts` | Cboe's daily history file | Daily, the same path (`cboe:VIX`) |
| Gold and silver before the perp | `fred.ts`, `server/ounce.ts` | Alpaca's daily GLD and SLV bars, divided by the metal behind a share | Daily, the same path (`ounce:GOLD`) |
| DXY, USD/KRW | `fred.ts`, `server/ecb.ts` | ECB reference rates (DXY by ICE's formula) | Daily, the same path (`ecb:DXY`) |
| Commitments of Traders (`COT2:088691_F_MMP_L`) | `fred.ts`, `cot.ts`, `server/cot.ts` | The CFTC's public reporting service, one column of one contract a request; columns found by their titles, read once a report | Weekly, dated the Friday it's published, the same path (`cot:COT2_088691_F_MMP_L`) |
| Formulas (`BTCUSDT/ETHUSDT`, `GOLD*2-SILVER`) | `spread.ts` (loaded when a formula is first used; `spreadMarket.ts` answers what a chart asks before that), `spreadFormula.ts` | Other symbols through the composite feed | Combined from the legs' live bars |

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
- IndexedDB holds the 250 charts loaded last, prefetched ones included, each under its own key. One up to ten days old
  shows at once and catches up when the newest bars arrive.
- Prefetching waits and tries again when the server has no room for background calls, so a long watchlist is all loaded in the end.
- The server keeps stock bars older than two days in `data/bars/` (`heldBars.ts`), so after a restart a chart costs three calls to Alpaca, not twenty.
- Only bars the source confirmed on this visit are kept or saved as current.
- Stale responses are ignored through load tokens.

**Server stream** (`serverStream.ts`).
- Each tab opens one `EventSource`, carrying alerts, stock trades and quotes, index bars and the paper account.
- Interests are reference-counted, and the stream reconnects with the new set after a short batching delay.
- Past four open tabs, hidden ones close theirs until they are looked at again (`streamTabs.ts`), so the browser's six connections to a site never run out.
- Failures back off and recover on their own. A lost connection is retried by the browser; an error answer, such as a
  proxy's 502 while tickr restarts, ends an `EventSource` for good, so the tab opens a new one after 1 s, doubling to 30 s.

### Indicators (`src/indicators/`)

- **`kernels.ts`:** the streaming building blocks: SMA, EMA, RMA, WMA, HMA, stdev, true range and ATR,
  highest/lowest, lag, sum, pivots, fractals, DMI, SuperTrend, SAR, and more. Each has `step(x, commit)`. `Window` is
  the shared ring buffer.
- **`registry.ts`:** the catalog of 75 built-ins in eight groups (moving averages, trend and bands, momentum, volume,
  volatility, levels and signals, derivatives, fundamentals). Defaults and colours follow TradingView's built-ins, and the shared
  inputs (source, smoothing, offset) are added by `withCommonInputs`.
- **`runner.ts`:** `StudyRunner` commits closed bars and previews the forming one. Large histories are computed in
  slices, so a 20,000-bar recompute never blocks a frame. When older history is put in front, what an indicator was
  showing (values, colours, markers, script drawings, strategy report) moves along by the new bars and stays on
  screen until the recompute replaces it; script drawings placed by bar number are drawn with that shift.
- **`workerRunner.ts`:** the same interface for Pine scripts, backed by the shared workers. Bars cross the boundary as
  flat six-number arrays.
- **`sources.ts`:** which indicator reads which. An instance's `sources` names another's uid and line for an input.
  `sourceOrder` puts each after what it reads and leaves out any whose source is gone or that would read itself, so a
  loop can't be computed or saved, and `Pane.setIndicators` drops those. A runner with an `Upstream` passes the lines'
  values to `step()` beside the candle, commits a bar only once the line is final for it (`settled`, since a script's
  values come from a worker), and starts over when the line was recomputed (`version`). Alerts run on the server from
  one indicator's settings, so they are refused for an indicator with sources.
- **`timeframe.ts`:** built-ins computed on a longer timeframe than the chart's.
- **`profile.ts`, `patterns.ts`, `zigzag.ts`:** volume profiles, TA-Lib candlestick patterns, and TradingView's Zig
  Zag (ported, MPL-2.0).
- **`chartPatterns.ts`:** chart patterns. Each confirmed 5/5 pivot is tried as the end of each kind of pattern, and a
  pattern found is then moved on by one bar at a time until it reaches its target or fails, so a tick costs only the
  open patterns. A falling pattern is matched as its rising twin with prices negated.
- **`drawn.ts`:** the built-ins that only draw (chart and candlestick patterns, Zig Zag, Auto Fib). It stays out of the
  startup bundle: their definitions carry `load`, and the chart adds them once it resolves.
- **`rules.ts`:** the conditions alerts and the screener evaluate on indicator outputs. A screener rule may also use a script: `ui/ruleScan.ts` hands
  the bars (500, or more for long inputs) to up to four workers running `pine/ruleHost.ts`, and replaces one that takes over ten seconds on a symbol. Watchlist
  alerts stay with the built-in indicators, which the server has.

**Portfolio statement.** `portfolioStatement.ts` adds up one year or month from the trades dated in it, on the local day they show under. Gains come from `realisedOf` over the whole ledger, in today's shares, since a sale's cost can lie in an earlier period; the amounts shown are as recorded. It loads with the panel, not at startup.

**Trading journal.** `journal.ts` turns every sale into an exit with `salesOf`, the same ledger the statement uses, and
adds up and groups exits; `ui/journalPanel.ts` shows them and is loaded when first opened. Notes and tags are fields of
the trade itself, so they sync and are backed up with it. `keepKnown` puts them back on a trade that arrives without them,
as from a tab of an older version.

**Testing indicators.**
- `pane.test.ts` runs the real pane on the fake browser, through races, failures, history and live bars. `portfolioPanel.test.ts` runs the real panel in jsdom through its form and buttons. Other panels and `main.ts` have no tests.
- `kernels.test.ts` and `math.test.ts` check hand-computed values.
- `runner.test.ts` checks, for every indicator, that streaming bar by bar with previews equals one full recompute.
- `reference.test.ts` compares every built-in with fixtures that `scripts/reference/generate.py` computes from TA-Lib,
  or a plain loop of the published formula, on BTCUSDT 1h and DOGEUSDT 1d.

### Pine engine (`src/pine/`)

Pine v4–v6 scripts compile to closures over a frame of slots, and the closures are then written out as JavaScript
(`codegen.ts`) so V8 optimises a script as a few large functions instead of calling thousands of small closures it
can't inline: two to four times faster on the heavy bundled scripts. No TradingView code.

| Stage | File | Notes |
|---|---|---|
| Lex | `lexer.ts` | Indentation into indent/dedent tokens; line continuation |
| Parse | `parser.ts` → `ast.ts` | Statements, expressions, types, enums, methods, `import`; `export` is skipped |
| Link | `link.ts` | Appended library sources (`//@tickr-library Name`) are parsed and merged under `alias::name`; the script's `alias.x` references are rewritten to them; locals keep shadowing |
| Compile | `compile.ts` | Scopes and slots, history depths, user functions per call site, method dispatch by receiver kind, `request.security` on the chart's symbol or another, plots → `IndicatorDef` |
| Generate | `codegen.ts` | Each closure with an emitter is written in place; any other is called as is. The top level is split into functions of about 8,000 characters, which V8 optimises fully. A variable only one of those functions uses, with no history, not `var` and not reached from a user function, is a JavaScript local rather than a frame slot, so numbers stay unboxed in loops; around a closure that is handed the frame (`request.security`), locals are written to it and read back. Pure `math.*` calls are written as `Math`'s own. What a generated source compiles to is kept (the last 64), so setting the same script up again for another chart, symbol or timeframe only hands it that build's values The closures stay the definition: they fold constants, and `codegen.test.ts` runs every bundled script both ways and expects identical output |
| Run | `runtime.ts` | `Frame` slots with `var` save and restore, history rings; arrays, maps, matrices and objects are copy-on-write during previews (a journal undoes them), with a work limit of 1,000,000 steps per bar |
| Library | `lib.ts`, `ta.ts`, `matrix.ts`, `drawings.ts`, `strategy.ts`, `broker.ts`, `zones.ts` | `math`, `str`, `color`, `array`, `map`, `matrix`, `ta` (backed by the indicator kernels), drawings and tables, strategies with a broker that fills orders the way TradingView assumes and applies `strategy.risk.*`, its daily rules by the chart's sessions |
| Host | `scriptHost.ts`, `backlog.ts`, `backtest.ts`, `worker.ts` | Message protocol between the page and the worker; a start replaces the same study's starts still waiting (`backlog.ts`); a whole backtest in one message |

**Bar magnifier.** A strategy with it on reports one more series key, `magnifier`. `scriptSeries.ts` picks its timeframe
(`indicators/magnifier.ts`) and the broker walks each bar's smaller bars in turn, held to the chart bar's range; whatever part
of that range they missed follows them. A bar without any fills by the usual assumption. Daily and longer charts read regular
hours only, as their bars do.

**Deep backtests.** `deepBacktest.ts` loads the dates and the series the chart's run asked for (`data/history.ts`: background
pages, side by side for crypto), then runs the script in a worker of its own, which cancelling ends. Only the report comes back,
its equity thinned to each half hour's lowest, highest and last, which keeps drawdowns and months exact.

**Other series.** A `request.security` call on another symbol, or `request.security_lower_tf` on a shorter
timeframe, runs a second instance of the script over that series' bars and reads the call's value from it. That
instance runs only the top-level statements the requests depend on (`slice.ts`), or the whole script when they reach
something another statement could change, such as an array. A longer
timeframe of the chart's own symbol is built from the chart's bars. Anything else is fetched by name: the script
reports series keys (`"5"`, `"AMEX:SPY|"`, `"BINANCE:ETHUSDT|D"`) through `Study.intrabars()`, the pane resolves
the symbol (`data/pineSymbol.ts`: TradingView's `ECONOMICS:` series become FRED's in single units of currency, and a currency pair tickr charts one way round is inverted), fetches its history back to the chart's first bar plus a page of warm-up, streams it
live, and hands it back through `ComputeContext.intrabars` (into the worker as transferred buffers). A chart bar reads
the other symbol's latest bar to have closed by its own close, so history doesn't repaint; lookahead and
`barmerge.gaps_on` behave as on TradingView. On the chart's own symbol a day's end isn't known until the next session starts, so `gaps_on` gives its value on that first bar, without repainting. Daily and longer bars are matched by UTC day, so a stock's day lines up with
a coin's. The alert service does the same with the last 1,000 bars of each series. The built-in **Correlation
coefficient** asks for its symbol the same way (`otherSymbol` on its definition), so it has no server-side alert.

An overlay script declared with `scale = scale.left` or `scale.none` is fitted to its own range over the visible bars instead of the price's, with no axis of its own.

**Time frames in a script.** `time(tf)` is when the frame's first chart bar opened, as only the bars show when a market's sessions begin. Frames inside a day count from the session's open, so an hour on stocks runs 9:30 to 10:30, and `timeframe.change` agrees. `time_close(tf)` takes the calendar end less how far short of it the last frame ended, so it needs one finished frame to learn the close.

**Series lengths.** A length can change on any bar. `rolling` and `catchesUp` (`ta.ts`) rebuild the kernel from the inputs of the last 2n bars, and only a closed bar keeps it, so a preview changes nothing and a live value equals a reload. That keeps one array per call site. An explicit `ta.vwap` anchor replaces the daily reset.

**Libraries.** A library is a script the user saved whose declaration is `library("Name")`. `ScriptLibrary`
(`src/scripts.ts`) appends the sources of the libraries a script imports to that script's source. The bundled
source is what the worker runs and what alerts send to the server. tickr never fetches a library.

**Bundled scripts.** 61 community scripts ship in `pine/bundled/`, and one library, TradingView's LibraryCOT, which `bundled.ts` carries after each COT script that imports it. Each keeps its author's credit and
licence, under a header with its TradingView link and the date of the version copied. `npm run check-scripts` reads each
link (during development only) and reports the ones whose authors have published a newer version; with `--update` it
writes the new source byte for byte under the header, for the usual checks and a look on a chart. Scripts run as
published, except where one fails on its own or wastes most of its time: such a fix gives the same results, is noted
in the script's header and listed in `FIXES` in `scripts/check-scripts.ts`, which applies it to the published source
before comparing and when rewriting, and says when it no longer applies. Four so far are of that kind: Global Liquidity Index
searched for its best offset on every bar, though only the table shows it, so it now searches on the last bar alone (10,000 daily bars went from 2.1 s to 0.5 s, or from 19 s with its five-year setting); Hourly Trading System
renamed every label it had ever made each hour, though only the newest 100 exist, so it now forgets the rest (10,000 hourly bars went from 17 s to 0.5 s); Order Blocks & Breaker
Blocks read past the end of its list with fewer blocks than it shows; and SuperTrend AI never saw its clustering settle
while a cluster was empty (`na == na` is false), so it ran all 1,001 iterations on those bars, ten times its other work. `bundled.test.ts` runs every script on 2, 10, 30 and 100 bars as well as the fixtures.

**Script settings** are saved under keys made from each input's title (or its variable), so an update that adds or
reorders inputs leaves saved values on the right ones. Settings saved under the earlier positional keys (`i0`, `i1`…)
still apply through `paramsOf`. Text inputs (`input.string`, `input.session`, `input.symbol`, `input.text_area`) are
kept apart from the numbers every indicator computes with, in the instance's `texts`, which reach `create` (and a study
alert) alongside its params; the engine works the input values out once and hands them to every run of the script.
A colour input (`input.color`, or `input()` given a colour) is a number among the params, `0xRRGGBBAA` or -1 for none,
so it travels to the worker, a study alert and the server like any other. The compiler treats it as a constant of the
build it is given to (`Given` in `compile.ts`), which keeps a plot or fill coloured by one a fixed style rather than a
colour per bar; settings that change one get a build of their own for the definition's `series` and `fills`, which is
why both may be functions of the params (`seriesOf`, `fillsOf`) and each runner keeps its own `fills`. Every
`plotshape`, `plotchar` and `plotarrow` adds a switch to the definition's inputs (keys starting `_s_`, marked `style`),
and a build leaves out the ones switched off.

**Order books** (`src/data/binanceBook.ts`) feed the heatmap once a second and the ladder on every change. The book is
kept as Binance documents: buffer the stream, take a snapshot, apply the events that follow it, and start over when an
id is skipped. It also starts over when a lost connection is back, and when the price has used up three quarters of the
1,000 levels a side the snapshot covers. Prices past those levels are unknown, so `OrderBook` carries `low` and `high`.
Perpetuals' books come from Binance's `/public` stream path and everything else of theirs from `/market`. The ladder
closes its stream while it isn't on screen.

**The settings dialog** (`ui/indicatorSettings.ts`) lays a script's inputs out as its author asked, the way
TradingView does: the `group` titles as headings with every input of a group under the first, inputs sharing an
`inline` id of one group on one row (one given an empty title has no label there), and a help mark a row showing its
last `tooltip` on hover, focus or tap. The compiler carries the three on `InputSpec`, and `Input` on to the dialog;
`inputSections` works the rows out. A colour is a swatch with its opacity beside it. The Style tab lists each plot in
the colour and width the script gives it, then the shape switches.
Existing alerts keep running the exact source they were created with, stored by hash on
the server, until they are recreated.

### Server (`server/`)

`node server/index.ts` serves `dist/` and the API on one port. It reads `dist/` into memory at startup and gzips what isn't already compressed once there (startup JS goes out at 151 KB, not 460), so a build
(the pre-push hook runs one) doesn't change the files a running server serves; restart it to serve a new build. In
development, the same API runs inside Vite as a plugin (`vite.config.ts`), on its own `data-dev/`, because two servers on one directory would each overwrite the other's changes.

| Route | Module | Purpose |
|---|---|---|
| `/api/us/*` (bars, stream, search, assets, screener, news, actions, dividends, splits, calendar, status, usage, keys) | `api.ts`, `alpaca.ts`, `hub.ts`, `barFeeds.ts`, `keysApi.ts` | Alpaca proxy with paging, caching and request sharing. `news/many` answers the newest stories on many symbols a page at a time, one call for each 100 of them, cut where the shortest page ends so that none is missing (`src/ui/listNews.ts`). `bars/many` answers many symbols' daily bars, or a recent stretch of 5-minute or hourly ones, in one request, split into groups that each fit one Alpaca page and are fetched in parallel; with `background=1` it declines (204) when Alpaca's budget is in use. The hub streams up to the plan's limit and polls the rest. `usage` lists the calls made to Alpaca in the last minute and ten by endpoint, with how many it refused |
| `/api/us/options/chain`, `/api/us/options/outlook` | `options.ts` (`AlpacaClient.options`), `shared/blackScholes.ts` | A stock's option chain, one expiration at a time, and its outlook: the at-the-money volatility of each expiration within a horizon, and volume and open interest for the 20 strikes either side of the price, all from one filtered request. `src/ui/options.ts` shows both (`optionsTables.ts` builds the tables) and `optionsOverlay.ts` draws the outlook on charts whose pane settings ask for it |
| `/api/sp500` | `sp500.ts` | The S&P 500 by sector for the heatmap. No free list of it exists, but eleven sector funds hold it between them and file what they hold with the SEC (N-PORT). Their holdings are joined by ISIN with a fund of the whole index for the weights, matched to tickers by name, and kept for a week in `sp500.json` |
| `/api/yields` | `treasury.ts` | The US Treasury's par yield curve on each day asked for, or the last business day before it. Treasury's file for each year is kept in `data/rates/treasury-YYYY.json`: a finished year for good, the current one read again after an hour. `src/ui/yieldCurve.ts` draws them |
| `/api/trades` | `trades.ts` | The trade store: changes as trades set and ids removed, the same for portfolios, with a version and store id |
| `/api/crypto/stock-tokens` | `cryptoTokens.ts` | Which Binance coins are tokenised stocks, for the heatmap |
| `/api/index/*` | `indices.ts`, `perpHistory.ts` | Hyperliquid history paced to its rate limit (1,200 weight a minute); FRED, Cboe and ECB series cached and served stale when the source is down |
| `/api/stream` | `app.ts`, `http.ts` | The one SSE stream per tab |
| `/api/health` | `health.ts` | When each running alert was last checked, Alpaca calls in use, the age of each economic series' copy and failed writes to `data/`; the **Server health** dialog (`src/ui/health.ts`) polls it |
| `/api/alerts*`, `/api/scripts/*` | `alertsApi.ts`, `alertService.ts`, `scripts.ts` | Alert storage and evaluation; script sources by hash, kept while an alert uses them |
| `/api/list-alerts` | `listAlerts.ts` | Watchlist-wide alerts, checked on closed bars |
| `/api/portfolio-alert` | `portfolioAlert.ts` | The one rule on the portfolio (`shared/portfolioAlert.ts`): the day's loss over an amount, any holding past a percentage, judged on live day quotes |
| `/api/news-alert` | `newsAlert.ts` | The one rule on earnings and news (`shared/newsAlert.ts`). A look a minute: SEC's list of every company's newest 8-Ks, in the hours it takes filings, where item 2.02 means results; and Alpaca's news on all the symbols at once. The lists and holdings come from the synced settings and trades, so the rule names a list rather than its symbols |
| `/api/push/*` | `push.ts` | VAPID keys and subscriptions; Web Push encryption with Node's crypto |
| `/api/settings` | `settings.ts` | The browser settings every device shares, versioned |
| `/api/notifiers*` | `notifiers.ts` | Webhook destinations (Telegram, Discord, ntfy, any URL); secrets never reach the browser; editing is local-only. `quietHours.ts` holds messages and pushes during quiet hours (`shared/quiet.ts`) and sends one summary after |
| `/api/paper*` | `paper.ts` | The practice account, filled against live prices (`shared/paper.ts`). The Paper trading panel, the chart's order lines and the ladder (`src/ui/ladder.ts`) all place and cancel orders here |
| `/api/fundamentals` | `fundamentals.ts` | In today's shares: `inTodaysShares` (`facts.ts`) applies every split since a figure was filed as soon as SEC's file is read, as prices are adjusted too. Company figures from SEC EDGAR filings, the health scores made from them (`scores.ts`, none for banks, insurers and property companies), and what they said as of each filing day for the fundamentals indicators |
| `/api/fundamentals/earnings` | `fundamentals.ts` | The last hundred days' earnings releases of up to 100 stocks, for the earnings and dividend calendar (`src/data/stockCalendar.ts`) |
| `/api/fundamentals/history` | `financialHistory.ts` | Every year and quarter of a company's figures the SEC has, for comparing companies (`src/companyHistory.ts`). Figures are joined across the names they were filed under, and quarters a cash flow statement gives only as the year so far are worked out |
| `/api/insiders` | `insiders.ts` | A year of insiders' open-market trades in a US stock, from its Form 4 filings, read at most about 7 a second and kept in `data/insiders/<company>.json`, as filings never change. It answers with what is read so far and how many filings are `left`, and `src/ui/infoPanel.ts` asks again until none are |
| `/api/fundamentals/summary` | `fundamentals.ts` | Shares, EPS and dividends of up to 100 stocks, for the watchlist's columns |
| `/api/funds` | `funds.ts` | A fund's holdings from its latest N-PORT report, and a P/E from every company's last four quarters of EPS (SEC's frames, one request a quarter for all companies), matched by name |

**MCP.** `McpServer` speaks revision 2026-07-28, where every request names its version, and 2025-11-25 and 2025-06-18,
which open with `initialize`. `get_bars` loads bars through the same `serverBarFeed` the alerts use and runs indicators
with the chart's `StudyRunner` over 1,000 bars. Watchlists, saved layouts and user scripts come from the synced
settings. Only `server/index.ts` opens the socket, so the dev server doesn't.

**State.**
- **On disk:** JSON files under `TICKR_DATA_DIR` (default `data/`, git-ignored): `alerts.json`, `alert-log.json`,
  `alert-prices.json`, `list-alerts.json`, `list-alert-seen.json`, `study-alert-seen.json`, `portfolio-alert.json`, `news-alert.json`, `news-alert-seen.json`, `usual-volumes.json`, `sp500.json`, `settings.json`, `trades.json`, `scripts.json`, `bist.json`, `bist-ZPX30.json`, `paper.json`, `notifiers.json`, `quiet-hours.json`, `push-subscriptions.json`,
  `vapid.json`.
- **Writes:** go through `jsonFile.ts`.
- **The US screener** (`market.ts`) keeps what each of some 7,000 traded stocks and funds usually trades, loaded once a day in the background and only when somebody looks (about 35 of Alpaca's calls), then takes a snapshot of all of them (4 calls, 2,000 symbols each) and sends the strongest hundred of each list. Yesterday's volumes serve while today's load.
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
| `TICKR_HOME` | the repo | The folder `.env.local` and `TICKR_DATA_DIR` are relative to; set by the downloads |

**Downloads** (`scripts/release.ts`, `scripts/desktop/`, `server/desktop.ts`, `server/updates.ts`). Versions are
semver from `package.json`; a release commits the bump and tags it `vX.Y.Z` in this repo, and records the commit in
the download, in the release notes and in the app (`__TICKR_VERSION__`, shown at the bottom of the chart menu). Each
download is an official Node binary (checked against nodejs.org's checksums), the app (`server/desktop.ts` bundled by
Vite with its chunk, `dist/` and `release.json`) and `start.mjs`, which is never updated. It runs the newest version
under the user's `TICKR_HOME/versions/` (or the one it came with) as a child process, and the next newest whenever one
exits before it reports that it is serving. `desktop.ts` runs the server as its own child process and starts it again
when it stops unexpectedly after serving (1 s after the first stop, doubling to 30 s while it keeps stopping), so a crash
doesn't end the alerts until the window is closed. A restart that can't serve at all ends tickr, as does closing the
window while it waits. It opens tickr (or only that, when tickr is already running): `appWindow.ts` looks for Chrome,
Edge, Brave or Chromium and starts it with `--app`, which draws the page in a window of its own with no tabs or address
bar, and falls back to the default browser's tab when none is installed or `TICKR_OPEN=tab` is set. It
then keeps the running version and the one before it and removes the rest (a newer one there failed to start, so it is
downloaded again), and checks the releases every 6 hours. An update is the app as one gzipped bundle signed with Ed25519;
it is installed into `versions/` only if the signature matches the public key in the running version's `release.json`
and its own `release.json` names the version announced, and starts at the next launch. A release needing a newer Node
asks for a fresh download instead. Publishing goes through a draft, so a release is never seen half-uploaded.

### Look and feel

The scales live as variables on `:root` in `styles.css`: surfaces and text (`--bg`, `--panel`, `--border`, `--text`,
`--muted`, `--hover`, `--active`), the radii (`--r-s`, `--r-m`, `--r-l`, `--r-xl` for dialogs and sheets, `--r-pill`),
three shadows (`--shadow-1` to `--shadow-3`), the input focus ring (`--ring`) and the timing (`--t-fast`, `--t`,
`--ease`). `npm run lint` rejects a radius or a shadow that isn't from the scale. A selected control is `--active` with
`--text`, never an accent outline, and `--field-border` keeps 3:1 contrast against both surfaces so an input's edge
stays visible. The light theme overrides the same names. `chart/theme.ts` holds the
canvas's copy of the surface colours, since a canvas can't read CSS variables per frame; the two change together.

`motion.css` holds everything about response. Hover appears at once and fades out, every control has a pressed state,
and dialogs and side panes ease in over `--t`. Menus are used too often to animate: they appear at once, and a toolbar
menu opens on mouse down (`openOnPress` in `ui/contextMenu.ts`), with the click kept for the keyboard and touch. Hover
colours sit inside `@media (hover: hover)`, which `npm run lint` checks, so a tap never leaves one stuck; a rule that
reveals something on hover stays outside it and has a touch alternative. Switching theme turns transitions off for
that frame. Nothing waits on an animation: the action runs on the event and the motion follows.
`prefers-reduced-motion` sets every duration to zero.

`ui/tooltip.ts` replaces the browser's `title` tooltips. On first hover it moves an element's `title` to `data-tip`
(keeping an `aria-label` for icon-only buttons), so markup keeps using `title`. A trailing shortcut such as
`(Alt+A)` is drawn as keycaps. The first tooltip waits 450 ms and the next one within half a second is instant.
Holding Alt shows each visible Alt shortcut as a keycap on its button.

### Browser state

- **`localStorage`**, always through `storage.ts`, which survives unavailable storage. Every key is a row in
  `src/keys.ts` with its scope, and sync, backup and the tab merge read that table rather than the key's name:
  - *synced*: what was built, shared by every device through the server, in backups, merged across tabs: settings
    (`tickr:settings:v2`: theme, watchlists, tool preferences…), flags, saved layouts, indicator templates, scripts,
    the screener's setup, the holdings' manual order, and drawings (`tickr:drawings:v1:<symbol>`). A `tickr:` key no
    row names belongs to another version and is carried as synced rather than dropped.
  - *local*: how this browser is looking at things, in backups and merged across tabs but never on the server: the
    open chart (`tickr-chart`: panes, layout, the sidebar and the active watchlist, which `store.ts` splits off the
    settings on save and reads back with them), which side views and panels are open or collapsed, folded legends,
    the portfolio panel's range, period, chart mode, statement and sort, and which portfolio it shows. So switching symbol on one device changes
    nothing on another, and a device keeps its chart through a sync; saved layouts, templates and drawings still
    reach every device. An install from before the chart had its own key finds it in the settings, as a restore of
    an older backup does, and writes it out split at once.
  - *copy*: this browser's copy of what the server owns (alerts, the alert log, trades, portfolios), in backups, last writer wins
    across tabs.
  - *state*: sync, trade and restore bookkeeping (`tickr-sync`, `tickr-sync-base`, `tickr-autosave`,
    `tickr-trades-*`, `tickr-portfolios-outbox`, `tickr-restore-*`); never leaves the browser.
  - *cache*: fetched again when missing (the US trading calendar, the watchlist's last prices and fundamentals, shown
    dimmed until live ones arrive, splits, the portfolio chart's last history); neither synced nor backed up, and
    dropped by `storage.ts` to make room when a full storage refuses a setting, before it warns.
  `store.ts` migrates older shapes.
- **IndexedDB:** the latest 1,000 bars of the 60 charts loaded last (`savedCharts.ts`).
- **Backup** (`backup.ts`): exports and restores every synced, local and copy key as one file.
- **Sync** (`settingsSync.ts`, `server/settings.ts`, `shared/settings.ts`): with the server, the synced entries are
  kept in `data/settings.json` and shared by every device. An entry the server holds that the table doesn't sync (left
  by an older version) is taken by no device and removed by the next send. Each device stores a
  fingerprint of every entry as of its last sync, so it can tell its own changes, restores included, from another
  device's. Changes go up 1.5 s after a write as a delta against the server's version; a stale version gets 409 and the
  current copy, and the device merges and resends. A device's first sync takes the server's copy, so a new device
  doesn't replace a setup with its defaults. Another device's changes are applied only right before a reload, because
  the app reads its settings once at start and would otherwise write its older copy back: a hidden page reloads on its
  own, a visible one asks. Each device also keeps every entry's text as of its last sync (`tickr-sync-base`, entries up
  to 256 KB), and an entry changed on both sides is merged three ways (`jsonMerge.ts`): objects field by field, lists
  of items with a `uid` or `id` by item (additions from both, removals unless the other side edited the item, either
  side's reordering), other lists by position while their lengths agree. A field changed on both sides to different
  values takes this device's. A page that hasn't reloaded keeps its base at the version it started from, so its later
  saves carry only what changed in it. Larger entries and ones that aren't JSON go to the last writer. With auto-save off (per device, `tickr-autosave`),
  changes wait for Save or Ctrl+S: a sync then sends nothing, takes only entries not changed here, and keeps the
  server's fingerprint for the unsent ones so they still count as changed.

**Alpaca requests.** Multi-symbol bars come in pages well below `limit`, so `listings` follows `next_page_token`; `actionsMany` asks for many tickers at once and keeps each one's answer for a day. The stock hub forgets quotes nothing watches, so an old price can't reach a paper order or an alert.

**Missed bars and pushes.** Watchlist and study alerts remember the last closed bar they checked (`*-seen.json`). After downtime or a dropped connection they check the bars they missed and fire once, for the newest hit; a paused alert starts afresh. Web Push messages carry no text, so `public/sw.js` reads `/api/alerts/log` and shows everything new since the last push, keeping the list in Cache Storage.

**Alerts with several conditions.** The alert's own condition stays where it always was and the rest are in `also` (`AlertTerm[]` in `shared/alerts.ts`), so alerts saved before need no migration, and a tab from before this saves the field back untouched, since edits spread the stored alert. Without an indicator the price engine judges all of them on one price. With one, `Combined` in `src/studyAlerts.ts` judges them on bars:

- The shortest timeframe leads, following TradingView's documented rule that the lowest one sets the frequency. TradingView doesn't document crossings or re-arming, so the rest is tickr's choice.
- At a lead bar's close, every condition is read as of that moment: price and drawn lines on the lead bar, each indicator on the last bar of its own timeframe that had closed by then. A cross holds for the bar it happened on.
- On ticks, each is read on its forming bar against the bar before, as `ta.crossover` does, so a cross that reverses stops holding.
- It fires at most once per lead bar, and a repeating one re-arms with the next.
- Feeds of two timeframes roll over separately, so a close waits up to 10 s for a longer bar that should have ended with it.
- After downtime the missed lead bars are judged the same way, once every timeframe has loaded, and the newest hit fires.

**Filings in alerts.** A study alert on a Fundamentals indicator gets its filings from the `FundamentalsService` the info panel uses, through `filings` on `StudyAlerts`. Each stream with one asks every hour (the service's copy lasts 12). `study-alert-seen.json` also keeps the newest filing each alert has seen, under `filed|<id>`: a newer one moves that alert's cursor back to the filing, so a figure that crosses on it is found although its bars were already checked. While SEC can't be reached only those alerts wait; the rest of the stream runs.

**Official closes.** Live day bars on the free feed come from IEX, which never sees the official close and only a fraction of the volume (AAPL on 2026-10-30: 344.77 and 1.9M against 344.63 and 68M). So 16 minutes after each close, once full-market history has caught up, `settleDays` in `aggregate.ts` replaces the bar with the one from history, and does so again after after-hours trading ends: on 2026-11-02 AAPL's history first held a 40-share print at 339.31, and the official closing auction's 338.32 only later.

**Portfolio trades** don't go through settings sync. The server keeps them in `trades.json`, and `TradeBook` sends only what each device changed, as trades set and ids removed, so a window that hadn't seen another device's trade can't delete it. The server answers once a change is on disk, so a device only drops its own copy of what's safe; a change it can't save is refused and stays in the outbox, which tabs on one device share. Each store has an id, so a device that meets a new one, after the server's data was lost for instance, sends the trades only it holds. The store also keeps the ids deleted from it (`removed`), so a device that hadn't heard can't bring a trade back by editing or resending it. A restored backup replaces the server's trades, waits in the outbox if the server is down, and is the one thing that can bring a deleted trade back (`replace`, applied once and in one step by the server). Holdings from before trades had dates seed only an empty store. `.claude/skills/verify-trade-sync` model-checks these promises against every order of events, within bounds. What's accepted: a restore means replace, so one waiting offline replaces what another device saved before it landed; a second tab left open across a restore can still race it; and a server whose whole store is wiped forgets `removed`, so a device can offer a deleted trade again.

**Watchlist alerts** sync the same way: `{set, remove}` changes, so a stale tab can't erase another device's alert. An edited rule, a symbol newly on the list, or a paused alert starts afresh.

**Several portfolios** travel with the trades, in the same store, version and requests. A trade's optional `portfolio` is an id, and `portfolios` lists `{id, name}`. No trade was rewritten for this: one without the field is in the first portfolio, whose id is `''` and which is listed only once renamed. Moving a trade back there writes `''`, because a missing field means the sender said nothing, and the store then keeps the portfolio it holds (`keepPortfolio`). That is how a page or a program from before portfolios can save a trade without resetting it; a value that isn't a string counts as missing too, and the request still succeeds. Deleting a portfolio only takes it off the list. Its trades keep the id and count in the first portfolio (`inKnownPortfolios`), so a trade another device adds meanwhile can't be lost, and undo is listing it again. A new store is offered the portfolios it lacks, and where a trade belongs if it got the trade back without that. A backup lists its portfolios even when there are none; one without the list is from before them, so its trades replace the store's but stay in the portfolios they're in. The list itself has no `removed`: a rename that arrives after a delete brings the portfolio back, empty or with the trades that still name it. `shared/portfolio.ts` matches sales to purchases within each portfolio. `Outbox` (`src/outbox.ts`) holds what a device hasn't sent, for trades and for portfolios.

**The portfolio alert** is one rule for all portfolios together, so a save replaces it and the last writer wins. The server watches the held symbols while a rule exists, paused or not, so an edit is judged on warm quotes at once; a newly watched symbol set (a start, the first rule, a trade in a new symbol) is judged once every symbol has answered or 30 s have passed, so a half-priced portfolio never fires. A start only records where things stand. Everything is armed when a rule is saved, so one saved past the line fires at once, which is also the sign that it works. State is in memory: the day boundary re-arms by itself as the change resets.

## Toolchain

| Tool | Role | Not its role |
|---|---|---|
| `tsc` | Type-checks only (`--noEmit`): the app with DOM types, then `server/` without them, so shared code can't reach the DOM | Emitting JavaScript |
| Vite | Dev: serves `src/` as native ES modules, strips types per request, hot reload, mounts the API. Build: bundles, minifies, hashes file names, turns each dynamic `import()` into a chunk, builds the module worker (`new Worker(new URL(…), { type: 'module' })`) and inlines `?raw` imports (the bundled `.pine` files) | Type-checking; anything at runtime |
| Node | Runs `server/` straight from `.ts` with built-in type stripping, so the server has no build step. Hence erasable syntax only (no enums, no parameter properties) and explicit `.ts` imports | — |
| Vitest | Runs the tests through Vite's transform, against the sources | — |
| jsdom | A DOM for tests of panels, chosen per file with `// @vitest-environment jsdom`; never in a build | — |

| Command | What it runs |
|---|---|
| `npm run dev` | Vite with the API plugin |
| `npm test` | Vitest: the engine (`src/chart/testkit.ts` runs the real chart on a fake browser), data, indicators, Pine, server and UI logic |
| `npm run typecheck` | `tsc` for the app, then for `server/` |
| `npm run build` | Typecheck, then `vite build` |
| `npm run size` | Startup JS gzipped, failing past 150 KB |
| `npm run lint` | The rules a machine can check (`scripts/lint.ts`), and docs naming what doesn't exist |
| `npm run check-scripts` | Lists bundled scripts whose authors have published a newer version; `-- --update` rewrites them for review |
| `npm start` | Production server |
| `npm run release` | Builds the downloads in `release/`; `npm run release patch\|minor\|major` publishes the next version on GitHub |

The `.githooks/pre-push` hook runs typecheck, test, build and size before every push; there is no hosted CI.
Indicator fixtures are regenerated with Python and TA-Lib as `scripts/reference/README.md` describes.

## Where things live

```
src/
  main.ts            app shell: wires panes, toolbar, dialogs, sidebar, alerts, scripts
  pane.ts            one chart: data loading, live updates, history paging, comparisons, replay
  paneGrid.ts        the charts on screen and the active one; layouts.ts arranges them
  store.ts           settings, watchlists, templates: localStorage with migrations (storage.ts guards access)
  styles.css         the look: the colour, radius, shadow and timing scales are variables on :root, for both themes
  motion.css         how controls respond: pressed states, dialog and menu transitions, tooltips, reduced motion
  scripts.ts         the user's scripts and the bundled community ones, compiled and registered as indicators
  alertCenter.ts     alert list, dialogs, firing; alertSync.ts keeps it in step with the server
  portfolio.ts       the trades in this browser; `tradeBook.ts` keeps them and the portfolios with the server, through `outbox.ts`
  chart/             engine: Chart.ts (render + input), scales, legend, drawings, shapes, chart types
  data/              DataFeed and providers, resampling, sessions and market hours, caches
  indicators/        kernels, registry (catalog), runner, worker runner, reference fixtures
  pine/              lexer, parser, link, compile, runtime, lib/ta/matrix/strategy, bundled scripts, worker
  ui/                dialogs and panels, each loaded on first use through lazy()
  staleBuild.ts      a page left open across an update can't load the old build's files; it reloads onto the new one
server/              HTTP + SSE API, Alpaca client and hub, alert service, push, webhooks, paper trading
shared/              wire types and pure logic used by both sides (alerts, portfolio maths, paper trading, script hashes)
public/sw.js         service worker that shows push notifications
scripts/             startup-size check; reference/ generates indicator fixtures with TA-Lib
```
