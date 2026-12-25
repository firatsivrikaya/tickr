#!/bin/sh
# Rewrites the answer files from the web version of tickr. `./answers.sh times` does one.
set -eu
cd "$(dirname "$0")"
compare/ts.sh
export TZ=Europe/Istanbul
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
for file in answers/*.mjs; do
  name=$(basename "$file" .mjs)
  if [ $# -gt 0 ] && [ "$1" != "$name" ]; then continue; fi
  ts/node_modules/.bin/rolldown "$file" --platform node --no-codeSplitting -o "$out/$name.mjs" >/dev/null
  node "$out/$name.mjs"
done
