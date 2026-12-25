# tickr

A free charting app for US stocks and crypto that runs on your own computer: indicators, drawings, a screener, paper trading, and alerts. No account, no ads, no paywall.

![tickr showing Nvidia on a daily chart with SuperTrend Cluster, KAMA, the 50-day and 200-day averages and RSI](docs/screenshot.png)

This branch is tickr as a desktop app for Windows, Mac and Linux, written in Rust. It isn't released yet. The version you can [download today](https://github.com/firatsivrikaya/tickr-releases/releases/latest) opens in your browser, and its code is on the [`master` branch](https://github.com/firatsivrikaya/tickr/tree/master).

- [Install](INSTALL.md): get tickr running, bring your charts over, and fix common problems.
- [Features](docs/features.md): everything tickr does.
- [Limits](docs/limits.md): how far back each market goes, and what the free data leaves out.
- [Architecture](docs/architecture.md): how tickr is built, and why.
- [Contributing](CONTRIBUTING.md): how to report, propose, check and release a change.

## Build and run

You need [mise](https://mise.jdx.dev), which fetches Rust.

```sh
git clone --branch rust https://github.com/firatsivrikaya/tickr.git
cd tickr
./pack.sh        # builds target/tickr
target/tickr     # opens the app, and starts its server on port 8787
```

If a tickr already runs on port 8787, the app uses that one. To try the app beside it, with data of its own:

```sh
PORT=8790 TICKR_HOME=/tmp/tickr-trial target/tickr
```

| Command | What it does |
|---|---|
| `tickr` | Opens the app |
| `tickr serve` | Runs the server without a window |
| `tickr mcp` | Connects an AI client to a running tickr |
| `tickr install` | Adds tickr to a Linux desktop's apps |
| `tickr update` | Fetches a newer version |
| `tickr timing` | Says how long the window takes to open |

| Variable | Default | What it sets |
|---|---|---|
| `PORT` | `8787` | The server's port |
| `HOST` | `127.0.0.1` | Where the server listens. tickr has no login, so leave it |
| `TICKR_HOME` | the user's data folder | Where everything is kept |
| `TICKR_SERVER` | none | The address of a tickr server to use instead of starting one |
| `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY` | none | US stocks. The app can save them for you |
| `ALPACA_FEED` | `iex` | `sip` with a paid Alpaca plan |

## Where things are

| Folder | What is in it |
|---|---|
| `base` | Dates, time zones, JSON, numbers, and what differs between systems |
| `market`, `study`, `pine`, `shared` | Symbols, indicators, the Pine engine with its bundled scripts, alerts and trades |
| `net`, `feed`, `client` | HTTP and WebSockets, the market data sources, and asking tickr's server |
| `server` | The server: stocks, alerts, settings, notifications, AI clients |
| `chart`, `marks`, `paint` | The chart, the marks it is made of, and the pixels |
| `ui`, `app` | The window's parts, and the app itself |
| `answers`, `compare`, `bench` | What checks tickr against its web version |
