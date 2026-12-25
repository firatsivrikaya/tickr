#!/bin/sh
# Compares today's server with the Rust one, both in a network of their own with nothing else in it.
# `./serve.sh` runs every suite, `./serve.sh stocks` one, `./serve.sh bench` the race.
set -eu
cd "$(dirname "$0")/.."
compare/ts.sh
mise exec -- cargo build --release -p tickr-server
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
export TICKR_ROOT=$PWD
which=${1:-all}
[ $# -gt 0 ] && shift
failed=0
for suite in serve stocks mcp notices alerts leave bench; do
  if [ "$which" = "$suite" ] || { [ "$which" = all ] && [ "$suite" != bench ]; }; then
    ts/node_modules/.bin/rolldown "compare/$suite.mjs" --platform node --no-codeSplitting -o "$out/$suite.mjs" >/dev/null
    echo "== $suite"
    unshare -rn sh -c 'ip link set lo up && exec node "$@"' sh "$out/$suite.mjs" "$@" || failed=1
  fi
done
exit $failed
