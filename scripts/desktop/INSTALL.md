## Install

Download the zip for your computer from **Assets** below (ignore `latest.json` and the `.bin` file, which tickr's updater uses), then:

**Windows** (`tickr-windows.zip`, for 64-bit Intel and AMD PCs)
1. Right-click the zip, choose **Extract All…**, and open the extracted `tickr` folder.
2. Double-click **tickr.cmd**. If Windows says it protected your PC, click **More info**, then **Run anyway**.

**Mac** (`tickr-mac-apple-silicon.zip` for M1 or newer, `tickr-mac-intel.zip` for older Macs; Apple menu → About This Mac shows which)
1. Double-click the zip, then open the `tickr` folder.
2. Double-click **tickr.command**. The first time, macOS refuses it: open **System Settings → Privacy & Security**, scroll down, click **Open Anyway** next to tickr.command, and confirm.

**Linux** (`tickr-linux.zip`, for 64-bit Intel and AMD): unzip it and run `tickr/tickr.sh`.

tickr opens in a window of its own when Chrome, Edge, Brave or Chromium is installed, and in a tab of your default browser otherwise. A small terminal window opens with it. Leave that terminal window open (you can minimise it): closing it stops tickr and its alerts. Closing tickr's own window or tab is fine. Next time, double-click the same file again.

## Updates

tickr checks for new versions by itself and downloads them in the background; a new version starts the next time you open tickr. Your charts, settings and alerts are kept.

## US stocks

Crypto works right away. For US stocks, create a free account at [alpaca.markets](https://alpaca.markets) and generate API keys (paper-trading keys work). In tickr, open symbol search, choose **Connect US stocks…**, and paste both keys.

## Your data

Everything stays on your computer, in `%LOCALAPPDATA%\tickr` on Windows, `~/Library/Application Support/tickr` on Mac and `~/.local/share/tickr` on Linux. tickr talks to the market data sources, to GitHub for updates, and to the notification services you set up. It has no account, no ads and no tracking.

To uninstall, delete the `tickr` folder you unzipped and the data folder above.

## Reporting a problem

Right-click the chart (on a phone, long-press it and open **Chart settings**): the last line shows the version, such as
`tickr 0.1.1 · 959c97a`. Click it to copy it, and paste it into [a new issue](https://github.com/firatsivrikaya/tickr/issues/new).

## Support

tickr is free and open source: the code is at [github.com/firatsivrikaya/tickr](https://github.com/firatsivrikaya/tickr). If it's useful to you, you can [sponsor its development](https://github.com/sponsors/firatsivrikaya) on GitHub, or [buy me a coffee](https://buymeacoffee.com/firatsivrikaya) without an account.
