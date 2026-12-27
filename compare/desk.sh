#!/bin/sh
# Plays a script against the real window on a desktop nobody sees: `./desk.sh steps.txt`. Steps are `move x y`, `click`,
# `right`, `drag x y x y`, `wheel N`, `type words`, `key Name`, `chord ctrl k`, `hold ctrl ms`, `wait ms`, `shot name`, `post /api/path file`,
# `idle seconds`. `LIVE=1` goes to the
# real markets instead of made-up ones, `KEYS=1` with the keys and SEC contact in the environment, and `IME=pinyin` types through a real input method.
set -eu
cd "$(dirname "$0")/.."
compare/ts.sh
steps=$(realpath "$1"); work=${LOOK_WORK:-/tmp/look}; mkdir -p "$work"
export LOOK_OUT=${LOOK_OUT:-$work} LOOK_WORK=$work DESK_UID=$(id -u)
[ -f "$work/mock.mjs" ] || ts/node_modules/.bin/rolldown compare/mock/upstream.mjs --platform node --format esm --no-codeSplitting -o "$work/mock.mjs" >/dev/null
if [ ! -x "$work/hand" ]; then
  wayland-scanner client-header compare/virtual-pointer.xml "$work/virtual-pointer.h"
  wayland-scanner private-code compare/virtual-pointer.xml "$work/virtual-pointer.c"
  cc -O1 -I"$work" -o "$work/hand" compare/hand.c "$work/virtual-pointer.c" -lwayland-client
fi
if [ "${LIVE:-}" = 1 ]; then exec timeout "${LIMIT:-120}" node compare/desk.mjs "$steps"; fi
exec timeout "${LIMIT:-120}" unshare -rn sh -c 'ip link set lo up && exec node compare/desk.mjs "$1"' sh "$steps"
