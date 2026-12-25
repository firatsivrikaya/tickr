#!/bin/sh
# Checks the Windows version under Wine, which is in $WINE_HOME. A desktop of real Windows is still another thing.
set -eu
cd "$(dirname "$0")/.."
compare/ts.sh
work=${LOOK_WORK:-/tmp/look}; mkdir -p "$work"
export LOOK_WORK=$work DESK_UID=$(id -u) WINE_HOME=${WINE_HOME:-$HOME/.cache/tickr-verify/win/wine}
./windows.sh build
[ -f "$work/mock.mjs" ] || ts/node_modules/.bin/rolldown compare/mock/upstream.mjs --platform node --format esm --no-codeSplitting -o "$work/mock.mjs" >/dev/null
exec timeout "${LIMIT:-240}" unshare -rn sh -c 'ip link set lo up && exec node compare/wine.mjs'
