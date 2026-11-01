# Symbols and search

Finding and opening any market: crypto, US stocks, indices, macro, daily series and formulas, through symbol search and the command palette.

Status: Handles checked. Steps not yet run.

## Sub-features

- `search-symbol` opens a symbol from `#search`.
- `search-formula` charts a formula such as `BTCUSDT/ETHUSDT`.
- `palette` runs any action from the command palette.
- `stocks-connect` connects Alpaca keys. Needs `--keys` for anything past the dialog.
- `markets-keyless` opens an index, a commodity and a macro series with no keys.

## How to get to it (user POV)

- `#symbol-btn` in the toolbar, or start typing anywhere.
- Ctrl+K for the palette.
- `?` for all shortcuts.

## Driving it with Playwright

Preconditions:

- A healthy run. Keyless for everything but US stocks.

- **Search.** Click `#symbol-btn`, type into `#search input`, and click `#symbol-results li[data-id]`. `#symbol-label` shows the new symbol.
- **Formula.** Type `BTCUSDT/ETHUSDT` and press Enter. `#symbol-label` shows the formula.
- **Palette.** Press `Control+k`. `#palette` opens. Type `Portfolio`, then press Enter on `#palette-list`.
- **Shortcuts.** Press `?` outside any field. `#shortcuts` opens.
- **Stocks, keyless.** Search `AAPL`. `#connect-stocks` is reachable through `Connect US stocks…`.
- **Proof.** `#symbol-label`, the `#panes` legend and a screenshot.

## Gotchas

- A keyless run has no US stocks, which is the expected state. Use `start --keys` for stock journeys, and count upstream calls: the budget is shared with the live server.
- Keys entered in `#connect-stocks` write to the run's scratch `.env.local`. Never paste real keys there. `--keys` is the route.
