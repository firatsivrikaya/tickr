#!/bin/sh
# Draws the same scenes with today's chart and the Rust one and compares every mark. A part of a name picks scenes.
set -eu
cd "$(dirname "$0")/.."
compare/ts.sh
mise exec -- cargo build --release -p tickr-chart --example scenes
tool=$(mise exec -- cargo metadata --format-version 1 --no-deps | sed 's/.*"target_directory":"\([^"]*\)".*/\1/')/release/examples/scenes
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
ts/node_modules/.bin/rolldown compare/draws.mjs --platform node --no-codeSplitting -o "$out/draws.mjs" >/dev/null
node "$out/draws.mjs" "$tool" "$@"
