# Drawing

Drawing tools on the left rail, stored in time and price so they survive zooms, history loads and interval changes.

Status: Handles checked. Steps not yet run.

## Sub-features

- `draw-line` draws a trend line.
- `draw-picker` picks another tool from a group.
- `draw-persist` keeps a drawing through an interval change and a reload.
- `draw-menu` restyles, clones, locks or deletes from the right-click menu.
- `draw-undo` undoes and redoes.

## How to get to it (user POV)

- `#tools` on the left rail.
- On a phone, the draw sheet `#draw-sheet`.

## Driving it with Playwright

Preconditions:

- A healthy desktop run with a loaded chart.

- **Pick.** Click `#tools [data-tool="trend"]`.
- **Draw.** Click two points on `#panes canvas` with `page.mouse.click(x, y)`.
- **Check.** `#undo` becomes enabled, and the sidebar's Chart tab lists the drawing in `#objects`.
- **Persist.** Click another button in `#intervals`, then reload. `#objects` still lists it.
- **Undo.** Press `Control+z`. The entry leaves `#objects`.
- **Proof.** `#objects` text plus a screenshot before and after the interval change.

## Gotchas

- The drawing code loads when a tool is first picked, and clicks before it arrives place nothing. Wait about a second after picking, then check `#undo` is enabled.
- Canvas coordinates are the only handles on the chart itself. Compute them from `#panes canvas` `boundingBox()`, not constants.
- The sidebar's Chart tab is `.side-tabs [data-pane="chart"]`. Scope it, because the bare handle also matches the pane.
- Touch drawing on a phone goes through `#draw-sheet` and the `Draw above the finger` setting, which moves the point away from the tap.
