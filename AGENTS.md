# AGENTS.md

Rules for anyone (human or AI agent) working on tickr.

## What this is

A self-hosted market charting app. The chart engine is written from scratch on Canvas 2D. Crypto data comes from Binance's public API. US stocks come from Alpaca through our own small server (`server/`), which holds the API keys. Every source sits behind the `DataFeed` interface. The server also evaluates price alerts around the clock and sends Web Push notifications, so alerts fire with the browser closed.

## Product principles

tickr is **free, unlimited, performant, production-grade, and fast**. Every change is judged against these.

- **Free:** no accounts, paywalls, trials or upsells. Every feature works for everyone.
- **Unlimited:** no artificial caps on indicators, panes, drawings, watchlist size, symbols or history depth. The only limits are what the data source provides and what the device can handle.
- **Fast, obsessively:** speed is the product. The budgets below are the floor, not the goal: every change is made as fast as it can be, and anything that feels slow is a bug to fix now. Measure it, find where the time goes, cut it, then measure again.
- **Production-grade:** handle every failure path, with no blank screens, uncaught errors, or console noise. Network loss recovers on its own.

## Hard rules

1. **No comments unless there is a really good reason.** A comment is allowed only when the code cannot say it itself: a non-obvious *why*, a workaround for a platform quirk, or an invariant that is easy to break. Never restate what the code does. No JSDoc on self-explanatory functions, no section banners, no commented-out code, no TODOs. Prefer a better name or a smaller function over a comment.
2. **No runtime dependence on TradingView.** No TradingView code, widgets, embeds, APIs, endpoints, data, assets or Pine runtime may be loaded or called; tickr must keep working if TradingView disappears.
   - **No code:** no `lightweight-charts`, no Charting Library or Trading Platform, no widgets, embeds or iframes, and no TradingView-hosted or third-party Pine runtime. tickr's own Pine-compatible engine (`src/pine/`), written from scratch with no dependencies, is allowed: it runs open-licensed scripts locally on tickr's data.
   - **No services:** no TradingView APIs or endpoints (quotes, symbol search, screeners, news, ideas, calendars, logos) and no scraping of tradingview.com from tickr. Reading tradingview.com while developing (a script's source, licence or behaviour) is fine; nothing of it may be called at runtime.
   - **No protocols or formats:** don't mimic TradingView-specific interfaces, such as the UDF datafeed protocol or the Charting Library's `IDatafeed`/`IBasicDataFeed` shapes. Data comes in through our own `DataFeed` interface.
   - **No assets:** no fonts, icons, images or copy taken from TradingView. Matching TradingView's default colour values (candles, price and session tags) and its system font stack is allowed, since traders expect them; its other visual design isn't copied.
   - Public indicator *concepts* and formulas (SMA, RSI, ATR…) are general knowledge; implement them from the math. Open-source scripts, including ones published on TradingView, may be bundled (`src/pine/bundled/`) or ported, always with credit: keep the author's name, a link to the original and any licence notice in the file, and note the source in `scripts/reference/generate.py`.
3. **No third-party charting library.** Rendering lives in `src/chart/` and stays ours.
4. **Zero runtime dependencies.** `dependencies` in `package.json` stays empty, and the server uses Node built-ins only. Dev tooling is limited to Vite, TypeScript, Vitest, `@types/node`, and jsdom with its types for tests of DOM panels. Ask before adding anything.
5. **No secrets in the repo.** Data sources must work without API keys, or read keys from the environment.

## Performance budgets

- **100 ms per operation:** everything a person does shows its result within 100 ms on a mid-range laptop: switching symbol, interval or layout, adding an indicator, opening a dialog or panel, picking a drawing tool. Opening the app paints within 200 ms. Where the network can't answer that fast, show what's already known (memory, the browser's storage) at once and catch up after.
- **Frame time:** pan, zoom and crosshair stay at 60 fps (under 8 ms of our work per frame) with 20,000 loaded bars and 10 indicators on a mid-range laptop. Render cost scales with *visible* bars, never with loaded bars.
- **Live ticks:** a tick is O(1) or O(period) work per indicator. Never recompute whole series on every tick.
- **Hot paths:** `render()` and its draw helpers don't allocate arrays or objects per bar. Batch canvas state changes, for example one `fillStyle` per color pass.
- **Bundle:** no UI frameworks. Split code out of the startup bundle only where it measurably helps those budgets; `npm run size` reports the startup JS and stops a runaway past 150 KB gzipped.
- **Network:** never block rendering on a request. Cancel or ignore stale responses (see `loadToken` in `pane.ts`). Back off on failures.
  - Ask once for many: requests for several symbols go out together (`batch` or `background` on `CandleRequest`, `/api/us/bars/many`), never one per symbol.
  - Nothing waits on something it doesn't need: independent requests run in parallel, and paged upstream calls are split so their pages don't queue behind each other.
  - Show the last answer at once (memory, `localStorage`, IndexedDB) and replace it when the fresh one arrives.
  - Count upstream calls as well as milliseconds: Alpaca allows 200 a minute for everything (see `docs/limits.md`).
- Measure before and after every change that touches rendering, indicators, loading or the server (the Performance panel, a timing harness, or `curl -w '%{time_total}'` against the API) and report the numbers.

## Commands

```sh
npm run dev        # dev server (the stocks API runs inside it as a Vite plugin)
npm test           # unit tests (vitest)
npm run typecheck  # tsc for the app, then for server/
npm run build      # typecheck + production build
npm run lint       # the rules below that a machine can check, and docs naming what doesn't exist
npm run size       # startup JS size, with a 150 KB gzip backstop (after a build)
npm run check-scripts  # which bundled Pine scripts have newer versions on TradingView (development only)
npm run release    # build the downloads in release/; `npm run release patch|minor|major` publishes the next version
npm start          # production server: serves dist/ and the stocks API
npm run serve      # build, then npm start
```

Before calling work done, run `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` and `npm run size`. A git pre-push hook (`.githooks/pre-push`, set up by `npm install`) runs the same before every push; there is no hosted CI. For UI or rendering changes, also look at the result in a browser.

## What enforces the rules

A rule nothing checks gets broken. When a mistake repeats, add a check here rather than another sentence.

| Rule | Enforced by |
|---|---|
| Braces on every `if`, `else`, `for` and `while` body | `npm run lint` |
| Tables are read with `Object.hasOwn`, not `in`: `"constructor" in TABLE` is true | `npm run lint` |
| `localStorage` only through `storage.ts` | `npm run lint` |
| Numbers and dates are formatted with `numberText` and `dateText`, not `toLocaleString`, which is 40 times slower | `npm run lint` |
| Storage keys are declared in `src/keys.ts`, with where each lives | `npm run lint` |
| Corner radii and shadows in stylesheets come from the scale in `src/styles.css` | `npm run lint` |
| Text is at least 11 px, in weight 400, 600 or 650, and labels are in sentence case | `npm run lint` |
| Hover colours sit inside `@media (hover: hover)` | `npm run lint` |
| Docs name files and npm scripts that exist | `npm run lint` |
| `dependencies` stays empty | `npm run lint` |
| Server code doesn't touch the DOM | `tsc -p server`, which has no DOM types |
| Stored and sent data is validated where it comes in | Review; `isAlert`, `isTrade` and `parseListAlert` are the pattern |
| No needless comments | Review, and the `comment-sicko` agent |

All of it runs in the pre-push hook. To drive the real app, use `.claude/skills/verify-tickr`. After changing trade sync, run `.claude/skills/verify-trade-sync`.

## Layout

The design and each subsystem are described in `docs/architecture.md`; update it when a change alters what it says.

```
src/
  chart/        Chart engine: Chart.ts (render + input), legend, scales, format, theme, drawings
  data/         DataFeed interface (types.ts), Binance, stocks client, composite router, sessions, symbol ids
  pine/         tickr's own Pine engine: compiler, runtime, bundled community scripts
  indicators/   kernels.ts (streaming primitives), registry.ts (indicator catalog), runner.ts, math.ts (batch wrappers)
  ui/           Watchlist, symbol search, indicator dialogs, context menu, prompt
  pane.ts       One chart pane: data loading, live updates, history, comparisons, replay
  store.ts      localStorage persistence and settings migrations
  main.ts       App shell: layout of panes, toolbar, dialogs, watchlist and alerts acting on the active pane
shared/         Wire types shared by the browser and the server (the server also runs src/'s data, indicator, Pine and
                alert code directly, so alerts match the chart; that code can't touch the DOM)
server/         Stocks API (Alpaca client, streaming hub), alert service + Web Push, HTTP routes, production server
public/sw.js    Service worker that shows push notifications for fired alerts
```

## Conventions

- TypeScript strict mode. Match the surrounding code: 2-space indent, single quotes, semicolons, lines up to about 120 characters.
- Every `if`, `else`, `for` and `while` body goes in braces on its own lines, even a single `return`. No `if (x) return;` or `for (…) y();` on one line.
- **Indicators** are streaming. Every kernel in `kernels.ts` has `step(x, commit)`.
  - `commit = true` advances the state by one closed bar.
  - `commit = false` previews the forming bar *without mutating any state*. A live tick re-runs only that preview.
  - In `registry.ts`, kernels are reached through `K` (`new K.Ema(n)`), the namespace `studyLib.ts` exports.
  - Build new indicators from the existing kernels (`Sma`, `Ema`, `Rma`, `Wma`, `Stdev`, `TrueRange`/`Atr`, `Highest`/`Lowest`, `Lag`, `Sum`, `Pivot`, `Cross`…) rather than re-implementing them. Use `NaN` during warm-up.
  - Follow Pine Script semantics where they exist (for example, `Rma` = Wilder smoothing seeded with an SMA). Implement from published formulas, or port open-source script logic under hard rule 2.
  - Every new kernel gets a test with hand-computed values (via the batch wrappers in `math.ts`).
  - To expose an indicator, add it to `INDICATORS` in `registry.ts`. `runner.test.ts` then automatically checks that incremental updates match a full recompute.
  - Every indicator also needs an independent reference in `scripts/reference/generate.py`: TA-Lib where it exists, otherwise a direct loop-based implementation of the published formula. Regenerate the fixtures (see `scripts/reference/README.md`). `reference.test.ts` fails for any indicator without one. When tickr deliberately follows a different convention from TA-Lib (e.g. Pine's warm-up), document it there instead of loosening the tolerance.
- **Data sources** implement `DataFeed`. Symbols are ids such as `BINANCE:BTCUSDT` or `NASDAQ:AAPL`, and `CompositeFeed` routes them by market. Nothing outside `src/data/` may know which provider is in use.
- **Server code** (`server/`) runs on Node's built-in TypeScript support with no build step, so use erasable syntax only (no parameter properties or enums) and import with explicit `.ts` extensions. API keys stay on the server and never reach the browser.
- **Alerts:** the pure logic lives in `shared/alerts.ts` and runs in both places. When `/api/alerts` is reachable the server is the source of truth and the only evaluator; the browser evaluates locally only without the server (a static deploy, or while it's away), so an alert never fires twice. Server state (alerts, log, VAPID keys, push subscriptions) is JSON under `data/` (`TICKR_DATA_DIR`), which git ignores.
- **Drawings** are stored in time/price space, never in bar indices or pixels, so they survive history loads, zoom and timeframe changes.
- **Storage:** reach `localStorage` through `read`/`write` in `storage.ts`, which catch its failures. The app must work when storage is unavailable. Every key is a row in `src/keys.ts` with its scope (synced, local, copy, state or cache), which decides what sync and backups carry; nothing else holds a key string.
- **Rendering:** request repaints through `invalidate()`. Don't call `render()` directly, except on resize, where the canvas is cleared and must be repainted synchronously.
- Commit and push finished fixes without waiting: one commit per fix, through the pre-push checks, no hardcoded patches or workarounds.
