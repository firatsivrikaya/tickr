# tickr as a desktop app

tickr in Rust: the app, its server, the chart, the indicators and the Pine engine in one program. It does what the TypeScript version in the rest of this repo does, for Windows, Mac and Linux. It isn't released yet.

- [INSTALL.md](INSTALL.md) is for people who use the app. It goes into every release.
- [PORT.md](PORT.md) says how each part is built, what differs from the TypeScript version, and what was learned.
- [decisions.tsv](decisions.tsv) lists what was decided and what showed it.

## Build and run

You need [mise](https://mise.jdx.dev), which fetches Rust.

```sh
cd rust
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
| `TICKR_SITE` | `dist` | A build of the web version for the server to serve, under `TICKR_HOME` |

The variables for Alpaca, push and contacts are the same as in the [architecture](../docs/architecture.md).

## Where things are

| Folder | What is in it |
|---|---|
| `base` | Dates, time zones, JSON, numbers, and what differs between systems (`system.rs`) |
| `market`, `study`, `pine`, `shared` | Symbols, indicators, the Pine engine, alerts and trades |
| `net`, `feed`, `client` | HTTP and WebSockets, the market data sources, and asking tickr's server |
| `server` | The server: stocks, alerts, settings, notifications, AI clients |
| `chart`, `marks`, `paint` | The chart, the marks it is made of, and the pixels |
| `ui`, `app` | The window's parts, and the app itself |
| `answers`, `compare` | What checks it against the TypeScript version |

## Check a change

Run these before each commit:

```sh
mise exec -- cargo fmt
mise exec -- cargo clippy --all-targets   # no warnings
mise exec -- cargo test
```

Then run the check for the part you changed. Each needs the repo's `npm install`.

| Script | What it checks | Needs |
|---|---|---|
| `compare/draws.sh` | Every mark of 810 charts, against the TypeScript chart | |
| `compare/serve.sh` | The server's answers and its calls to the sources | |
| `compare/words.sh` | The words on 32 screens | Chromium |
| `compare/desk.sh steps.txt` | The real window, on a hidden desktop | sway |
| `compare/moving.sh` | Charts coming over from the browser | sway, Chromium, `PW` |
| `compare/updates.sh` | A whole update, and a forged one | sway |
| `compare/wine.sh` | The Windows version | Wine in `WINE_HOME`, sway |
| `compare/real.mjs` | The app on a real Windows or Mac that nobody needs afterwards | see `compare/real.yml` |
| `compare/race.sh` | Speed and memory, against the TypeScript version | sway, Chromium, `PW` |

`PW` is a folder where the `playwright` package is installed.

When the TypeScript version changes, run `./answers.sh` to write its answers anew. The tests that fail then show what to change here.

## Make a release

A release has three programs and is signed with the key in `~/.config/tickr/release-key.pem`. Copies already installed accept only updates signed with the same key.

1. On Linux, run `./pack.sh 0.2.0 ~/.config/tickr/release-key.pem`. It needs [llvm-mingw](https://github.com/mstorsjo/llvm-mingw) in `MINGW`, cargo-zigbuild in `ZIGBUILD`, and `zip`.
2. On a Mac with the same commit and key, run `./mac.sh 0.2.0 https://github.com/<owner>/tickr-releases/releases <key>`. It needs Rust with the targets `aarch64-apple-darwin` and `x86_64-apple-darwin`.
3. Copy the files in `target/release-files` from both into one release with the tag `v0.2.0`.

Three things aren't automatic yet:

- **All systems go out together.** Installed copies look for their file in the latest release, so a release without a system's files stops that system's updates until the next one.
- **The web version's `latest.json` belongs in the release too**, as long as copies of it are in use. They look in the same place.
- **No script publishes a release.** `npm run release` publishes only the web version, and its release would be the latest one.
