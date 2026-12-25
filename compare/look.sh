#!/bin/sh
# Does what a file says to the app and takes pictures: `./look.sh [today|rust] steps.txt`. Pictures go to $LOOK_OUT, or
# /tmp/look. Both run against a Rust server and made-up markets, in a network with nothing else in it.
set -eu
cd "$(dirname "$0")/.."
compare/ts.sh
which=$1; steps=$(realpath "$2")
work=${LOOK_WORK:-/tmp/look}; mkdir -p "$work"
export LOOK_OUT=${LOOK_OUT:-$work} LOOK_WORK=$work
[ -f "$work/mock.mjs" ] || ts/node_modules/.bin/rolldown compare/mock/upstream.mjs --platform node --format esm --no-codeSplitting -o "$work/mock.mjs" >/dev/null
if [ "$which" = today ]; then
  [ -d "$work/dist" ] || (cd ts && npx vite build --outDir "$work/dist" >/dev/null)
fi
exec timeout "${LIMIT:-180}" unshare -rn sh -c 'ip link set lo up && exec node compare/look.mjs "$1" "$2"' sh "$which" "$steps"
