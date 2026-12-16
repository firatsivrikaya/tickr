# Portfolio

The Trade tab's Portfolio view tracks holdings entered by hand as trades, valued at live prices, stored on the server so every device shows the same ones.

Status: Proved by `features/portfolio.journey.mjs` and `features/portfolios.journey.mjs`, on `desktop` and `phone`, 2026-12-16.

## Sub-features

- `pf-open` opens the panel from each surface.
- `pf-record` records a trade through the form, with symbol suggestions, the date popup, quantity, price and fee.
- `pf-sync` keeps trades across a reload and on a second device, and writes them to `data/trades.json`.
- `pf-figures` shows total value at live prices.
- `pf-edit` changes or deletes a trade from the Trades list. Not in the journey yet.
- `pf-chart` is the value chart, with its ranges and the Custom period. Not in the journey yet.
- `pf-several` creates, shows, moves between, deletes and undoes portfolios, on two devices, beside a program and (on `desktop`) a backup that know of none. In `portfolios.journey.mjs`.
- `pf-statement` is the Statement and its CSV. Not in the journey yet.

## How to get to it (user POV)

- Desktop: the sidebar's Trade tab, then Portfolio.
- Phone: the bottom bar's Trade tab, then Portfolio.
- Command palette: `Portfolio`.

## Driving it with Playwright

Preconditions:

- A healthy run. The journey seeds its own trade.

Run the whole journey:

```sh
node .claude/skills/verify-tickr/features/portfolio.journey.mjs --profile desktop [--id <id>]
node .claude/skills/verify-tickr/features/portfolio.journey.mjs --profile phone [--id <id>]
```

It prints `PASS portfolio <profile> trade=<id> evidence=<dir>` and exits 0, or prints `FAIL` and exits 1.

- **Open.** Click `.side-tabs [data-pane="trade"]` on desktop or `.tabbar [data-tab="trade"]` on a phone, then `#trade [role="tab"][data-view="portfolio"]`. `#portfolio [data-figure=value]` shows a non-zero dollar value once prices load.
- **Seeded holding.** `#portfolio [data-list=holdings] li[data-symbol="BINANCE:BTCUSDT"]` is visible, and `/api/trades` holds the seeded id.
- **Unfold.** If `#portfolio [data-section=form].collapsed` exists, click `#portfolio [data-toggle=form]`.
- **Symbol.** Fill `#portfolio input[name=symbol]`, then click `#portfolio .pf-suggest [data-pick="BINANCE:ETHUSDT"]`.
- **Date.** Click `#portfolio .pt-fields .date-field`. Inside `#portfolio .pt-fields .date-popup`, click `[data-step="-1"]`, then a `.date-grid button:not(.other)`.
- **Amounts.** Fill `#portfolio input[name=qty]`, `#portfolio input[name=price]` and `#portfolio input[name=fee]`.
- **Submit.** Click `#portfolio .pt-submit`. `/api/trades` gains the trade with those values, and `li[data-trade="<id>"]` appears in `[data-list=trades]`.
- **Proof.** Reload, then open a second `newPage()`. The trade row shows in both. `driver.serverFile('trades.json')` contains the id. `driver.problems` is empty.

## Gotchas

- Run each journey on a fresh server. They share its trades, and `portfolio.journey.mjs` fills the price wrongly when the symbol is already held, as focusing the field puts the known price in first.
- A menu closes when the panel scrolls, which happens when its content shrinks. Open it again, as `pick` does.
- `#portfolio .date-popup` has three matches, and the first is the chart's Custom range. Use `.pt-fields .date-popup`.
- Any section may be folded, and the fold is remembered and synced through the server. Trades and Statement start folded, and Holdings and the form fold when a user folds them. Check `.collapsed` and unfold before touching a section's fields.
- A screenshot straight after the submit click can show the old state. Wait on `/api/trades` first.
- WebKit reports every fetch a navigation cuts off, the always-open `/api/stream` included, as an `access control checks` page error. `driver.problems` drops those within a second of a navigation. The same text at any other time is a real failure.
- The value reads `$0.00` until prices arrive, on a page that otherwise looks finished.
- `seedTrades` only applies when the browser has no trades key, and the browser uploads it only on its first look at this server. Editing `localStorage` later does not reach the server.
