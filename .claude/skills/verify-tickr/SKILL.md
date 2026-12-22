---
name: verify-tickr
description: Launch an isolated tickr server from a fresh build and drive the real web app in desktop Chromium and phone-size WebKit, with screenshots, server state and console capture. Use to prove a tickr UI, chart, portfolio, alert or server change works in the running app, or to run any verification, QA or browser check on tickr. Never drives the live server on port 8787.
---

# Verify tickr

tickr is a web app served by a Node server. The browser is the primary surface. The server's HTTP API (`/api/trades`, `/api/alerts`, `/api/paper`, `/api/settings`) is the second view for side effects.

All commands below use this helper. Run them from the checkout under test.

```sh
H=.claude/skills/verify-tickr/tickr-verify.mjs
```

The server that serves the build is a copy. Editing the checkout changes nothing until `rebuild`.

## Refusals

- Port 8787 is the operator's live server with real data. The helper refuses it, and `launch()` aborts any browser request to it. Never drive, stop, restart or curl it, and never point a script at it by hand.
- Never read or write the main checkout's `data/` folder. Every run has its own `TICKR_HOME`.
- Never kill by name, including `pkill -f`. Only `stop` ends a server. It sends the signal to the recorded PID after checking that the PID's working directory is the run's own.
- Never add Playwright to `package.json`. AGENTS.md rule 4 forbids it. It lives under `~/.cache/tickr-verify/pw`.

## Launch

```sh
node $H browsers                 # once per machine; idempotent; about 30 s on a first install
node $H start                    # prints READY id=<id> url=http://127.0.0.1:<port> pid=<pid> rev=<rev>
```

`start` copies the checkout, builds it, and starts `node server/index.ts` on the first free port from 8800. It returns only when the doctor checks all pass. A run takes about 3 s once dependencies are cached, and it starts from an empty data folder, so no seeding or cleaning is needed for a clean state.

Flags are `--port N`, `--source DIR`, and `--keys`.

`--keys` loads `ALPACA_*` from the main checkout's `.env.local` into the server's environment without printing them. Leave it off unless the journey needs US stocks. Keys share the live server's budget of 200 Alpaca calls a minute and its stream connection, so a stock chart in a `--keys` run can disturb the live server's stream. Keep those runs short. Without it the keys are empty and stocks show as not configured. Crypto, indices, commodities and macro need no keys.

Scratch state lives under `~/.cache/tickr-verify` (override with `TICKR_VERIFY_DIR`, which must sit outside the checkout):

| Path | Holds |
| --- | --- |
| `runs/<id>/app` | Synced source and `dist` |
| `runs/<id>/home/data` | The server's JSON state |
| `runs/<id>/server.log` | Server output |
| `evidence/<id>/` | Proof. Survives `stop` |
| `deps/<lock hash>/` | `npm ci` output, shared by runs |
| `pw/` | Playwright and browsers |

## Doctor

```sh
node $H doctor [id]              # exit 0 only if every line is ok
node $H list                     # every run, running or dead
```

Run this first whenever anything looks off. It is read-only. It checks that the PID is ours, the port is held by that PID, `TICKR_HOME` is the run's, the served page is the built page, no source file changed since the build, and `/api/trades` answers.

A `fresh` or `build` failure means the server is behind the checkout. `rebuild` fixes it.

```sh
node $H rebuild [id]             # re-sync, clean build, restart; keeps this run's data
```

`id` may be left out while only one run exists.

## Drive

Scripts import `launch` from the helper, which refuses a run that fails doctor.

```js
import { launch } from '/abs/path/.claude/skills/verify-tickr/tickr-verify.mjs';

const driver = await launch({ profile: 'phone', seedTrades: [trade] });
const page = await driver.newPage();       // a fresh browser context, like a new device
await page.goto('/');
await page.waitForSelector('#panes canvas');
await driver.shot(page, 'name');           // numbered PNG in the evidence folder
await driver.api('/api/trades');           // the server's view
await driver.close();                      // writes console.log
```

| Option | Values |
| --- | --- |
| `profile` | `desktop` is `/usr/bin/chromium` at 1440×900. `phone` is WebKit as iPhone 15, 393×659, touch, no hover |
| `seedTrades` | Trades placed in `localStorage` key `tickr:portfolio:trades:v1` before the first load. A browser new to the server uploads them |
| `gpu` | `true` adds the GPU flags. Required for any timing, because software canvas gives false slow frames. Confirm the WebGL renderer names the machine's GPU, not SwiftShader |
| `id` | Needed when several runs exist |

`driver.problems` collects page errors and console errors. A journey asserts it is empty, since the product allows no console noise. It leaves out WebKit's `access control checks` errors within a second of a navigation, because WebKit raises one for each fetch a navigation cuts off.

Handles that differ by surface:

| Goal | Desktop | Phone |
| --- | --- | --- |
| Open the Trade tab | `.side-tabs [data-pane="trade"]` | `.tabbar [data-tab="trade"]` |
| Open Alerts | `.side-tabs [data-pane="alerts"]` | `.tabbar [data-tab="alerts"]` |

A bare `[data-pane="trade"]` matches the tab and the pane, so always scope it. On a phone, `.side-tabs` is reachable only after a `.tabbar` tab opens the sheet.

Read `features/README.md`, then the feature's file, before writing a journey.

## Random use

```sh
SEED=1 STEPS=500 node .claude/skills/verify-tickr/monkey.mjs            # PROFILE=phone, FAULTS=1 for a failing network and server
```

It clicks, types, draws and switches at random on a running copy, and exits 1 on a crash, a step that hangs for 6 s, `NaN` or `undefined` on the page or the chart, or a button without a name. Run a few seeds after changing the chart, the panes or the feeds. Binance is answered with made-up bars, because it bans an address that sends too many requests, and with it every tickr on that network. Never point repeated or parallel runs at a real data source. Settings carry over between runs of one copy, so measure speed on a fresh one.

## Evidence

Each run writes to `~/.cache/tickr-verify/evidence/<id>/<profile>/`. `stop` adds `data/*.json` and `server.log` at the run's level, without VAPID keys, push subscriptions or notifier channels.

Proof standards:

- Drive the real user path. Seeding with `seedTrades` sets a precondition. It proves nothing about the form.
- Capture the action and the result, not only the final screen.
- Check the side effect in a second view: `driver.api(...)`, then the file through `driver.serverFile('trades.json')`, then a second `newPage()`, which behaves as another device.
- A chart is `<canvas>`, so its content has no DOM. Assert the legend text in `#panes` and look at the screenshot.
- Look at the screenshots. A passing script can photograph a page that is still loading.
- A check needs a value new to this run. Against a run already driven, an old row satisfies a bare `waitFor`.

## Cleanup

```sh
node $H stop [id]                # SIGTERM to our PID, then deletes runs/<id>; evidence stays
```

Stopping a run that is already dead still cleans it up. Afterward, `node $H list` shows nothing for that run. Evidence is never deleted automatically.

## Maintaining

After a helper or journey change, rerun `start`, the journeys in `features/*.journey.mjs` on both profiles, and `stop`. Keep the map honest with `/pstack:maintain-verification-skill`.
