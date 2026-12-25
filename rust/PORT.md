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
| Window toolkit | the browser's own | Done in `ui/`: nodes laid out, drawn and asked what is under the pointer |
| What the app asks of the server and the markets | `src/data/`, `paperClient.ts` | Done in `client/` |
| What the app remembers, settings, sync between devices, trades | `src/store.ts`, `settingsSync.ts`, `tradeBook.ts` | Done in `app/`: 2,548 answers |
| The app: charts, panels, dialogs, menus, keys, commands, replay, reports | `src/main.ts`, `pane.ts`, `src/ui/` | Done in `app/`: unit tests, and `compare/words.sh` plays the same steps to both apps and compares every word on 32 screens. Settings of every indicator, bundled script and drawing tool: 317 windows, each field changed alone, in `tests/windows.rs` |
| The window, starting the server, updates, packing | `server/desktop.ts`, `updates.ts`, `scripts/release.ts` | Done in `app/`: driven on a hidden desktop with `compare/desk.sh`, a whole update with `compare/updates.sh` |

## Running it

- `./pack.sh` builds `target/tickr`, one program of 25 MB that needs nothing beside it. `target/tickr` opens the app, and
  starts the server when none answers on port 8787. `tickr serve`, `mcp`, `install` and `update` do what they say.
- The server goes on when the window closes, so that alerts still fire. It keeps its data where today's downloads do, in
  `~/.local/share/tickr`, and the app its own in `desktop/` there. `TICKR_HOME`, `PORT` and `TICKR_SERVER` change that.
- A tickr that already runs on that port is used as it is, today's as well.
- Started for the first time beside an earlier tickr's `data/`, the app opens `/move` in the browser that one used. The page
  sends everything the browser remembers for that address, and the app takes it as it is, sync state too, and starts anew
  (`app/src/moving.rs`, `server/src/moving.rs`). `tickr-moving` stays until that is done, so a crash only does it again. The
  server's own data and `.env.local` are where they were. `compare/moving.sh` checks it with today's tickr in Chromium.
- `./pack.sh 0.2.0 key.pem` makes a signed release for Linux and Windows. Nothing has been published.

## What isn't the same, or isn't known

- Linux, on Wayland and X11, Windows and the Mac. Not signed for either, so both warn on the first start. No phone layout.
- It has run against made-up markets, and by hand against the real Binance, Hyperliquid and OKX. A real Alpaca key loads
  charts and prices. Whether two tickrs at once both get its live prices isn't known.
- A position's account size and risk are asked for in one window, where today's asks one after the other.
- The words `compare/words.sh` still lists are wording that names the browser, dates written as `2026-12-22`, how many rows of
  a list fit, and figures that move with the clock.
- Volatilities the app works out itself are grey in the options table, where today's are in italics.
- Settings changed on another device apply by themselves, where the browser asks first.

## Rules of the port

- `cargo` comes from `mise` (`mise exec -- cargo test`). `mise.toml` is in this folder.
- Before a commit: `cargo fmt`, `cargo clippy --all-targets` without warnings, `cargo test`.
- `./answers.sh [name]` runs `answers/<name>.mjs`, which asks today's TypeScript and writes `<crate>/tests/<name>.json`.
  The Rust test of the same name asks the same questions. After a check first passes, break the code on purpose and see it
  fail.
- `decisions.tsv` has a row for each finished unit.
- Crates only for what is unsafe or wasteful to write by hand: TLS, windows and GPU, font shaping, cryptography for Web
  Push. JSON, HTTP, Pine, the chart and the indicators stay ours. They are
  `rustls` with `aws-lc-rs`, `cosmic-text`, `image`, `winit`, `softbuffer`, `arboard` for the clipboard and `signal-hook`.
- `unsafe` is denied.
- The branch is `rust` on GitHub.

## Windows and the Mac

- `compare/real.mjs` uses the app as a person would on a real one: charts from Chrome, keys, an alert, an update. It passed on
  GitHub's Windows Server 2025 and an Intel Mac, with `compare/real.yml`. On Apple's own processors, an earlier build passed
  all of it but the alert, which the check itself read wrong.
- `./mac.sh` builds `tickr.app` on a Mac, for both kinds of processor in one.
- `./linux.sh` builds for Linux systems with glibc 2.31 or later. Plain `cargo build` makes one for the system it runs on:
  here that needs glibc 2.43, which Debian 12 refused.
- `./windows.sh build` makes `tickr.exe` on Linux with llvm-mingw. It is one file and needs only what Windows has.
- What differs between systems is in `base/src/system.rs`, `server/src/line_in.rs` (the way in for AI clients) and `zones.bin`.
- `POST /api/stop` ends the server, as Windows has no signal for a program without a terminal. Linux uses it for updates too.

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
- `node bench/scripts.mjs` (built by `rolldown`, see its first line) races every bundled script against today's, whose
  engine Node has compiled by then. Over 20,000 bars on an i7-11700K, all of them take 5.9 s against 8.5 s today. Rust is
  faster on 60 to 62 of 62 from run to run: `cipher-b` and `smart-money-concepts` are level.
- A value is written field by field (`Value::put`). One made in passing and copied whole makes the processor wait for the
  parts it was just made of, which took most of the time an instruction needs. `Value::copy_from` takes one from where it lives for the same reason:
  it halved scripts that read many fields of objects. Sampling the machine code showed both.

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
  changed, so nobody has to say what did. Within a tile it paints the area that holds what differs. A test paints 400
  random pictures over older ones and holds each against one painted whole.
- `cargo run --release -p tickr-paint --example frames -- 2560 1440 1.25 picture.ppm` times it and saves the picture.

Finished pixels for 20,000 bars and ten indicators, on an i7-11700K, middle values. All three
run in turn on 24 December 2026, Blood at `6f7f692`:

| | Today | Blood | Rust |
|---|---|---|---|
| Opening it, 1040 × 776, indicators worked out | 26 ms | 9.4 ms | 6.5 ms |
| A step of panning, 1040 × 776 | 5.0 ms | 1.2 ms | 0.9 ms |
| The same, 2560 × 1440 | | 3.8 ms | 1.9 ms |
| The same, 3840 × 2160 | | 7.6 ms | 3.7 ms |
| Moving the crosshair, 1040 × 776 | 0.18 ms | 0.06 ms | 0.14 ms |

## The app

- `App` holds everything and never touches a window. `Shell` turns input into changes of it and paints pixels. What needs a
  real window goes out as a `Want`. Tests, `examples/look.rs` and the window drive the same `Shell`.
- Every event builds the window's nodes anew (`views.rs`). A node carries an `Act`, a change to the app. Dialogs are
  `Dialog` objects in a stack, reached by their type with `App::with`.
- Other threads reach the app through `Mail` alone: `ask` finds something out elsewhere and goes on here, `gather` hands over
  what came too often to look at each. Everything asked for a chart carries the chart's `turn`, so late answers are dropped.
- Pixels go straight into the screen's own buffers, which take turns. `Shell::paint` is told how many pictures old one is and
  paints what differs from that picture. Copying from a buffer of our own took longer than painting.
- `compare/look.sh rust|today steps.txt` plays steps to either app without a window and takes pictures. `compare/desk.sh` does
  it to the real window under a hidden sway. `IME=pinyin` types through Fcitx, tried with
  Pinyin and Hangul. `LIVE=1` goes to the real markets, `X11=1` through Xwayland.

## The whole app, measured

`compare/race.sh 5` on an i7-11700K: today's tickr as Node and a Chromium window, Blood's as its two programs, the Rust one
starting its own server, the same made-up markets, taking turns. Middle of five runs, 1360 × 820.

| | Today | Blood | Rust |
|---|---|---|---|
| From nothing to a chart on screen | 924 ms | 243 ms | 160 ms |
| The window opened again, the server still up | 324 ms | 259 ms | 11 ms |
| Key pressed to another symbol's chart, fetched ahead by all | 9.8 ms | 1.5 ms | 2.3 ms |
| Memory of the window | 442 MB | 140 MB | 34 MB |
| Memory of the server | 105 MB | 35 MB | 19 MB |
| Processor at rest, window and server | 0.2% and 0.1% | 0.3% and 0.2% | 0.1% and 0.1% |

The first line is mostly the made-up sources answering. The Rust time for a switch ends when the picture was handed over.
A step of panning in the real window, everything included, takes 1.4 ms at 1360 × 820, 2.2 ms at 2560 × 1440 and 3.6 ms at
3840 × 2160.

## The server against today's

Five runs each in turn on made-up sources, on an i7-11700K with other work going on. Middle values, from `compare/serve.sh bench`.

| | Today | Rust |
|---|---|---|
| Start to first answer | 368 ms | 31 ms |
| Processor time to start | 740 ms | 130 ms |
| Memory once running | 168 MB | 22 MB |
| Memory after 9,000 requests | 278 MB | 25 MB |
| Processor time for 1,000 bars | 0.87 ms | 0.48 ms |
| Wait for 1,000 bars | 1.25 ms | 0.56 ms |
| Processor time for 100 KB of settings | 0.99 ms | 0.79 ms |
| Processor use while only watching | under 0.1% of a core | 0.1% |
