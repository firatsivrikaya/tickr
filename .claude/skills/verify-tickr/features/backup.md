# Backup

Settings sync through the server across devices, and one file backs up and restores everything.

Status: Handles checked. Steps not yet run.

## Sub-features

- `sync-settings` carries settings to a new device.
- `backup-save` downloads the backup file.
- `backup-restore` loads it and offers undo.

## How to get to it (user POV)

- `#snapshot-btn`, then `Back up everything…` or `Restore from backup…`.
- The command palette, under App.

## Driving it with Playwright

Preconditions:

- A healthy run with a change worth restoring, such as a trade from the portfolio journey.

- **Save.** Click `#snapshot-btn`, wrap the menu click in `page.waitForEvent('download')`, and save the file into the evidence folder.
- **Change.** Delete a trade or alert.
- **Restore.** Pick `Restore from backup…` with `page.waitForEvent('filechooser')`, and set the saved file.
- **Proof.** The removed item is back in the panel and in `/api/trades`. Check `driver.serverFile('settings.json')` for the sync side.

## Gotchas

- The file holds real user data on a real server. On a run it holds only test data. Keep it that way.
- Settings changes reach the server within seconds, not at once. Poll.
