# Paper trading

A practice account that starts at $100,000, buys and sells the chart's symbol with market, limit, stop and trailing stop orders, and fills resting orders on the server with every browser closed.

Status: Handles checked. Steps not yet run.

## Sub-features

- `paper-market` fills a market order and opens a position.
- `paper-resting` places a limit, stop or trailing stop order and shows it under Orders.
- `paper-brackets` adds take-profit and stop-loss once the order fills.
- `paper-close` closes a position at the market.
- `paper-ladder` shows Binance's order book and places and cancels orders by price.
- `paper-reset` starts over with any amount.

## How to get to it (user POV)

- Desktop: the sidebar's Trade tab, then Paper trading.
- Phone: the bottom bar's Trade tab, then Paper trading.

## Driving it with Playwright

Preconditions:

- A healthy run on a crypto chart, which is the default.

- **Open.** Click the Trade tab for the profile, then `#trade [role="tab"][data-view="paper"]`. `#paper .pt-account` shows the balance.
- **Market buy.** Click `#paper [data-side="buy"]`, fill `#paper input[name=qty]` with `0.01`, and click `#paper .pt-submit`. A row appears in `#paper [data-list=positions]`.
- **Limit order.** Select `limit` in `#paper select[name=type]`, fill `#paper input[name=price]` well below the market, and submit. A row appears in `#paper [data-list=orders]`.
- **Cancel.** Click `#paper [data-cancel]`. The row leaves `[data-list=orders]`.
- **Close.** Click `#paper [data-close]`. The row leaves `[data-list=positions]` and joins `[data-list=fills]`.
- **Ladder.** On a Binance pair, click `#trade [role="tab"][data-view="ladder"]`, fill `#ladder input`, and click a `.ld-bid` cell a few `.ld-row`s below `.ld-price.last`. A `.ld-chip` appears on that row; clicking it cancels the order. A new run opens on AAPL, where the ladder only says why it has nothing to show.
- **Proof.** `driver.api('/api/paper')` matches the panel, and `driver.serverFile('paper.json')` holds it after a short wait.

## Gotchas

- The panel needs the server. Without it `#paper .pt-offline` shows.
- Dollar-priced pairs only. A pair priced in lira or bitcoin is refused.
- `Reset…` opens a prompt, so a click alone changes nothing.
