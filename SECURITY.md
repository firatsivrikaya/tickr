# Security

tickr runs on your own computer and has no login, so its safety rests on who can reach it. [Self-hosting](docs/self-hosting.md) explains how to keep it private.

## Reporting a problem

Please don't open a public issue for a security problem. Report it privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability**.

Say which version you run (right-click the chart; the last line of the menu shows it) and how to reproduce the problem.

## What counts

- Anything that lets another machine read or change a tickr installation's data, keys or alerts when tickr is set up as the README describes.
- Anything that lets a pasted script or imported file run code outside tickr's script engine.
- A signed update being accepted when it shouldn't be.

Reaching a tickr that was deliberately opened to a network (`HOST=0.0.0.0`, a public tunnel) is not a vulnerability: tickr has no login by design.
