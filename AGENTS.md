# AGENTS.md

Rules for anyone (human or AI agent) working on tickr's desktop app.

## What this is

A market charting app for Windows, Mac and Linux, written in Rust. One program is the window, its server and the connection for AI clients. Crypto data comes from Binance's public API, US stocks from Alpaca through tickr's own server, which holds the API keys. The server also checks alerts around the clock, so they fire with the window closed. How it is built is in `docs/architecture.md`; update it when a change alters what it says.

The version for the browser is on the `master` branch, in TypeScript. None of it belongs on this branch. What compares the two fetches it into `ts/`, which Git ignores.

## Product principles

tickr is **free, unlimited, performant, production-grade, and fast**. Every change is judged against these.

- **Free:** no accounts, paywalls, trials or upsells. Every feature works for everyone.
- **Unlimited:** no artificial caps on indicators, panes, drawings, watchlist size, symbols or history depth. The only limits are what the data source provides and what the device can handle.
- **Fast, obsessively:** speed is the product. The budgets below are the floor, not the goal: every change is made as fast as it can be, and anything that feels slow is a bug to fix now. Measure it, find where the time goes, cut it, then measure again.
- **Production-grade:** handle every failure path, with no blank screens, uncaught errors, or console noise. Network loss recovers on its own.

## Hard rules

1. **No comments unless there is a really good reason.** A comment is allowed only when the code can't say it itself: a non-obvious *why*, a workaround for a platform quirk, or an invariant that is easy to break. A short doc comment on a type or function is fine when its name can't say enough. No commented-out code and no TODOs.
2. **No runtime dependence on TradingView.** No TradingView code, widgets, APIs, endpoints, data or assets may be loaded or called, and don't mimic its interfaces. Reading tradingview.com while developing is fine. Matching its default colours is allowed, since traders expect them. Public formulas are general knowledge. Open-licensed scripts may be bundled in `pine/bundled/`, always with the author's name, a link to the original and any licence notice.
3. **No charting library and no UI toolkit.** The chart, its painter, the window's parts, HTTP, JSON and the Pine engine stay ours.
4. **Few crates.** Only for what is unsafe or wasteful to write by hand: TLS and cryptography, windows and pixels on screen, fonts, images, the clipboard. Ask before adding one. `unsafe` is denied.
5. **No secrets in the repo.** API keys stay in the server's environment file.

## Performance budgets

- **100 ms per operation:** everything a person does shows its result within 100 ms on a mid-range laptop. Where the network can't answer that fast, show what is already known and catch up after.
- **Frame time:** pan, zoom and crosshair take under 8 ms of our work per frame with 20,000 loaded bars and 10 indicators. The cost scales with the visible bars, never with the loaded ones.
- **Live ticks:** a tick is O(1) or O(period) work per indicator. Never work a whole series out again.
- **Network:** nothing waits for a request to paint. Late answers are dropped. Ask once for many symbols. Back off on failures. Alpaca allows 200 calls a minute for everything (`docs/limits.md`).
- Measure before and after a change that touches painting, indicators, loading or the server, and report the numbers.

## Commands

```sh
./pack.sh                                 # builds target/tickr
mise exec -- cargo fmt
mise exec -- cargo clippy --all-targets   # no warnings
mise exec -- cargo test
```

A git pre-push hook (`.githooks/pre-push`) runs the last three. There is no hosted CI. Turn the hook on once with `git config core.hooksPath .githooks`. For a change people see, also look at the result: `compare/desk.sh` drives the real window on a hidden desktop. The other checks are in `CONTRIBUTING.md`.

## Conventions

- **Indicators** are streaming. A kernel's `step(x, commit)` advances by one closed bar with `commit`, and without it previews the forming bar and changes nothing. Build new ones from the kernels in `study/`. Follow Pine's semantics, with NaN while warming up. Each needs a test.
- **Data sources** implement `Feed`. Symbols are ids such as `BINANCE:BTCUSDT` or `NASDAQ:AAPL`. Nothing outside `feed/` and `client/` knows which provider is in use.
- **Drawings** are stored in time and price, never in bars or pixels.
- **The app** never touches a window: what needs one goes out as a `Want`. Other threads reach it only through `Mail`.
- **What differs between Linux, Windows and the Mac** goes in `base/src/system.rs`. Check a change there with `compare/wine.sh` too.
- **Stored and received data** is checked where it comes in. What is stored has the web version's keys and form, because people's data comes from there.
- After a check first passes, break the code on purpose and see it fail.
- Commit and push finished fixes without waiting: one commit per fix, through the pre-push checks.
