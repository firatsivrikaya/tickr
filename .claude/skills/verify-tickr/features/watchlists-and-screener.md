# Watchlists and screener

Stacked watchlists in the sidebar, a screener over every crypto pair, perpetual and US stock, and a market heatmap.

Status: Handles checked. Steps not yet run.

## Sub-features

- `wl-add` adds a symbol to a list.
- `wl-open` opens a symbol from a list.
- `wl-new` creates a list.
- `wl-flag` flags a symbol.
- `sc-filter` filters the screener.
- `sc-rule` adds an indicator rule.
- `heatmap` opens the market heatmap.

## How to get to it (user POV)

- The sidebar's Watchlist and Screener tabs.
- The bottom bar's Watchlist tab on a phone.
- `#heatmap-btn` in the toolbar.

## Driving it with Playwright

Preconditions:

- A healthy run. Crypto lists need no keys.

- **Open a symbol.** Click a `.side-pane[data-pane="watch"] li[data-symbol]`. `#symbol-label` changes.
- **New list.** Click `[data-act=new-list]`. `#prompt` opens.
- **Screener.** Click `.side-tabs [data-pane="screen"]`. `.sc-list` fills with rows.
- **Filter.** Fill `.sc-search` with `ETH`. `.sc-list` narrows.
- **Script rule.** Click `[data-add-rule]`, then **Any indicator or script…**. Scripts join `.rule-dialog [data-field=id]` once compiled, as `script:<id>`.
- **Charts and CSV.** Click `.sc-charts-btn` or `.sc-csv`.
- **Heatmap.** Click `#heatmap-btn`.
- **Proof.** `/api/settings` after sync for list changes, plus a screenshot.

## Gotchas

- Collapsed lists do not stream, so a static price there is correct.
- The US stock screener needs `--keys`, and every refresh counts against Alpaca's 200 calls a minute.
- A rule and its source sync, so the next page in the same run starts with them. With `--keys`, a few page loads use up the background budget and rules then wait.
- Rows are checked in the background, so wait for content rather than a fixed sleep.
