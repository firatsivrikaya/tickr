#!/bin/sh
# Rewrites the answer files from today's TypeScript. `./answers.sh times` does one.
set -eu
cd "$(dirname "$0")/.."
export TZ=Europe/Istanbul
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
for file in rust/answers/*.mjs; do
  name=$(basename "$file" .mjs)
  if [ $# -gt 0 ] && [ "$1" != "$name" ]; then continue; fi
  npx rolldown "$file" --platform node --no-codeSplitting -o "$out/$name.mjs" >/dev/null
  node "$out/$name.mjs"
done
