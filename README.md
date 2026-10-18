# tickr

A fast, self-hosted charting app with its own Canvas 2D chart engine, 50+ streaming indicators, drawings, multiple watchlists, crypto and US stocks. No runtime dependencies and nothing from TradingView.

## Run

```sh
npm install
npm run dev          # http://localhost:5173
```

Crypto (Binance) works with no setup.

## US stocks

1. Create a free account at [alpaca.markets](https://alpaca.markets) and generate API keys.
2. Copy `.env.example` to `.env.local` and fill in `ALPACA_KEY_ID` and `ALPACA_SECRET_KEY`.
3. Restart `npm run dev`.

On Alpaca's free plan, the 30 most important symbols stream tick-by-tick: the chart first, then your watchlist in order. Every other watchlist symbol refreshes about every 2 seconds. Live prices come from the IEX exchange; history covers all exchanges. With Alpaca's paid real-time plan, set `ALPACA_FEED=sip` and everything streams.

## Production

```sh
npm run build
npm start            # http://127.0.0.1:8787 (PORT and HOST are configurable)
```
