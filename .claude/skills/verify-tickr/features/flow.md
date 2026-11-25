# Flow

The sidebar's Flow tab: a crypto pair's live order book as a price ladder, and under it the tape of every trade.

Status: Proved by `flow.journey.mjs` on desktop and phone, 2026-11-25.

## Sub-features

- `flow-ladder` shows the rows nearest the spread, with the last price and the spread between the sides.
- `flow-tape` lists trades as they happen, newest on top.
- `flow-controls` sets the ladder's price step and the tape's smallest trade, and remembers both.
- `flow-idle` streams nothing while the tab is not on screen.
- `flow-unavailable` shows one sentence for a symbol with no trade stream or order book.

## How to get to it (user POV)

- The sidebar's Flow tab.
- On a phone, More, then Flow.
- The command palette's `Order flow`.

## Driving it with Playwright

Preconditions:

- A healthy run, keyless. Network to Binance.

- **Open.** Go to `/?symbol=BINANCE:BTCUSDT` and click `.side-tabs [data-pane="flow"]`.
- **Ladder.** `#flow .fl-row:not([hidden])` holds a price and a size per row; `#flow .fl-mid` the last price and spread.
- **Tape.** `#flow .fl-tape .fl-trade` rows, the first being the newest.
- **Controls.** `#flow .fl-step` takes `1`, `10`, `100` or `1000`; `#flow .fl-minimum` takes `0`, `1000`, `10000` or `100000`.
- **Unavailable.** `/?symbol=NASDAQ:AAPL` shows `#flow .if-note` and hides `#flow .fl-live`.
- **Proof.** Two snapshots of the row text a few seconds apart differ, plus screenshots. On desktop the journey also times the panel's `requestAnimationFrame` callback, live and with 1,000 trades a second fed into the socket.

## Gotchas

- The chart listens to the same `aggTrade` stream, so only `btcusdt@depth@100ms` is unsubscribed when the tab is hidden. The journey counts repaints to show the panel stopped.
- A keyless run answers 503 for a stock's bars, which logs two console errors after opening AAPL. The journey asserts a clean console only up to that point.
- With **Trades** at $10k the tape can stay empty for a while on a quiet market.
- A short window (under 760 px high) shows 5 ladder rows a side instead of 10.
