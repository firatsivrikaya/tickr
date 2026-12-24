# Porting all of tickr to Rust

The goal is tickr with no TypeScript at runtime: a native Linux desktop app, its server and everything between them, the
same scope as the Blood port on the `blood` branch. Today's TypeScript is the answer key. A layer is done when it gives
the same answers. Nothing here touches the running tickr, its data, or the `tickr-blood` worktree.

| Layer | From | State |
|---|---|---|
| Dates, New York time, intervals, JSON, number text | `src/data/sessions.ts`, `intervals.ts` | Done in `base/`: 2,260 answers |
| Symbols, formulas, indices, trading hours, bar building | `src/data/` | Done in `market/`: 577 answers |
| Indicator formulas | `src/indicators/kernels.ts` | Done in `study/`: 48 kernels, live and closed |
| Indicator catalog | `src/indicators/registry.ts`, `drawn.ts`, `patterns.ts`, `chartPatterns.ts`, `zigzag.ts` | Done in `study/`: every indicator with every setting changed in turn, 627 cases |
| Runner, higher timeframes, volume profile, screener rules, instances | `src/indicators/`, `src/frames.ts` | Done in `study/`: 62 runs, live, on longer bars and fed by one another |
| Pine lexer and parser | `src/pine/lexer.ts`, `parser.ts` | Done in `pine/`: 469 scripts, 176 of them refused with the same message |
| Pine number formats, colours, timeframes, time zones, sessions, dates | `values.ts`, `zones.ts`, `timeframes.ts` | Done in `pine/`: 4,495 answers |
| Pine's strategy broker | `broker.ts` | Done in `pine/`: 48 random games, 4,450 trades, every fill and metric |
| Pine values, the heap they live in, matrix algebra | `values.ts`, `runtime.ts`, `matrix.ts` | Done in `pine/`: 367 matrix answers, tests of undoing a tick and of collecting |
| Pine compiler, machine, library, drawings, libraries, requests, scripts as indicators | `compile.ts`, `runtime.ts`, `lib.ts`, `ta.ts`, `drawings.ts`, `strategy.ts`, `link.ts`, `slice.ts`, `index.ts` | Done in `pine/`: 543 scripts give the same, all 62 bundled ones among them |
| Alerts, paper trading, portfolio, trades, settings | `shared/` | Done in `shared/`: 379 answers and 963 steps of a paper account |
| HTTP, WebSockets, event streams, gzip and zip | Node's own | Done in `net/`: against gzip, zipfile, Node and the real Binance |
| Feeds: Binance, OKX, Hyperliquid, failover, resampling, indices, formulas | `src/data/` | Done in `feed/`: 1,224 loads and 28 live bars give the same, and the real exchanges answer |
| Server: stocks, alerts, paper account, portfolio, settings, push, channels, MCP | `server/` | Done in `server/`: 1,565 comparisons with today's server on made-up sources, in `compare/` |
| Chart: drawing it, drawings on it, pointer, touch and keys, legend | `src/chart/` | Done in `chart/`: 810 scenes, 424,406 marks, legend and data window, in `compare/draws.sh` |
| Painter: marks to pixels, text | the browser's canvas | Done in `marks/` and `paint/`: areas held against ones worked out by hand |
| Desktop app | `src/ui/`, `main.ts`, `pane.ts` | Not started |

## Rules of the port

- `cargo` comes from `mise` (`mise exec -- cargo test`). `mise.toml` is in this folder.
- Before a commit: `cargo fmt`, `cargo clippy --all-targets` without warnings, `cargo test`.
- `./answers.sh [name]` runs `answers/<name>.mjs`, which asks today's TypeScript and writes `<crate>/tests/<name>.json`.
  The Rust test of the same name asks the same questions. After a check first passes, break the code on purpose and see it
  fail.
- `decisions.tsv` has a row for each finished unit.
- Crates only for what is unsafe or wasteful to write by hand: TLS, windows and GPU, font shaping, cryptography for Web
  Push. JSON, HTTP, Pine, the chart and the indicators stay ours. So far: `rustls` with `aws-lc-rs`, and `cosmic-text`.
- `unsafe` is denied.
- The branch is local. It hasn't been pushed.

## Shapes

- Times are `i64` milliseconds (`date::Time`), prices `f64`, a missing number is NaN.
- `Interval` is a count and a unit, copied freely. Its text form is for people and files only.
- A `Study` writes into one reused `Shown`, so a tick allocates nothing. `commit` closes a bar; without it nothing changes.
- What a study needs beyond the chart's bars comes through the `Outside` trait.
- Colours are `Color(u32)`, red first and strength last.

## The Pine engine

- `compile.rs` turns a script into flat instructions over registers, `machine.rs` runs them. Each place a function or a
  built-in is called from keeps its own state in the frame it is called in.
- A `Value` is 16 bytes. Arrays, maps, matrices, objects and drawings are handles into `heap.rs`, which puts back what a live
  tick changed from one journal and drops what it made. `Study` must be `Send`, so there is no `Rc`.
- The heap is collected between bars, from the variables, their histories and what requests hold. What a built-in keeps
  inside itself (`ta.valuewhen` of a line) is pinned, as a collection can't see it.
- A request for other bars runs the script again over them in a heap of its own, with only the statements it needs, and
  copies the answer over.
- `node bench/scripts.mjs` (built by `rolldown`, see its first line) races every bundled script against today's. Over 20,000
  bars on an i7-11700K, Rust was faster on 51 of 62 and in total, 10.6 s against 11.5 s, on a machine doing other work. The
  slowest against today is the Gaussian channel strategy, at 1.6 times as long. Worth another pass at the end.

## Found in today's tickr

- Pine's `timestamp("01 Jul 2021 13:30 GMT-5")` ignores the `-5`: `parseDate` in `src/pine/zones.ts` doesn't see a zone there
  and adds ` UTC` after it. The Rust one counts the offset. Not fixed on `master`.
- When one price reaches two exits of a paper position, today's `onPrice` (`shared/paper.ts`) fills the second only on the next
  price: `tidyExits` puts copies in the list, and the loop then doesn't find the order it holds. Kept as it is, for parity.

## Learned

- `Math.max` and `Math.min` give NaN when either side is NaN; `f64::max` drops it. Use `number::larger` and `smaller`.
- `toLocaleString` rounds the number as written, not its binary value: 138.8725 becomes 138.873.
- `f64`'s `Display` never writes an exponent. `number::push_number` writes what `String(n)` does.
- A method's or exported statement's position is where its name starts, not its keyword.
- A script nested thousands deep would overflow the stack, so the parser refuses more than 150 levels.

## The chart

- `Chart` holds what is shown and is told of the pointer and keys. It never waits: what others have to do comes out of
  `take_news`, and studies that take longer than 10 ms go on in a thread and call `wake`.
- It draws on two `Canvas`es that write marks down: one that moves with the bars, one that follows the pointer. A painter
  makes pixels of them.
- Every kind of drawing is one `Drawing` with a list of points. `Drawing::read` and `json` keep the saved form of today's.
- `compare/draws.sh [part of a name]` plays the same scenes on both charts and compares every mark.

## The painter

- `marks/` is the `Canvas` that writes marks down, `paint/` makes pixels of them on the processor. A graphics card would
  have cost 90 ms and 100 MB before the first picture, measured with `wgpu` on an RTX 3070.
- `raster.rs` cuts a path into strips of four rows and works out coverage only where its edges pass. `layer.rs` makes quads of
  marks on several threads. `surface.rs` cuts the display into tiles of 64 pixels, and paints only those whose content
  changed, so nobody has to say what did.
- `cargo run --release -p tickr-paint --example frames -- 2560 1440 1.25 picture.ppm` times it and saves the picture.

Finished pixels for 20,000 bars and ten indicators, on an i7-11700K, middle values. Today's and Blood's are from Blood's
`PORT.md`, taken the same way on the same computer:

| | Today | Blood | Rust |
|---|---|---|---|
| Opening it, 1100 × 800 | 22 ms | 9.5 ms | 0.8 ms, the very first 8 ms |
| A step of panning, 1100 × 800 | 4.8 ms | 1.1 ms | 1.0 ms |
| The same, 2560 × 1440 | | 3.7 ms | 1.9 ms |
| The same, 3840 × 2160 | | 7.6 ms | 4.0 ms |
| Moving the crosshair, 1100 × 800 | 0.17 ms | 0.06 ms | 0.30 ms |

## The server against today's

Five runs each in turn on made-up sources, on an i7-11700K with other work going on. Middle values, from `compare/serve.sh bench`.

| | Today | Rust |
|---|---|---|
| Start to first answer | 359 ms | 31 ms |
| Processor time to start | 680 ms | 120 ms |
| Memory once running | 164 MB | 24 MB |
| Memory after 9,000 requests | 267 MB | 27 MB |
| Processor time for 1,000 bars | 0.89 ms | 0.49 ms |
| Wait for 1,000 bars | 1.26 ms | 0.56 ms |
| Processor time for 100 KB of settings | 1.01 ms | 0.82 ms |
