# Indicators and scripts

Built-in streaming indicators and Pine-compatible scripts, added from one dialog, with settings, alerts and strategy reports.

Status: Handles checked. Steps not yet run.

## Sub-features

- `ind-add` adds an indicator from the catalog.
- `ind-settings` changes an indicator's inputs and style.
- `script-new` pastes and adds a script.
- `script-bundled` adds a bundled community script.
- `strategy-report` opens a strategy's report.

## How to get to it (user POV)

- `Indicators` in the toolbar, or `/` on the chart.
- The legend's row buttons.
- The dialog's `New script…`.

## Driving it with Playwright

Preconditions:

- A healthy run with a loaded chart.

- **Open.** Click `#ind-btn`. `#indicators` opens.
- **Find.** Fill `#indicators input[type=search]` with `rsi`.
- **Add.** Click `#indicators [data-add]` for the indicator, then `#indicators [data-done]`.
- **Check.** The `#panes` legend text gains the indicator's name.
- **Script.** Clear the search, then click `#indicators [data-new-script]`. `#script-editor` opens.
- **Proof.** Legend text, a screenshot, and `/api/settings` once the setup has synced.

## Gotchas

- `[data-new-script]` shows only with an empty search box.
- Scripts run in a worker, so their lines appear after the dialog closes. Wait on the legend.
- On a phone the legend folds to a count. Tap it before asserting names.
