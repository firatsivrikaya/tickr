# tickr verification map

This directory is the maintained source for verifying what a tickr user can do. It is seeded from the sections of the repo's `README.md`. Read this index, then use the matching file as the recipe.

## Baseline preconditions

- A run from `node .claude/skills/verify-tickr/tickr-verify.mjs start`, keyless unless the file says otherwise.
- `doctor` exits 0 for that run.
- Network to Binance and Hyperliquid. Their data comes straight to the browser with no mock.
- Browsers installed by the helper's `browsers` command.

## Driving conventions

- Harness: Playwright through `launch()` from `tickr-verify.mjs`. `page` below is from `driver.newPage()`.
- Each `newPage()` is a new device. It shares only the server's state.
- Unless a file says otherwise, wait for `#panes canvas` after `page.goto('/')`.
- Settings, watchlists, layouts and folded sections sync through the server, so one profile's clicks show up on the next profile in the same run. Use a new run when a journey needs first-visit state.
- Prefer `[data-*]` handles and `aria-label`s. Canvas content has no handles.

## Proof and skip reporting

- Report the feature, the sub-feature, the profile, and the evidence path.
- A journey that needs a missing precondition fails, with the reason in that feature's `Gotchas`. Do not weaken it to pass.
- Do not report a skipped entry point as verified through another.

## Feature entry contract

Each file has an H1, a one-paragraph summary, a status line, and these four H2s in order: `Sub-features`, `How to get to it (user POV)`, `Driving it with Playwright`, `Gotchas`.

Status means:

- **Proved** names the journey script, the profiles, and the date it last passed end to end.
- **Handles checked** means every selector was found in the running app on that date, and the steps were not run.

## Features

| Feature | README sections | Status |
| --- | --- | --- |
| [Portfolio](./portfolio.md) | Portfolio | Proved 2026-11-01 |
| [Paper trading](./paper-trading.md) | Paper trading | Handles checked |
| [Alerts](./alerts.md) | Alerts | Portfolio alert proved 2026-11-08; the rest handles checked |
| [Chart](./chart.md) | Intervals, Chart types | Handles checked |
| [Symbols and search](./symbols-and-search.md) | Markets, Finding things, US stocks | Handles checked |
| [Indicators and scripts](./indicators-and-scripts.md) | Indicators, Scripts | Handles checked |
| [Drawing](./drawing.md) | Drawing | Handles checked |
| [Watchlists and screener](./watchlists-and-screener.md) | Watchlists and screener | Handles checked |
| [Layouts](./layouts.md) | Layouts and sync | Handles checked |
| [Info](./info.md) | Company figures and news | Handles checked |
| [Flow](./flow.md) | Company figures and news (the Flow tab's paragraph) | Proved 2026-11-25 |
| [Backup](./backup.md) | Back up | Handles checked |

Not mapped, because they are not in-app journeys: `Run`, `Production` and `Sharing with friends`. The helper's `start` covers the production server path (`dist` served by `server/index.ts`). The desktop app and Tailscale sharing have no recipe yet.
