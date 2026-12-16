---
name: verify-trade-sync
description: Model-checks portfolio trade sync with TLA+ and replays its counterexamples on the real code. Use when changing src/tradeBook.ts, src/outbox.ts, server/trades.ts, shared/trades.ts, server/jsonFile.ts, src/backup.ts, src/pendingRestore.ts, or finishRestore in src/main.ts, or when asked whether a device, server or restore order can lose or bring back a trade.
---

# Verify trade sync

Trade sync must never lose a trade the owner saved, bring back one they deleted or move one out of its portfolio, whatever order events arrive in. Tests pick one order. This check walks every order of two devices (or two tabs), a server that can stop, lose its data, fail a write and restart with a new store id, offline edits, restores and deletes, up to the bounds below.

## Run

```sh
node .claude/skills/verify-trade-sync/verify.mjs
```

It takes about seventy minutes on 8 cores, 37 of them for `promise-restore-disarms`, and needs `mise`, the repo's `node_modules` and up to 20 GB under `~/.cache/verify-trade-sync`, which it cleans up. The first run downloads TLC. `--only REGEX` runs matching rows, `--keep DIR` saves each row's TLC output and a readable trace, and `--no-drift` skips the check against the sync commit.

The command exits 0 only when three things are true:

- Every row in `checks.json` ends as its `expect` says.
- `replay.vtest.ts` passes on the real `TradeBook`, `TradeStore`, `JsonFile` and backup code.
- No file in the coverage record changed since the sync commit.

`node .claude/skills/verify-trade-sync/code-mutants.mjs` makes each `Mutant` as an edit to a throwaway copy of the code and checks a `promises kept` replay fails on it. Run it after changing a guard. A few have no `Mutant` in the model because no rule can see them: `take-while-restoring` only changes what shows until the restore lands, and `replace-keeps-removed`, `replace-no-removed`, `set-keeps-removed` and `restore-needs-outbox` are finer cuts of `replace-ignored`.

Read every result with the `/statechart` skill. Give it `TradeSync.tla`, `TradeSync.cfg` and `view.mjs`. It tells each broken rule as its shortest path and draws the chart in the owner's words. `chart.mmd` here is its last output.

## The rules

| Invariant | In plain words | Harm when it breaks |
| --- | --- | --- |
| `NoSavedTradeLost` | A trade a device saved is never lost while any device holds it, unless it was deleted on purpose. | A real trade leaves the ledger, its cost basis and the tax statement. |
| `NoDeletedTradeReturns` | Once the server has acknowledged a removal, the trade doesn't come back, on any store. | A closed position shows again and inflates holdings. |
| `NoDeletedTradeReturnsHere` | A store that acknowledged a removal doesn't hold that trade again. Holds across a wipe only for removals made after it. | The same. |
| `AllConverge` | Once everything is connected and no timer, event or request is left, every device shows the server's trades. | Two devices show different portfolios and nothing will reconcile them. |
| `RestoreReplaces` | When a restore has finished, the server holds nothing the restore replaced. | The owner goes back to a known good book and it still carries other trades. |
| `RestoreDisarms` | A restore with nothing left to do leaves `RESTORED_KEY` unset. | `take()` shows nothing while a restore is held, so this device stops following the server, and every round sends the whole backup. |

`Portfolios.tla` is a second, smaller model for what portfolios add: where a trade belongs and the list of them. Its rows have `"module": "Portfolios"` and take about a minute (`--only portfolio`).

| Invariant | In plain words | Harm when it breaks |
| --- | --- | --- |
| `NoTradeLost`, `NoTradeHidden` | Nothing done with portfolios loses a trade, deleting one included. | A real trade leaves the ledger. |
| `StaysPut` | A trade is where the owner last put it, whatever a program or page from before portfolios, an old backup, a lost reply or a lost server did since. Checked where one device did the placing. | A broker's holdings and gains are wrong. |
| `ListStays` | The same for the portfolio itself. | A portfolio disappears and its trades count elsewhere. |

## Reading the matrix

`checks.json` holds these kinds of row:

- **`promise-*` expects `holds`.** These are the scopes where the code keeps its word today.
- **`mutant-*` expects `breaks`.** Each runs a promise's scope with one code check removed, so each rule is seen failing. The `Mutant` constant in `TradeSync.tla` names the edit.
- **The other rows expect `breaks`,** except `redundant-fill-test`. Each is an open finding or an accepted exclusion, and each has a test of the same name in `replay.vtest.ts` that tells the story through the real code and asserts the harm.

Open findings:

| Finding | Rule | Story |
| --- | --- | --- |
| `edit-outlives-restore` | Restore | A tab beside the restoring one takes a server copy, and writes a trade the restore replaced back to localStorage. The restoring page reloads and shows it. An edit of it goes out with the replace and lifts it from `removed`, so the restore keeps a trade it should have replaced. |
| `restore-eats-late-save` | Lost | After the reload the page is live, and `finishRestore` waits on alerts, paper and the first round. A trade saved then is in the outbox and localStorage, and `restore()` empties the outbox and shows the backup. |

Accepted exclusions, kept documented:

- `restore-eats-other-device`, `restore-undoes-late-delete`: a restore waiting offline replaces whatever another device saved before it landed, because a restore means replace.
- `restore-replaces-late-save-of-tab`, `waiting-delete-beats-restore`: a restore means replace, and another tab or device racing one is rare and visible.
- `unwritten-read-outlives-restore`, `unsent-elsewhere-outlives-restore`: they need a new store during a restore.
- `refill-race-takes-older-portfolio`: after the whole store is wiped, two devices refill it at once and the one that missed a move lands last. The same holds for a trade's other contents.
- `refill-undoes-delete`: after the whole store is wiped a device that missed a delete sends the trade, because the wipe lost `removed`.
- `legacy-version-passed`: a device still holding `tickr-trades-version` meets a server recreated past that version, and `fill` assumes the same store.
- `first-bad-reply-ends-sync`: a 404 or proxy page as a page's first reply reads as a static host, and the code can't tell the two apart.
- `stream-event-after-rollback`: `change()` answers with `this.copy`, which can be ahead of the write it awaited, so a crash reuses a version and a tab stays behind until shown again. No trade is lost.
- A same-store `trades.json` rolled back from outside the server. No run of the code can make this, so it isn't modelled.

Fixed, each with a guard in `promises kept`: `post-in-flight-eats-restore`, `resent-replace-eats-save`, `resent-replace-undoes-delete`, `restore-stays-armed`, `save-keeps-displaced`, `stale-tab-disarms-restore`, and the 404 half of `bad-reply-ends-sync`. The two `resent-replace-*` rows went with their flag: their scope is now `promise-loss-restore` and `promise-return-restore`, and `mutant-replace-no-id` and `mutant-replace-no-id-return` show each failing without the id compare.

`promise-*` rows assume only what the rows above need removed:

- `ReplaceWins` applies the accepted restore exclusion. The first time a store sees a restore, what another device saved or deleted gives way to it. Nothing else is excused.
- `TabIsElsewhere` extends it to anything a replace meets from the restoring browser, for `restore-replaces-late-save-of-tab`.
- `SetWithReplaceWins` excuses a `set` sent with a replace: it may lift a delete when the replace is skipped, and may outlive the restore. Both come from `set` clearing `removed` for any change carrying a replace, for `resent-set-undoes-delete` and `edit-outlives-restore`. Only `promise-return-restore`, `promise-restore-tabs` and `mutant-replace-no-id-return` set it. Retire it when those are fixed.
- `QuietPage` means nobody saves on the restoring browser before `finishRestore`, for `restore-eats-late-save`.
- `NoDeleteWaiting` means nothing, on any device, holds an unsent delete of a trade in the backup at a restore.
- `CalmElsewhere` means no other device has anything unsent or a round running at a restore. Only `promise-restore` needs it.
- `DurableReads` means nothing is read or queued while a write is pending. `promise-converge`, `promise-converge-restore`, `promise-stream-new-store` and `promise-restore` need it, for `stream-event-after-rollback` and `unwritten-read-outlives-restore`.
- A `MaxRev` of 1 means no edits.

`redundant-fill-test` expects `holds` under a code edit: `fill` run on every round breaks no rule, because `removed` now stops what the store test in `fill` used to stop. The test still saves pointless sends.

## Bounds

The defaults and each row's `constants` are in `checks.json`. Across the rows the widest reach is 2 trades, 3 saves, 2 contents per trade, server version 3, 2 store ids, 1 server stop, 1 data loss, 1 failed write, 2 restores on mutant rows and 1 elsewhere, 1 device outage, 1 page reload, 1 bad reply and 1 return to a tab. There are always two tabs: on two devices, or on one (`SameDevice`).

`Portfolios.tla` reaches 2 trades and 1 extra portfolio on 2 devices, 4 changes, 2 saves by a program, 1 data loss, 1 restore and 1 lost reply. Rows with a restore use 1 trade, since a restore replacing what another device saved is accepted above.

## Left out

- In `Portfolios.tla`: two tabs of one device (`outbox-drops-move` in `replay.vtest.ts` covers a stale one), deleted trades, server stops, and a rename racing a delete, which brings the portfolio back with its trades.
- `isOpening` holdings and the move out of `settings.json` at first server start.
- `localStorage` that is full or blocked, or cleared by the owner.
- `changeOutbox` is one atomic step across tabs. Browsers can run two tabs in separate processes, so a real read-then-write there could interleave.
- Undo of a restore, three or more devices, and a device with two tabs next to a second device.
- A POST still crossing the network when its page reloads. The model drops it.
- A failed disk write during a restore: no restore row sets `MaxWriteFails`.
- A second restore in a promise row. Each stops at one, and `restored` keeps only the last id. `stale-tab-replays-older-restore` in `replay.vtest.ts` shows a tab still holding an older restore applying it after a newer one. It has no row: `first` can't tell an older id from a new one.
- A reply to a POST that isn't the trades API. It reads as a lost reply, which the model has through stops and outages.
- Which of two concurrent edits wins. Rules check ids, and only `AllConverge` compares contents.
- A static deploy with no server, where the outbox never drains.
- Waiting rounds are coalesced, and only the last stream event is kept. `TradeSync.tla` says why at each. Keeping only the last event can hide a wake-up, so it can over-report a `breaks` on `AllConverge`, never hide one. Replay every such trace.

## Telling a real bug from a modeling error

A new `breaks` on a `promise-*` row, or a row that flips, is a suspected bug. Replay it first. Run with `--keep`, read the `.trace`, and add a test to `replay.vtest.ts` with one `World` method per action. `World` has one method per model action.

- If the real code does the same, it's a bug. Report it in the code's words. Add a finding row and its test. Don't narrow the rule or the model to make it pass.
- If the real code doesn't, the model is wrong. Compare the action with the code that its `CODE:` comment cites, and fix the action. One action must stay one unbroken run of JavaScript between `await`s.

When a fix lands, its finding's row and test fail. That is the signal to change the row's `expect` to `holds`, delete the test, and add a guard to `promises kept` so the fix can't regress unseen. A promise row narrowed by a scope flag for that finding can then lose the flag.

## Coverage

Every action in `TradeSync.tla` cites its lines in a `CODE:` comment. `checks.json` holds `syncCommit` and the covered files: `src/tradeBook.ts`, `src/outbox.ts`, `server/trades.ts`, `shared/trades.ts`, `server/jsonFile.ts`, `src/backup.ts`, `src/pendingRestore.ts`. The model also cites `restore` and `finishRestore` in `src/main.ts`, `reconnect` in `src/data/serverStream.ts` and the `trades` stream in `server/app.ts`. Those files change often for other reasons, so the drift check skips them. Compare them by hand if you touched those functions.

Synced at commit `7a65dab`.

A `DRIFT` line means the model hasn't been confirmed against that file. A code change that alters an action's behaviour changes the model too, in the same commit, with new `CODE:` lines. Move `syncCommit` forward only after you've read the change against the actions it touches and the run is clean.

For catching up after changes that skipped this check, use `/maintain-formal-verification-skill`.
