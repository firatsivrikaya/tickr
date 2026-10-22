# Architecture

How tickr is put together, as of October 2026. For each subsystem's internals see [technical.md](technical.md); for
the rules every change follows see [AGENTS.md](../AGENTS.md).

## What it is

tickr is a self-hosted charting app for crypto, US stocks, and index, commodity and forex trackers. It has three
parts, all TypeScript with zero runtime dependencies:

- **The browser app** (`src/`): the chart engine, drawn on Canvas 2D from scratch, plus indicators, a
  Pine-compatible script engine, the data feeds and the UI.
- **A small Node server** (`server/`): it holds the Alpaca keys, shares upstream connections between tabs, and
  evaluates alerts around the clock.
- **Code shared by both** (`shared/`): the wire types, and the pure logic of alerts and paper trading.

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
  subgraph Server["tickr server (Node, no build step)"]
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

The browser talks to Binance directly: its API is public and keyless. Everything that needs a key, or benefits from
one shared connection, goes through tickr's server. Without the server (a static deploy), crypto charts and
browser-side alerts still work. US stocks and server alerts don't.

## Layers in the browser

| Layer | Directory | Owns | Knows nothing about |
|---|---|---|---|
| App shell | `main.ts`, `paneGrid.ts`, `layouts.ts`, `ui/` | Toolbar, dialogs, sidebar, the grid of charts, settings | How bars are fetched or drawn |
| Pane | `pane.ts` | One chart's symbol, interval, indicators, live subscription, history paging, replay | Pixels; provider details |
| Chart engine | `chart/` | Scales, rendering, input, drawings, chart types | Where data comes from |
| Indicators | `indicators/` | Streaming kernels, the catalog, runners | The DOM (the server runs this code too) |
| Script engine | `pine/` | Lexer, parser, linker, compiler, runtime, Pine's libraries | The DOM (it runs in a worker and on the server) |
| Data | `data/` | The `DataFeed` interface and every provider behind it, resampling, sessions, caching | The UI |

Dependencies point down this table only. `chart/` never imports `data/` providers, and nothing outside `data/` knows
which provider serves a symbol.

## The core abstractions

**`DataFeed`** (`data/types.ts`): `fetchCandles`, `subscribeCandles`, `subscribeTickers`, `searchSymbols`, and
optionally `sessions` and `exchangeZone`. Every source implements it, and wrappers compose it:

```mermaid
flowchart TB
  C[CompositeFeed<br/>routes by symbol market] --> R1[ResamplingFeed] --> B[BinanceFeed]
  C --> R2[ResamplingFeed] --> S[StocksFeed → tickr server → Alpaca]
  C --> I[IndexFeed]
  I --> R3[ResamplingFeed + market hours] --> H[perp feed → tickr server → Hyperliquid]
  I --> S
  I --> R4[ResamplingFeed] --> F[FredFeed]
  C --> SP[SpreadFeed<br/>formulas over other symbols] --> C
```

Symbols are ids such as `BINANCE:BTCUSDT`, `NASDAQ:AAPL`, `INDEX:NDX` or `SPREAD:…`. `ResamplingFeed` builds any
interval from a provider's native ones. It also cuts regular-hours bars, and session bars for the trackers.
Extras that only one market has (order book, footprint, funding, liquidations, news, fundamentals) are
`MarketExtras`. `CompositeFeed` asks the market's own source for them directly.

**`Kernel` / `Study` / `StudyRunner`** (`indicators/`): every indicator is streaming. `step(x, commit)` either
advances the state by one closed bar (`commit = true`) or previews the forming bar without changing anything. A live
tick re-runs only the preview, so its cost is O(1) or O(period) per indicator, never a full recompute.

**`IndicatorDef`** (`indicators/registry.ts`): one record per indicator. It holds the inputs, the series styles,
levels and fills, and `create(params, ctx) → Study`. Built-ins and compiled Pine scripts produce the same shape, so
the chart, the legend, the settings dialog and alerts treat them alike.

**Drawings** (`chart/drawings.ts`) are stored in time and price, never in bars or pixels. So they survive zoom,
history loads and interval changes, and the server can evaluate alerts on them.

## Key flows

### Opening a chart

```mermaid
sequenceDiagram
  participant P as Pane
  participant D as ChartData
  participant F as CompositeFeed
  participant C as Chart
  P->>D: open(symbol, interval, regularHours)
  D-->>P: early: memory, or IndexedDB from the last visit
  P->>C: setCandles(early) (paints in ~15–85 ms)
  D->>F: fetchCandles (newest page)
  F-->>D: confirmed bars
  D-->>P: latest
  P->>C: setCandles(latest), indicators recompute
  P->>F: subscribeCandles (live)
```

The cached copy paints first and the network catches up. Responses to an older request are dropped (`loadToken`).
Watchlist symbols and the active chart's favourite intervals are prefetched, so switching to them is a memory hit.

### A live tick

1. The feed calls the pane with the forming bar.
2. The pane updates the last candle, and each `StudyRunner` previews that one bar.
3. The chart is `invalidate()`d, and one `requestAnimationFrame` repaints.

Script indicators preview in the worker. If ticks arrive faster than it answers, only the newest waits.

### A Pine script

```mermaid
flowchart LR
  Src[source] --> Bundle[bundleLibraries<br/>appends imported libraries]
  Bundle --> Lex[lexer] --> Parse[parser → AST] --> Link[link<br/>merges libraries as alias::name]
  Link --> Comp[compile → closures + IndicatorDef]
  Comp --> W[[runs in the worker]]
  Comp --> Srv[[or on the server, for alerts]]
```

A script is compiled once in the page, to get its inputs and plots for the UI. It is then run in the shared worker.
Alerts on scripts send the same bundled source to the server, keyed by its hash.

### An alert

1. The browser saves alerts to `/api/alerts`. When that endpoint answers, the server is the only evaluator, so an
   alert never fires twice.
2. The server subscribes to prices for the alerted symbols (the stock hub, Binance and Hyperliquid streams).
3. It evaluates the pure rules in `shared/alerts.ts`: price, drawn lines, indicators, scripts and watchlist rules.
4. It records each firing and notifies by Web Push and by the configured webhooks.
5. Open tabs see the firing through the shared SSE stream.

## Decisions that shape everything

| Decision | Why | Consequence |
|---|---|---|
| Own chart engine on Canvas 2D | No third-party charting library; full control of performance and of TradingView-like behaviour | ~9k lines in `chart/`, with measured frame budgets |
| Zero runtime dependencies | Small, auditable, fast startup | Utilities (formatting, time zones, Web Push encryption) are written here |
| Streaming indicators with commit/preview | A tick must cost O(1) per indicator | Every kernel has a preview path that must not mutate; `runner.test.ts` checks streaming equals recompute for every indicator |
| Independent reference values | Indicators must match the published maths | `scripts/reference/generate.py` (TA-Lib or a plain loop) produces fixtures `reference.test.ts` checks |
| Pine engine written here | No runtime dependence on TradingView | Compiler to closures; libraries come from the user's own saved scripts, never fetched |
| Server shares `src/` code | Alerts must see the same bars and values as the chart | `src/data`, `src/indicators`, `src/pine` stay DOM-free; the server typecheck enforces it |
| Erasable TypeScript on the server | No build step: `node server/index.ts` | No enums or parameter properties in server-reachable code; imports with `.ts` |
| One SSE stream per tab | Browsers allow six HTTP/1.1 connections per site | `serverStream.ts` reference-counts interests and reconnects with the new set |
| Cache first, network second | 100 ms per action, 200 ms to first paint | `ChartData` (memory → IndexedDB → network), prefetching, lazy-loaded panels |
| Data sources without accounts | Free and unlimited for every user | Binance, Alpaca free (keys of the operator), Hyperliquid perps as index stand-ins, FRED |

## Performance budgets

These are enforced by measuring, not by a tool. A change that breaks one isn't done.

- **Each action** shows its result within 100 ms. **Opening the app** paints within 200 ms (about 85 ms from
  IndexedDB on a reopen).
- **Pan, zoom and crosshair** take under 8 ms of tickr's work per frame, with 20,000 bars and 10 indicators. Render
  cost follows the visible bars.
- **Startup JavaScript** is 130 KB gzipped today, with a 150 KB backstop that `npm run size` enforces. The Pine engine,
  the drawing tools, the heatmap and the panels load when first used.

## Where things live

```
src/
  main.ts            app shell: wires panes, toolbar, dialogs, sidebar, alerts, scripts
  pane.ts            one chart: data loading, live updates, history paging, comparisons, replay
  paneGrid.ts        the charts on screen and the active one; layouts.ts arranges them
  store.ts           settings, watchlists, templates: localStorage with migrations (storage.ts guards access)
  scripts.ts         the user's scripts and the bundled community ones, compiled and registered as indicators
  alertCenter.ts     alert list, dialogs, firing; alertSync.ts keeps it in step with the server
  chart/             engine: Chart.ts (render + input), scales, legend, drawings, shapes, chart types
  data/              DataFeed and providers, resampling, sessions and market hours, caches
  indicators/        kernels, registry (catalog), runner, worker runner, reference fixtures
  pine/              lexer, parser, link, compile, runtime, lib/ta/matrix/strategy, bundled scripts, worker
  ui/                dialogs and panels, each loaded on first use through lazy()
server/              HTTP + SSE API, Alpaca client and hub, alert service, push, webhooks, paper trading
shared/              wire types and pure logic used by both sides (alerts, paper trading, script hashes)
public/sw.js         service worker that shows push notifications
scripts/             startup-size check; reference/ generates indicator fixtures with TA-Lib
```
