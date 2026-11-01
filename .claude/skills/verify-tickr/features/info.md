# Info

The sidebar's Info tab: what the chart's symbol is, a US company's figures from SEC filings, and the latest news.

Status: Handles checked. Steps not yet run.

## Sub-features

- `info-overview` shows the symbol's overview.
- `info-fundamentals` shows a stock's figures from `/api/fundamentals`.
- `info-news` lists stories.
- `info-events` marks earnings, dividends and splits on a stock chart.

## How to get to it (user POV)

- The sidebar's Info tab.
- On a phone, More, then Info.
- The command palette's `Symbol info and fundamentals`.

## Driving it with Playwright

Preconditions:

- A healthy run. `start --keys` for stock events and news.

- **Open.** Click `.side-tabs [data-pane="info"]`. `#info` fills.
- **Views.** Click `#info [data-view="overview"]` and `#info [data-view="news"]`.
- **Proof.** `#info` text plus a screenshot.

## Gotchas

- SEC EDGAR is keyless, but the News feed and the D and S marks come through Alpaca, so a keyless run legitimately lacks them.
- A crypto pair has no company figures. Open a stock to exercise them.
- `TICKR_SEC_CONTACT` is unset in a run. Never set it to a real address.
