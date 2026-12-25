# Install tickr

tickr is a charting app for US stocks and crypto. It runs on your own computer, in a window of its own. You don't need a browser or an account.

| Your computer | Download |
|---|---|
| Windows 10 or later, 64-bit Intel or AMD | `tickr-app-windows.zip` |
| Mac with macOS 11 or later, Apple silicon or Intel | `tickr-app-mac.zip` |
| Linux, 64-bit Intel or AMD, glibc 2.31 or later (Ubuntu 20.04, Debian 11) | `tickr-app-linux.tar.xz` |

The other files in a release are for tickr's updater.

## Windows

1. Right-click the zip and choose **Extract All…**.
2. Move the extracted `tickr` folder to where you want to keep it.
3. Open `tickr.exe` in that folder.
4. If Windows says it protected your PC, choose **More info**, then **Run anyway**.

To open tickr from the taskbar, right-click its icon there while it runs and pin it.

## Mac

1. Open the zip and drag `tickr` to **Applications**.
2. Open tickr. macOS refuses it the first time.
3. Open **System Settings → Privacy & Security**, scroll down, and choose **Open Anyway** next to tickr.

## Linux

1. Unpack the download: `tar xf tickr-app-linux.tar.xz`.
2. Move the `tickr` folder to where you want to keep it.
3. Run `tickr/tickr`.
4. To add tickr to your desktop's apps, run `tickr/tickr install`.

tickr works on Wayland and X11. Alerts show through `notify-send`.

Windows and macOS warn you because tickr isn't signed with a paid certificate.

## If you used tickr in your browser

You don't have to enter anything again.

1. Close the earlier tickr, with its terminal window.
2. Open the app on the same computer.

The app opens your browser for a moment. It copies your open chart, indicators, drawings and settings from there. Your trades, alerts and Alpaca keys are already in tickr's folder on this computer, and the app uses them from there.

- **"Close the earlier tickr first".** The earlier tickr still runs. Close it, then choose **Try again**.
- **"Which browser did you use tickr in?"** The browsers that the app opened have no charts. Choose **Copy the address** and open it in the browser you used.
- **You chose "Start without them" and want your charts after all.** Press `Ctrl+K` (`Cmd+K` on a Mac) and choose **Bring charts from the browser**. The charts from the browser replace the ones in the app.

If you ran tickr from its source code, its data is in the `data` folder there. The app doesn't look in that folder.

## US stocks

Crypto works as soon as tickr opens. US stocks need a free [Alpaca](https://alpaca.markets) account.

1. In Alpaca's dashboard, create API keys for **paper trading**. tickr only reads prices, so it doesn't need keys to a real-money account.
2. In tickr, press `Ctrl+K` and choose **Alpaca keys…**.
3. Paste the key ID and the secret key, and choose **Connect**.

tickr keeps the keys on your computer, as plain text in `.env.local` in the folder below.

## Close or quit

- **Close the window** and tickr's server goes on in the background. Alerts still fire and show on your desktop.
- **Quit tickr** to stop everything, alerts too: press `Ctrl+K` and choose **Quit tickr**.

After you restart the computer, open tickr once to have alerts again.

## Updates

tickr looks for a new version 10 seconds after it opens, and every 6 hours after that. It downloads the new version in the background and starts it the next time you open tickr. If a new version can't open its window, tickr goes back to the one before.

## Your data

Everything stays on your computer:

| System | Folder |
|---|---|
| Windows | `%LOCALAPPDATA%\tickr` |
| Mac | `~/Library/Application Support/tickr` |
| Linux | `~/.local/share/tickr` |

To keep a copy, press `Ctrl+K` and choose **Back up everything…**. The file goes to your downloads. **Restore from backup…** puts it back, on another computer too. A backup doesn't hold your Alpaca keys.

To uninstall, quit tickr, then delete the app and this folder.

## AI clients

An AI client on the same computer can read your charts, watchlists and alerts. It can't change anything or trade. Whatever it reads goes to the AI service it uses. Have the client start tickr with `mcp`, while tickr runs:

| System | Command |
|---|---|
| Windows | `C:\path\to\tickr\tickr.exe mcp` |
| Mac | `/Applications/tickr.app/Contents/MacOS/tickr mcp` |
| Linux | `/path/to/tickr/tickr mcp` |

## If something is wrong

- **The window opens but nothing loads.** Press `Ctrl+K` and choose **Server health**.
- **tickr says that its server didn't start.** The message gives the reason. If another program uses port 8787, close that program, or start tickr with another port, such as `PORT=8790 tickr/tickr` on Linux. For any other reason, `server.log` in tickr's folder says more.
- **Report a problem.** Right-click the chart and copy the version from the last line of the menu. Paste it into [a new issue](https://github.com/firatsivrikaya/tickr/issues/new) with your system and what you expected to see.
