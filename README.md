# tickr

A free charting app for US stocks and crypto that runs on your own computer: indicators, drawings, a screener, paper trading, and alerts that reach your phone. No account, no ads, no paywall.

![tickr showing Nvidia on a daily chart with SuperTrend Cluster, KAMA, the 50-day and 200-day averages and RSI](docs/screenshot.png)

## Download

Get tickr for Windows, Mac or Linux from the [latest release](https://github.com/firatsivrikaya/tickr-releases/releases/latest). Unzip it and double-click the launcher inside (`tickr.cmd` on Windows, `tickr.command` on Mac, `tickr.sh` on Linux). There is nothing else to install, and it updates itself.

- **Your system will warn you the first time.** tickr isn't signed with a paid Apple or Microsoft certificate. The release page shows how to open it anyway.
- **Windows and Linux builds are for 64-bit Intel and AMD processors.** Mac has one download for Apple silicon and one for Intel.

## What's free

Everything in tickr is free. What you see depends on the data source:

- **Crypto, indices, commodities, forex, yields and economic data** work as soon as tickr opens.
- **US stocks and ETFs** need a free [Alpaca](https://alpaca.markets) account. Create API keys there (paper-trading keys work), then in tickr open symbol search and choose **Connect US stocks…**.

How far back each market goes, and what the free data leaves out, is in [limits](docs/limits.md).

## Your data

- **It stays on your computer**, in `%LOCALAPPDATA%\tickr` on Windows, `~/Library/Application Support/tickr` on Mac and `~/.local/share/tickr` on Linux.
- **tickr talks to the market data sources, to GitHub for updates, and to the notification services you set up.** Nothing else. It has no account, no ads and no tracking.
- **To uninstall,** delete the `tickr` folder you unzipped and the data folder above.

## Help

- **Found a problem?** [Open an issue](https://github.com/firatsivrikaya/tickr/issues/new). Right-click the chart and copy the version from the last line of the menu, so the report says which build you run.
- **Found a security problem?** Report it privately: see [SECURITY.md](SECURITY.md).

## Features

75 indicators, 61 bundled community scripts and 83 drawing tools, on a chart engine and a Pine Script–compatible engine both written for tickr. The full reference is in [features](docs/features.md).

- **Charts:** 20 chart types, from candles to Renko, Point & Figure and footprint, any interval from seconds to months, up to 16 charts in one layout, bar replay.
- **Indicators and scripts:** built-in indicators that update on every tick, and your own or community Pine scripts run locally.
- **Drawing:** trend lines, channels, Fibonacci and Gann tools, patterns, Elliott waves, positions, measurements and notes.
- **Watchlists and screener:** unlimited lists, alerts on a whole list, a screener with indicator rules, a market heatmap.
- **Alerts:** on price, indicators, drawings and scripts. They fire while tickr runs, and reach your phone by push, Telegram, Discord, ntfy or a webhook.
- **Portfolio and paper trading:** record real trades and follow the result, or practise with a paper account and an order ladder.
- **More:** company figures from SEC filings, options chains, the yield curve, seasonals, backtest reports, a command palette (`Ctrl+K`), backup and sync between your devices, and a connection for AI clients.

## Run from source

Needs Node 24 or newer; tickr is built and tested on Node 26.

```sh
git clone https://github.com/firatsivrikaya/tickr.git
cd tickr
npm install
npm run dev          # http://localhost:5173
```

`npm run serve` builds tickr and serves it on http://127.0.0.1:8787. To use it like a desktop or phone app, install it from the browser's address bar or choose **Install tickr app…** in the chart menu.

### Docker

```sh
docker compose up -d   # builds the image, then serves tickr on http://127.0.0.1:8787
```

Charts, settings, alerts and Alpaca keys live in the `tickr-data` volume, so they survive an update: `git pull`, then `docker compose up -d --build`. Connect US stocks from the app, as above.

The port is published to this computer only, and `compose.yaml` tells tickr to treat this computer as local so keys can be saved from the app. tickr has no login, so read [self-hosting](docs/self-hosting.md) before opening it to anything else, and remove `TICKR_LOCAL_GATEWAY` if you do.

### More

- [Self-hosting](docs/self-hosting.md): running it as a server and reaching it from your phone.
- [Architecture](docs/architecture.md): how it's built.
- [Contributing](CONTRIBUTING.md): how to report, propose and send changes.
- [Releasing](docs/releasing.md): how the downloads are built and published.
- [Desktop app](rust/README.md): tickr in Rust, with a window of its own. In preparation.

## Licence

tickr's own code is under the [MIT licence](LICENSE). The community scripts in `src/pine/bundled/` are not: each belongs to its author and keeps the terms written in its header.

- **CC BY-NC-SA 4.0** (the LuxAlgo and Zeiierman scripts): free to use and share with credit, but not for commercial use.
- **MPL 2.0** and **GPL-3.0**: open source, each with its own conditions for copies you change or pass on.
- **No licence stated** (21 scripts): their authors published the source openly on TradingView but attached no licence, so the rights stay with them. They are bundled with credit and a link to the original.

Before you redistribute tickr or build anything commercial on it, read each script's header, or leave `src/pine/bundled/` out. The Inter font keeps the SIL Open Font License.

## Support

tickr is free and stays free. If it's useful to you, you can [sponsor its development](https://github.com/sponsors/firatsivrikaya) on GitHub, once or monthly, or [buy me a coffee](https://buymeacoffee.com/firatsivrikaya) without an account.
