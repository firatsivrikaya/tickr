#!/bin/sh
# Plays the same steps to today's app and the Rust one and compares the words both show after each `words name`:
# `compare/words.sh compare/words.txt`. Prints what only one of them says.
set -eu
cd "$(dirname "$0")/.."
steps=${1:-compare/words.txt}; work=${LOOK_WORK:-/tmp/look}
export SIZE=${SIZE:-1500,1000}
for which in today rust; do
  rm -rf "$work/words-$which"; mkdir -p "$work/words-$which"
  LOOK_OUT="$work/words-$which" compare/look.sh "$which" "$steps" | grep "nothing says" | sed "s/^/$which: /" || true
done
exec node compare/words.mjs "$work/words-today" "$work/words-rust"
