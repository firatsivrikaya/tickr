# Alerts

Price, indicator, drawing and watchlist alerts that run on the server, fire with the browser closed, and report to a log, Web Push and optional channels.

Status: Handles checked for price, line and watchlist alerts. `portfolio-alert` proved 2026-11-08 by `portfolio-alert.journey.mjs` on desktop and phone.

## Sub-features

- `alert-price` creates a price alert and stores it on the server.
- `alert-fire` fires it and writes the log.
- `alert-indicator` creates an alert from an indicator's menu.
- `alert-drawing` creates an alert from a drawing's right-click menu.
- `alert-list` creates a watchlist alert from a list's ⋯ menu.
- `alert-send` adds a Telegram, Discord, ntfy or webhook channel.

- `portfolio-alert` fires on the server when the day's loss passes an amount or a holding moves past a percentage.

## How to get to it (user POV)

- The Alerts tab, then `+ New alert`.
- Alt+A on the chart.
- Right-click a drawing, or an indicator's menu.
- Phone: the bottom bar's Alerts tab.

## Driving it with Playwright

- **Portfolio alert.** `node features/portfolio-alert.journey.mjs [--profile phone]`: seeds a BTC holding, opens the bell on the Holdings heading (`#portfolio [data-section=holdings] button.pf-alert[data-act=alert]`), saves a rule with `input[name=move]` 0.001 in `#portfolio-alert-dialog`, and asserts the rule on `/api/portfolio-alert` and in `portfolio-alert.json`, the `.al-list li[data-portfolio-alert]` row, one `alertId: 'portfolio'` event on `/api/alerts/log` whose dollars match the panel's Day figure, the `.al-log` row, then pause and delete through the row's buttons.

Preconditions:

- A healthy run. Read the live price from the legend in `#panes`.

- **Open.** Click `.side-tabs [data-pane="alerts"]`, or `.tabbar [data-tab="alerts"]` on a phone, then `[data-act=new-alert]`. `#alert-dialog` opens.
- **Fill.** Fill `#alert-dialog input[name=price]`, pick `#alert-dialog select[name=condition]`, and click `#alert-dialog button[type=submit]`.
- **Several conditions.** Click `#alert-dialog [data-add]`. `select[name=source]` and `select[name=interval]` appear, and `.al-term` lists the conditions; the fields edit the pressed one. The stored alert has `also`.
- **Stored.** `driver.api('/api/alerts')` lists the alert. Close every page. It stays listed, which proves the server owns it.
- **Fire.** Set the price just across the live price and wait. The server's log gains the event, and the Alerts tab shows it.
- **Proof.** `driver.serverFile('alerts.json')` holds the alert, and the log entry appears after reopening a page.

## Gotchas

- The log and `/api/alerts` do not prove push delivery. It needs its own proof.
- The server is the only evaluator when `/api/alerts` answers. Never count a browser-side evaluation as proof.
- Channels can be added only from the machine running tickr. Use a local webhook listener, never a real channel.
- Use `test@example.com` for any contact field.
