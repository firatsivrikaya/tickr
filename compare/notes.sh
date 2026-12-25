#!/bin/sh
# Checks that each alert shows once on the desktop, with the window open and after it is closed.
set -eu
cd "$(dirname "$0")/.."
compare/ts.sh
work=${LOOK_WORK:-/tmp/look}; mkdir -p "$work"
export LOOK_WORK=$work DESK_UID=$(id -u)
mise exec -- cargo build --release -p tickr-app
[ -f "$work/mock.mjs" ] || ts/node_modules/.bin/rolldown compare/mock/upstream.mjs --platform node --format esm --no-codeSplitting -o "$work/mock.mjs" >/dev/null
exec timeout 120 unshare -rn sh -c 'ip link set lo up && exec node compare/notes.mjs'
