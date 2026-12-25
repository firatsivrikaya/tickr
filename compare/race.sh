#!/bin/sh
# Races today's tickr (Node and Chromium), the Blood one and this one, taking turns:
# PW=<folder with playwright> BLOOD=<its checkout> compare/race.sh [runs]
set -eu
cd "$(dirname "$0")/.."
compare/ts.sh
work=${LOOK_WORK:-/tmp/look}; mkdir -p "$work"
export LOOK_WORK=$work DESK_UID=$(id -u)
[ -f "$work/mock.mjs" ] || ts/node_modules/.bin/rolldown compare/mock/upstream.mjs --platform node --format esm --no-codeSplitting -o "$work/mock.mjs" >/dev/null
[ -f ts/dist/sw.js ] || (cd ts && npx vite build >/dev/null)
all="today rust"; [ -z "${BLOOD:-}" ] || all="today blood rust"
for run in $(seq 1 "${1:-3}"); do for which in $all; do
  timeout 90 unshare -rn sh -c 'ip link set lo up && exec node compare/race.mjs "$1"' sh "$which" 2>&1 | grep '^\["' || echo "$which failed"
done; done | node -e '
const rows = new Map();
for (const line of require("fs").readFileSync(0, "utf8").split("\n").filter((l) => l.startsWith("["))) { const [who, what, v] = JSON.parse(line); const row = rows.get(what) ?? {}; (row[who] ??= []).push(v); rows.set(what, row); }
const middle = (all) => all?.sort((a, b) => a - b)[all.length >> 1];
console.table(Object.fromEntries([...rows].map(([what, row]) => [what, Object.fromEntries(Object.entries(row).map(([who, all]) => [who, middle(all)]))])));'
