# Chart

The Canvas 2D chart: any interval, twenty chart types, pan and zoom, compare, replay and snapshots.

Status: Handles checked. Steps not yet run.

## Sub-features

- `chart-interval` switches interval by toolbar, menu or typing a number.
- `chart-type` switches chart type.
- `chart-pan-zoom` pans and zooms with live updates.
- `chart-compare` overlays another symbol.
- `chart-replay` steps through history.
- `chart-export` saves an image or the bars as CSV.

## How to get to it (user POV)

- The toolbar's intervals, `Candles` select, Compare and Replay buttons.
- Typing `45m` on the chart.
- The chart's right-click menu.

## Driving it with Playwright

Preconditions:

- A healthy run on the default `BTCUSDT` chart.

- **Loaded.** Wait until `#status` reads `Live` and `#panes` text contains an `O`/`H`/`L`/`C` legend.
- **Interval.** Click a button in `#intervals`, or press `4`, `5`, `Enter` for 45. `#panes` legend text shows the new interval.
- **Type.** `page.selectOption('#chart-type', 'renko')`. The screenshot changes, since a chart type has no DOM trace beyond the select.
- **Compare.** Click `#compare-btn`, then pick a symbol in `#search`.
- **Replay.** Click `#replay-btn`.
- **Timing.** Pass `gpu: true` to `launch()` and read rAF intervals as well as callback time, on the production build.
- **Proof.** Legend text plus a screenshot for each state.

## Gotchas

- Screenshots taken before `#status` reads `Live` show `Loading…` on an empty canvas.
- Phone width hides most of the toolbar. Use `#more-btn`.
- On a phone the status text is hidden, so wait on the `#panes` legend instead.
