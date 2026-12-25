# Releasing

How the web version's downloads are built and published. The desktop app has [its own steps](../rust/README.md#make-a-release). `npm run release patch` (or `minor`, `major`) releases
the next version:

1. bumps the version in `package.json` (0.1.0 → 0.1.1), commits it as "Release 0.1.1" and tags that commit `v0.1.1`;
2. builds downloads for Windows, Mac (Apple silicon and Intel) and Linux, each with its own Node, so there's nothing to
   install; if the build fails, the bump is undone;
3. pushes the commit and tag (through the pre-push checks);
4. publishes the downloads as a release of `<your GitHub user>/tickr-releases`, a public repo it creates the first time.
   The release is a draft until every file is up; if publishing fails, `npm run release publish` tries again.

The release page tells people how to open tickr and connect US stocks with their own Alpaca keys. Their data, keys and
alerts stay in their user folder (`%LOCALAPPDATA%\tickr`, `~/Library/Application Support/tickr`,
`~/.local/share/tickr`). The app shows its version and commit at the bottom of the chart's menu (right-click the chart),
so for a report of `0.1.1 · 959c97a`, `git checkout v0.1.1` is the code they run.

Set `TICKR_RELEASES` to `owner/repo` to publish somewhere other than your own `tickr-releases`.

Installed copies check for a new release every 6 hours and start it the next time they're opened; one that fails to
start falls back to the version before, and one that stops unexpectedly while open is started again. Updates are signed with a key created on the first release at
`~/.config/tickr/release-key.pem`: back it up. A copy only accepts updates signed with it, and the release script
refuses to publish without it. Releases also stay on one major version of Node: a copy can't update to a release built
with a newer one, so the script refuses that too. `npm run release` alone builds the downloads in `release/` to try.
