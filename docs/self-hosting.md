# Self-hosting

Running tickr as a server on your own machine, and reaching it from your phone. For the desktop download, see the [README](../README.md).

```sh
npm run serve        # build, then serve on http://127.0.0.1:8787 (PORT and HOST are configurable); Ctrl+C stops it
```

`npm run dev` keeps its own state in `data-dev/`, so it can run beside this without touching `data/`, but both would fire any alert you create in each. Set `TICKR_DATA_DIR` to point either somewhere else. Don't give two servers one directory: alerts would fire twice.

To open tickr on your phone, share it with your own devices through [Tailscale](https://tailscale.com): run
`tailscale serve --bg --https=8787 8787` once, and tickr is at the `https://….ts.net:8787` address it prints, reachable
only from your tailnet. It takes a port of its own so the machine's plain `.ts.net` address stays free, and other apps
can sit beside it on their own ports. Add that page to the home screen to get alert notifications on iOS. A browser
treats each address as a separate site, so after changing the port, add the page to the home screen again and allow
notifications there; settings, trades and alerts come from the server.

tickr has no login of its own, so who can reach it is who can use it:

- `tailscale serve status` should say **tailnet only**. Knowing the address or your IPs doesn't let anyone else in;
  the `….ts.net` name even appears in public certificate logs, and that's fine.
- What to guard is your Tailscale login (turn on two-factor sign-in) and your devices. Remove a lost one under
  Machines in Tailscale's admin page.
- Don't use `tailscale funnel` (it publishes to the whole internet), share the machine or invite others to your
  tailnet, or start tickr with `HOST=0.0.0.0` (that opens it to everyone on your Wi-Fi).
