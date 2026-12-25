#!/bin/sh
# Puts the web version of tickr in ts/, at the commit in ts-version, for what compares the two. Git ignores the folder;
# `git worktree remove --force ts` takes it away again. After changing ts-version, run ../answers.sh to see what differs.
set -eu
cd "$(dirname "$0")/.."
want=$(git rev-parse --verify --quiet "$(cat compare/ts-version)^{commit}") || { echo "git fetch origin master, then try again" >&2; exit 1; }
if [ ! -e ts/.git ]; then
  git worktree prune
  git worktree add --quiet --detach ts "$want"
elif [ "$(git -C ts rev-parse HEAD)" != "$want" ]; then
  git -C ts checkout --quiet --detach "$want"
fi
[ -e ts/node_modules ] || (cd ts && npm ci --ignore-scripts >&2)
