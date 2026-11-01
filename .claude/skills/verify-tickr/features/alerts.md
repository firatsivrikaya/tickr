# Alerts

Price, indicator, drawing and watchlist alerts that run on the server, fire with the browser closed, and report to a log, Web Push and optional channels.

Status: Handles checked. Steps not yet run.

## Sub-features

- `alert-price` creates a price alert and stores it on the server.
- `alert-fire` fires it and writes the log.
- `alert-indicator` creates an alert from an indicator's menu.
- `alert-drawing` creates an alert from a drawing's right-click menu.
- `alert-list` creates a watchlist alert from a list's ⋯ menu.
- `alert-send` adds a Telegram, Discord, ntfy or webhook channel.

## How to get to it (user POV)

- The Alerts tab, then `+ New alert`.
- Alt+A on the chart.
- Right-click a drawing, or an indicator's menu.
- Phone: the bottom bar's Alerts tab.

## Driving it with Playwright

Preconditions:

- A healthy run. Read the live price from the legend in `#panes`.

- **Open.** Click `.side-tabs [data-pane="alerts"]`, or `.tabbar [data-tab="alerts"]` on a phone, then `[data-act=new-alert]`. `#alert-dialog` opens.
- **Fill.** Fill `#alert-dialog input[name=price]`, pick `#alert-dialog select[name=condition]`, and click `#alert-dialog button[type=submit]`.
- **Stored.** `driver.api('/api/alerts')` lists the alert. Close every page. It stays listed, which proves the server owns it.
- **Fire.** Set the price just across the live price and wait. The server's log gains the event, and the Alerts tab shows it.
- **Proof.** `driver.serverFile('alerts.json')` holds the alert, and the log entry appears after reopening a page.

## Gotchas

- The log and `/api/alerts` do not prove push delivery. It needs its own proof.
- The server is the only evaluator when `/api/alerts` answers. Never count a browser-side evaluation as proof.
- Channels can be added only from the machine running tickr. Use a local webhook listener, never a real channel.
- Use `test@example.com` for any contact field.
