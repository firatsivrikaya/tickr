# AGENTS.md

Rules for anyone (human or AI agent) working on tickr.

## What this is

A self-hosted market charting app. The chart engine is written from scratch on Canvas 2D. Market data comes from Binance's public API through the `DataFeed` interface.

## Product principles

tickr is **free, unlimited, performant, production-grade, and fast**. Every change is judged against these.

- **Free:** no accounts, paywalls, trials or upsells. Every feature works for everyone.
- **Unlimited:** no artificial caps on indicators, panes, drawings, watchlist size, symbols or history depth. The only limits are what the data source provides and what the device can handle.
- **Fast:** treat performance as a feature, with the budgets below. A change that breaks a budget isn't done.
- **Production-grade:** handle every failure path, with no blank screens, uncaught errors, or console noise. Network loss recovers on its own.

## Hard rules

1. **No comments unless there is a really good reason.** A comment is allowed only when the code cannot say it itself: a non-obvious *why*, a workaround for a platform quirk, or an invariant that is easy to break. Never restate what the code does. No JSDoc on self-explanatory functions, no section banners, no commented-out code, no TODOs. Prefer a better name or a smaller function over a comment.
2. **Zero dependence on TradingView, of any kind.**
   - **No code:** no `lightweight-charts`, no Charting Library or Trading Platform, no widgets, embeds or iframes, no Pine Script runtime.
   - **No services:** no TradingView APIs or endpoints (quotes, symbol search, screeners, news, ideas, calendars, logos) and no scraping of tradingview.com.
   - **No protocols or formats:** don't mimic TradingView-specific interfaces, such as the UDF datafeed protocol or the Charting Library's `IDatafeed`/`IBasicDataFeed` shapes. Data comes in through our own `DataFeed` interface.
   - **No assets:** no fonts, icons, images, color themes or copy taken from TradingView.
   - Public indicator *concepts* and formulas (SMA, RSI, ATR…) are general knowledge. Implement them from the math, never by porting TradingView source.
3. **No third-party charting library.** Rendering lives in `src/chart/` and stays ours.
4. **Zero runtime dependencies.** `dependencies` in `package.json` stays empty. Dev tooling is limited to Vite, TypeScript and Vitest. Ask before adding anything.
5. **No secrets in the repo.** Data sources must work without API keys, or read keys from the environment.

## Performance budgets

- **Frame time:** pan, zoom and crosshair stay at 60 fps (under 8 ms of our work per frame) with 20,000 loaded bars and 10 indicators on a mid-range laptop. Render cost scales with *visible* bars, never with loaded bars.
- **Live ticks:** a tick is O(1) or O(period) work per indicator. Never recompute whole series on every tick.
- **Hot paths:** `render()` and its draw helpers don't allocate arrays or objects per bar. Batch canvas state changes, for example one `fillStyle` per color pass.
- **Bundle:** no UI frameworks. The JS bundle stays under 100 KB gzipped.
- **Startup:** first chart paint within 1 s of the data arriving.
- **Network:** never block rendering on a request. Cancel or ignore stale responses (see `loadToken` in `main.ts`). Back off on failures.
- When you touch rendering or indicator code, measure before and after (the Performance panel, or a timing harness) and report the numbers.

## Commands

```sh
npm run dev        # dev server
npm test           # unit tests (vitest)
npm run typecheck  # tsc --noEmit
npm run build      # typecheck + production build
```

Before calling work done, run `npm run typecheck`, `npm test` and `npm run build`. For UI or rendering changes, also look at the result in a browser.

## Layout

```
src/
  chart/        Chart engine: Chart.ts (render + input), scales, format, theme, drawings
  data/         DataFeed interface (types.ts) and the Binance implementation
  indicators/   math.ts (pure functions) + registry.ts (what the UI can toggle)
  ui/           Watchlist, symbol search
  store.ts      localStorage persistence
  main.ts       App wiring
```

## Conventions

- TypeScript strict mode. Match the surrounding code: 2-space indent, single quotes, semicolons, lines up to about 120 characters.
- **Indicators**
  - Math goes in `src/indicators/math.ts` as pure functions over `number[]`. Each function returns an array aligned with its input and uses `NaN` during warm-up.
  - Build new indicators from the existing primitives (`sma`, `ema`, `rma`, `stdev`, `trueRange`, `highest`/`lowest`, `pivotHigh`/`pivotLow`, `crossover`) rather than re-implementing them.
  - Follow Pine Script semantics where they exist (for example, `rma` = Wilder smoothing seeded with an SMA).
  - Every new function gets a test with hand-computed expected values.
  - To expose an indicator, add it to `INDICATORS` in `registry.ts`. The chart and the menu pick it up from there.
- **Data sources** implement `DataFeed`. Nothing outside `src/data/` may know which exchange is in use.
- **Drawings** are stored in time/price space, never in bar indices or pixels, so they survive history loads, zoom and timeframe changes.
- **Storage:** wrap every `localStorage` access in try/catch. The app must work when storage is unavailable.
- **Rendering:** request repaints through `invalidate()`. Don't call `render()` directly, except on resize, where the canvas is cleared and must be repainted synchronously.
- Commit only when asked.
