# Contributing

## Reporting a problem

[Open an issue](https://github.com/firatsivrikaya/tickr/issues/new). Include the version (right-click the chart; the last line of the menu shows it), the symbol and interval, and what you expected to see. A screenshot helps.

For a security problem, see [SECURITY.md](SECURITY.md).

## Proposing a change

Open an issue before writing code, so the idea can be agreed first. tickr is maintained by one person in their spare time, and a pull request that wasn't discussed may not be merged.

## Sending a change

[AGENTS.md](AGENTS.md) holds the rules the code follows. It is written for the maintainer and their coding agents, but the product principles, hard rules, performance budgets and conventions apply to every change. The short version:

- No runtime dependencies, no charting library, and nothing loaded from TradingView.
- Speed is the product: measure before and after a change that touches rendering, indicators, loading or the server.
- Almost no comments. Braces on every `if`, `else`, `for` and `while`.
- Every indicator needs a test and an independent reference.

Before opening a pull request, run:

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm run size
```

For a change in `rust/`, run the checks in [its README](rust/README.md) as well.

A bundled script must keep its author's name, a link to the original and any licence notice.
