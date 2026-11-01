# Layouts

Up to 16 charts in one window, with synced symbol, interval, range and crosshair, and saved setups that restore instantly.

Status: Handles checked. Steps not yet run.

## Sub-features

- `layout-pick` changes the grid.
- `layout-sync` syncs symbol, interval, date range or crosshair.
- `layout-save` saves a named setup.
- `layout-restore` reopens the charts from browser storage at once.

## How to get to it (user POV)

- `#layout-btn` in the toolbar.
- Dragging a watchlist symbol to a chart's edge.

## Driving it with Playwright

Preconditions:

- A healthy desktop run with a loaded chart.

- **Open.** Click `#layout-btn`. A menu opens.
- **Save.** Pick `Save layout as…`. `#prompt` opens. Enter a name and confirm. `#layout-name` shows it.
- **Restore.** Reload. The charts paint from storage before the network answers. Measure with the Performance panel or `performance.now()` in an init script.
- **Second device.** A second `newPage()` takes the saved setup from the server.
- **Proof.** `#layout-name`, the count of `#panes canvas`, `/api/settings`.

## Gotchas

- Layout changes sync with a delay, so poll `/api/settings` rather than reading it once.
