# Roadmap

What's parked, what's next, and what's known to be missing. Each item says why it waits, so it can be picked up
without re-deriving the context.

## Parked

Decided to do later, for the reason given.

| Item | Why it waits | Notes |
|---|---|---|
| 1 px hairlines when zoomed far out | Cosmetic; needs a measurement first | Thin candles and wicks blur when bars are under 2 px wide |
| Economic calendar | Needs a free source that allows reuse | FRED release dates cover US data only |
| Order book / depth view | Crypto only; Binance depth stream is free | Side panel or a heatmap overlay |
| More crypto exchanges | Binance covers most pairs | Coinbase, Bybit, OKX behind the existing `DataFeed` |
| Korean and Japanese stocks | Only reachable through perps for now | Same approach as the index perps |
| BIST indices (XU100, XU30) | No free source without an account (checked 2026-10-20) | Borsa Istanbul licenses even delayed data; the central bank's EVDS needs a registered key |
| Paid US data | Staying on Alpaca free (decided 2026-10-18) | IEX live prices; 30 streamed symbols, the rest poll every 2 s |

## Candidates

Not started and not yet prioritised.

- **Overnight bars:** Alpaca's free overnight feed serves only the latest trade (checked 2026-10-20: its trades,
  quotes and bars history all reject `feed=overnight`), so the chart can't draw bars for 8 pm to 4 am. Bars sampled
  from that price every few seconds would miss highs, lows and volume, so this waits for a source with real history.

## Known gaps

Small follow-ups found along the way.

- **Idle Binance connection:** the shared connection closes after a minute with no streams, which can still make
  Chrome log "Ping received after close" once. It only happens with no chart or watchlist on crypto.
