# Limits

tickr sets no caps of its own on watchlists, indicators, indicator panes, drawings, alerts or loaded history. The limits
below come from the free data sources it uses, from the device, or from a deliberate engineering trade-off; each says why.
Checked against the live sources on 2026-10-23; Alpaca's corporate actions, bars and closing prints again on 2026-11-01.

## How far back charts go

| Market | Intervals | History starts | Why |
|---|---|---|---|
| Crypto (Binance spot and perps) | All | The pair's listing (BTCUSDT: August 2017) | Binance serves its full history; the chart loads 1,000 bars at a time as you scroll back. |
| US stocks and ETFs (Alpaca) | All, including 1m | January 2016, or the listing if later | Alpaca's free plan has nothing older. A stock listed recently has only its own history: the NASA ETF started trading on 2026-03-31, so a 200-day average can't draw until early 2027 (TradingView is no different). |
| Nasdaq 100, S&P 500, Nikkei 225, oil, heating oil, natural gas, EUR/USD, GBP/USD, USD/JPY, US 2/10/30-year yields | 1D and up | Decades (Nikkei 1949, oil 1986, euro 1999), except the S&P 500: the last 10 years | The perpetual's own bars are spliced onto the Federal Reserve's (FRED) daily closes from before it listed. FRED publishes one value per day, so those older bars have no real high, low or volume. |
| | Intraday | 1m ≈ 3.5 days, 15m ≈ 7 weeks, 1h ≈ 7 months | Hyperliquid keeps only the latest 5,000 candles per interval, and there is no free intraday source for the indices themselves. |
| Gold and silver | 1D and up | January 2016 | No free source publishes daily ounce prices (FRED dropped gold in 2022, and the LBMA refuses plain requests). Before the perp listed in December 2025, each day is the GLD or SLV fund's bar from Alpaca divided by the metal behind one share: 0.1 oz of gold at GLD's launch in 2004 and 1 oz of silver at SLV's in 2006, less a 0.40% and 0.50% yearly fee. That lands within about half a percent of spot, and needs the Alpaca keys. |
| Other perp-based markets (KOSPI, platinum, palladium, copper) | 1D and up | The perp's listing | FRED has no free daily series for them (copper is monthly, per tonne). |
| | Intraday | As above, the latest 5,000 candles | Hyperliquid. |
| Dow, Russell 2000 | All | January 2016 | Drawn from the DIA and IWM ETFs, scaled by 100 and 10, so they follow the ETF (fees, dividends, tracking) rather than the index to the point. |
| BIST 100, in lira and in dollars | 1D | 2016, closes only until the days tickr has seen; from then on Borsa Istanbul's own bars | Borsa Istanbul publishes only the latest day's index values for free (live and delayed feeds are licensed); İş Yatırım's public data page gives the closes and the dollar rate back to 2016. No intraday or live BIST: no free source without an account has it. |
| ZPX30 (Ziraat Portföy BIST 30 ETF) | 1D | March 2020, its listing | Borsa Istanbul's free equity market bulletin, one file for each trading day. The first request reads about 1,650 files (about 80 s), and each later hour reads only days not yet known. |
| US economic series (CPI, unemployment, M2…) | 1D or 1M | Decades | FRED; monthly series chart on monthly bars only. |
| VIX | 1D | 1990 | Cboe's official daily bars, published after each session and read again every hour, so the session under way has no bar until it closes. No intraday bars: Cboe's delayed quote and minute bars have refused keyless requests (403) since about 14 November 2026. Real-time VIX is licensed by Cboe; Hyperliquid's VIX perps (its own, and trade.xyz's) are delisted. |
| DXY, USD/KRW | 1D | 1999 | Worked out from the ECB's reference rates, one fixing a day at 14:15 Frankfurt time, so closes only, and DXY is ICE's formula rather than ICE's own index (within ~0.1 of its close). Hyperliquid has delisted its DXY, VIX and won perps, and no free source has them live. |
| Open interest, long/short ratios (crypto) | All | The last 30 days | Binance keeps these statistics for 30 days. |
| Footprint charts | Intraday | Up to 5,000 bars, built from up to 150 pages of trades | Each bar is rebuilt from individual trades (1,000 per request); deeper history would cost hundreds of requests. Binance only, since no free source gives US trades at that detail. |
| Bars of trades (`100T`) | Crypto only, 1 to 10,000 trades a bar | Back to the listing, about 33,000 trades a request on busy BTC and more on quieter pairs | Each request reads up to 9 pages of Binance's aggregate trades, which name the trades they stand for. BTC trades about 7.7 million times a day, so 1000T there is a bar every 11 seconds. Where one aggregate crosses into the next bar, its volume is shared by the number of trades on each side, since Binance doesn't give the split. No server alerts on these bars, footprints, order book heatmap or liquidations. |
| | US stocks: none | Measured on 2026-12-15: AAPL trades about 620,000 times a day, KO 250,000 and WDFC 7,000, at 10,000 trades (1 MB) a call, so one day of AAPL takes 62 of the 200 calls a minute and about 60 MB. The free plan also holds back the full market's last 15 minutes, and IEX, its live feed, sees about 2 to 5% of the trades, so a chart couldn't carry on live from its own history. |

Symbols with a perp and an older daily series join them at the perp's listing, on one date whatever the chart's mode. The two are different instruments (FRED's oil and gas are spot prices), so their levels can differ there: Brent by about 14%, natural gas by 7%, the Nasdaq 100 by 0.2% when measured on 2026-10-31. tickr keeps both as published and marks the join with a dashed line, rather than scaling either, so long averages can jump across it.

Moving averages and other long indicators need their length in bars before they draw: a 200-day SMA needs 200
daily bars. Set an indicator's **Timeframe** to 1 day to see daily averages on an intraday chart; it warms up on up to
500 bars of the longer timeframe.

## Live prices

| | Limit | Why |
|---|---|---|
| US stocks | 30 symbols stream live; the rest refresh every second (slower past 200 symbols, and outside the session, when the delayed feeds are read as well) | The free plan allows 30 streamed symbols on one connection. The symbols on open charts get the streams first, then watchlists; the rest share snapshot polls of 200 symbols each. `ALPACA_STREAM_LIMIT` raises it on a paid plan. |
| US stock prices and volume | IEX only during the session; the full market (SIP) 15 minutes late | Real-time consolidated data costs $99 a month. IEX trades a few percent of US volume, so volume bars are much lower than TradingView's; prices match closely. IEX never sees the official close, so a day's bar is replaced from the full market 16 minutes after each close, and again 16 minutes after after-hours trading ends (AAPL on 2026-11-02: 338.08 and 36.75M before, then 339.31 at 16:16 from a 40-share print, then the official closing auction's 338.32 and 55.91M). |
| Pre-market, after-hours, overnight | IEX live, with the full market's trades 15 minutes late; overnight (8 pm–4 am) 15 minutes late, its bars from Blue Ocean's own feed (`boats`) | Free plan: overnight trading happens on Blue Ocean, which it sees only delayed. Intraday history costs one more call per load for the overnight bars. |
| US stock options | Alpaca's indicative feed, not the consolidated quote (OPRA). Alpaca [describes it](https://docs.alpaca.markets/us/docs/historical-option-data) as "a free derivative of the original OPRA feed: the quotes are not actual OPRA quotes, they're just indicative derivatives", with trades "delayed by 15 minutes" | OPRA needs a paid Alpaca plan and a signed agreement. Don't price an order from it. Implied volatility and greeks are Alpaca's own (Black-Scholes); it leaves out contracts with no bid and many deep in the money, shown as a dash. On 2026-12-15 every expiration of AAPL, RDDT and KO had them at the money. It has none on the day options expire (SPY that day), so tickr works those out from the middle of the quote with Black-Scholes, without interest or dividends, and shows them in italics. Open interest is dated: that Tuesday it was Friday's count. |
| US Treasury yield curve | One curve per business day, from 1990-01-02 | Treasury's estimates from closing bid prices, not live yields. Maturities it wasn't publishing on a day are left out of that day's curve |
| Crypto | No practical limit | Binance allows 1,024 streams per connection, and tickr opens more connections as needed. Binance sends a forming bar only every 2 seconds (spot), so a chart's bar also follows each trade in between, shown within 100 ms, and the first trade after a bar settles starts the next; volume updates with Binance's own bar. |
| Indices, commodities, forex | 1,000 subscriptions | Hyperliquid's limit per IP; the server holds one upstream connection for every tab and for alerts. |

## Request budgets

Each source caps requests per IP. tickr paces itself below the cap and queues the rest, so bursts slow down rather
than fail. They're the reason some things load in the background:

- **Alpaca:** 200 requests a minute. Opening a chart costs one or two, and an intraday one from 15m up to about 20 the first time,
  as Alpaca ends a page after some 17 days of 30m bars however many were asked for, and more stocks in a request don't help. The server keeps the bars that can no
  longer change (older than two days) and keeps them on disk, so opening it again costs three, after a restart too; a cold watchlist, the screener and indicator
  rules over many US stocks use the most. Price polling for symbols beyond the streamed ones stays under 80 a minute,
  delayed feeds included. Background work (prefetching, screener rules) stops at 140, keeping 60 for charts being
  opened. The whole market's volume, for the watchlist's column, adds one call a minute per 200 symbols.
  The dividend calendar takes one call per 100 stocks (more where many pay weekly), kept for six hours.
  Options cost little: opening a stock's chain takes two calls (three for SPY, whose 13,000 contracts fill two pages),
  another expiration one, and the expected move and strikes together one for the coming month (up to three for every
  expiration of a big ETF). The contract list is kept for three hours and quotes for 30 seconds. An open chain
  refreshes each minute and a chart with options drawn every five, both as background work.
- **Hyperliquid:** 1,200 weight a minute, roughly 30 to 60 candle requests depending on their size. tickr stays under 1,000, and background requests
  stop at 500. Settled history is cached for an hour, so revisiting a chart is free.
- **Binance:** 6,000 weight a minute (spot) and 2,400 (perps), far more than a chart needs. Binance blocks the US
  and many cloud providers (HTTP 451); spot pairs then come from OKX, which blocks the US too.
- **OKX (Binance's backup):** spot pairs only, 300 bars a request for recent history and 100 for older, so deep
  history loads more slowly; no 8-hour or 3-day bars. Its bars are shown but not cached.
- **US Treasury (yield curve):** no key; one file per year, read again after an hour while the year runs, and served from the copy while Treasury is down.
- **FRED, Cboe, ECB:** no key; series are cached for an hour, kept in `data/rates/` across restarts, and served stale while the source is down. A chart with a perp keeps the perp's bars and marks where they begin.

## Features

- **Pine scripts:** a script can look back up to 5,000 bars (`close[5000]`) and hold arrays of up to 100,000 items.
  `request.security()` and `request.security_lower_tf()` read other symbols, and formulas over them, when tickr has
  data for them (US stocks, Binance, the indices and macro series); others, such as London or Tokyo stocks, give na.
  Shorter timeframes load up to 20 pages of bars. Alerts on a script that reads other series load the last
  1,000 bars of each.
- **Bar magnifier:** fills orders along smaller bars, of the size TradingView pairs with the chart's (1h for a daily chart,
  10m for 1h, 30s for 5m), or the next size up the source has: US stocks have nothing under 1m, so 1m charts aren't magnified
  and 5m ones use 1m. Only the newest 200,000 smaller bars are read; earlier bars fill by the usual assumption. The report
  says which bar it starts from. Alerts on a strategy script don't use it.
- **Deep backtests:** up to 2,000,000 bars, loaded as background work, so one waits whenever the source's request budget for
  that is spent. A year of US bars costs about 26 Alpaca calls on 15m to 1h, which come two weeks at a time, and a call for each
  5,000 bars on 1m and 5m. A strategy whose source is another indicator's line runs on the chart's bars only.
- **Replay trading:** one practice account of 100,000 for each replay, gone when it ends.
- **Alerts:** no limit on how many. The log keeps the last 100 firings, and a notification shows each firing still in it. After downtime, indicator and watchlist alerts check the bars they missed and fire once, for the newest hit: watchlist alerts look back up to 200 bars, indicator alerts over the 1,000 they load. Price alerts compare the last price saved with the first one after. Notifications with the browser closed need
  the server running and a secure (HTTPS) address; on an iPhone, tickr must also be added to the Home Screen, as iOS
  only allows web push for installed apps.
- **Renko and range bars:** a fixed box that would build more than 50,000 bars is passed over for the automatic one, since every box a price moves through is a bar and that many wouldn't fit in memory on a phone.
- **Screen:** up to 16 charts in a layout, and 50 tiles on the heatmap, which is as many as stay readable.
- **Formulas:** up to 6 symbols, each a live feed to keep open.
- **AI clients (MCP):** 60 tool calls a minute across all clients, 500 bars and 10 indicators a call. Their bars come from the server's caches, and a miss is background work for Alpaca, so charts go first.
- **Paper trading:** keeps the last 500 fills and up to 500 open orders, since every order is checked on every tick.
- **Settings sync:** a setting changed on two devices at once merges field by field, indicators by their id, so
  both changes are kept. Only when both changed the very same field (one line's colour to two different colours) does
  the device saving last win. Drawings with images over 256 KB per symbol aren't merged; the last save wins there. A
  change from another device shows in an open tab once you reload it (tickr offers to); until then the tab keeps
  working on its older copy, and what you change there still merges in.
- **Screens and devices:** no cap on bars or indicators; the performance budgets in `AGENTS.md` are set for 20,000
  loaded bars and 10 indicators on a mid-range laptop, and well past that it depends on the device.
