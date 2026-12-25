#!/bin/sh
# Checks that what a person has in today's tickr comes along: PW=<folder with playwright> compare/moving.sh
set -eu
cd "$(dirname "$0")/.."
compare/ts.sh
work=${LOOK_WORK:-/tmp/look}; mkdir -p "$work"
export LOOK_WORK=$work DESK_UID=$(id -u)
mise exec -- cargo build --release -p tickr-app
[ -f "$work/mock.mjs" ] || ts/node_modules/.bin/rolldown compare/mock/upstream.mjs --platform node --format esm --no-codeSplitting -o "$work/mock.mjs" >/dev/null
[ -f ts/dist/sw.js ] || (cd ts && npx vite build >/dev/null)
exec timeout 240 unshare -rn sh -c 'ip link set lo up && exec node compare/moving.mjs'
