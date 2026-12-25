# Contributing

## Reporting a problem

[Open an issue](https://github.com/firatsivrikaya/tickr/issues/new). Include the version (right-click the chart; the last line of the menu shows it), the symbol and interval, and what you expected to see. A screenshot helps.

For a security problem, see [SECURITY.md](SECURITY.md).

## Proposing a change

Open an issue before writing code, so the idea can be agreed first. tickr is maintained by one person in their spare time, and a pull request that wasn't discussed may not be merged.

## Sending a change

[AGENTS.md](AGENTS.md) holds the rules the code follows. The short version:

- Few crates, no charting library, and nothing loaded from TradingView.
- Speed is the product. Measure before and after a change that touches painting, indicators, loading or the server.
- Almost no comments.
- Every indicator needs a test.

Before opening a pull request, run:

```sh
mise exec -- cargo fmt
mise exec -- cargo clippy --all-targets   # no warnings
mise exec -- cargo test
```

A bundled script must keep its author's name, a link to the original and any licence notice.

## Checking against the web version

tickr's web version, on the `master` branch, is what this one was made from. The scripts below fetch it into `ts/`, which Git ignores, and need Node. They run on Linux.

| Script | What it checks | Needs |
|---|---|---|
| `compare/draws.sh` | Every mark of 810 charts | |
| `compare/serve.sh` | The server's answers and its calls to the sources | |
| `compare/words.sh` | The words on 32 screens | Chromium |
| `compare/race.sh` | Speed and memory | sway, Chromium, `PW` |
| `compare/moving.sh` | Charts coming over from the browser | sway, Chromium, `PW` |
| `compare/notes.sh` | Alerts on the desktop, with the window open and closed | sway |
| `compare/desk.sh steps.txt` | Whatever you tell the real window to do, on a hidden desktop | sway |
| `compare/updates.sh` | A whole update, and a forged one | sway |
| `compare/wine.sh` | The Windows version | sway, Wine in `WINE_HOME` |
| `compare/real.mjs` | The app on a real Windows or Mac that nobody needs afterwards | see `compare/real.yml` |

`PW` is a folder where the `playwright` package is installed. `git worktree remove --force ts` takes the web version away again.

To take over a change from the web version:

1. Write its commit in `compare/ts-version`.
2. Run `./answers.sh`, which writes the answers in the tests anew.
3. Run `mise exec -- cargo test`. What fails has to change here too.

## Making a release

A release has three programs and is signed with the key in `~/.config/tickr/release-key.pem`. Copies already installed accept only updates signed with the same key.

1. On Linux, run `./pack.sh 0.2.0 ~/.config/tickr/release-key.pem`. It needs [llvm-mingw](https://github.com/mstorsjo/llvm-mingw) in `MINGW`, cargo-zigbuild in `ZIGBUILD`, and `zip`.
2. On a Mac with the same commit and key, run `./mac.sh 0.2.0 https://github.com/<owner>/tickr-releases/releases <key>`. It needs Rust with the targets `aarch64-apple-darwin` and `x86_64-apple-darwin`.
3. Copy the files in `target/release-files` from both into one release with the tag `v0.2.0`.

Nothing publishes a release by itself yet. Two things to watch:

- **Put all systems in one release.** Installed copies look for their file in the latest release, so a release without a system's files stops that system's updates until the next one.
- **Add the web version's `latest.json`** as long as copies of it are in use. They look in the same place.
